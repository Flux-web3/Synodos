// Build 6 — paper-loop performance. LOCAL ONLY, $0: a disposable *_load_test database, the SYNTHETIC
// provider, the real API (in-process) and the real job handlers. No external service, no real data.
//
//   pnpm --filter @synodos/api exec tsx scripts/load/loop-bench.ts [--users 200] [--forecasts 100,1000,5000]
//
// Measures: paper entry latency (expedited durable execution), settlement throughput (reports/s) for one
// market resolution and for a correction, and GET /analytics/forecasts latency (p50/p95/p99) for a user
// with N forecasts (mixed RESOLVED / VOID / DISPUTED / unresolved). Results: docs/perf/results/loop.json.
import { randomUUID } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { migrate, resolveMigrationsDir } from '../../src/db/migrate';
import { createPool } from '../../src/db/pool';
import { runWorkerOnce } from '../../src/intel/jobs';
import { appendResolutionEvent } from '../../src/loop/resolution';
import { syncReferenceData } from '../../src/trading/referenceData';
import { ensureAppRole } from '../ensure-app-role';
import { explicitDatabase } from '../../../../scripts/db/explicit-database.mjs';

const arg = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1]! : d;
};
const USERS = Number(arg('users', '200'));
const FORECASTS = arg('forecasts', '100,1000,5000').split(',').map(Number);
// --distinct: every forecast probability is different (8 dp), the worst case for the scoring memo.
const DISTINCT = process.argv.includes('--distinct');
const ADMIN = explicitDatabase('LOAD_ADMIN_DATABASE_URL', '_test');
const RUNTIME = explicitDatabase('LOAD_DATABASE_URL', '_test');
const MARKET = 'mock-arvenia-election-2027';
const NOW = new Date('2026-11-22T12:00:30Z');
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? Number(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!.toFixed(1))
    : 0;
};

async function main() {
  const maint = new URL(ADMIN);
  maint.pathname = '/postgres';
  const m = new pg.Client({ connectionString: maint.toString() });
  await m.connect();
  await m.query('DROP DATABASE IF EXISTS synodos_loop_load_test WITH (FORCE)');
  await m.query('CREATE DATABASE synodos_loop_load_test');
  await m.query('GRANT CONNECT ON DATABASE synodos_loop_load_test TO synodos_app');
  await m.end();
  await ensureAppRole(ADMIN);
  const admin = new pg.Pool({ connectionString: ADMIN, max: 4 });
  await migrate(admin, resolveMigrationsDir());
  const config = loadConfig({
    APP_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: RUNTIME,
    WEB_ORIGIN: 'http://localhost:3000',
    PUBLIC_WEB_URL: 'http://localhost:3000',
    INTEL_PIPELINE_MODE: 'off',
    AUTH_RATE_LIMIT_PER_MINUTE: '10000',
    DATABASE_POOL_MAX: '20',
  });
  const db = createPool(config);
  await syncReferenceData(db);
  const app = await buildApp({ config, db, now: () => NOW });
  await app.ready();
  const headers = (cookie?: string) => ({
    'x-synodos-csrf': '1',
    origin: 'http://localhost:3000',
    ...(cookie ? { cookie } : {}),
  });
  const register = async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/auth/register',
      headers: headers(),
      payload: {
        email: `load-${randomUUID()}@example.com`,
        password: 'correct horse battery staple',
      },
    });
    const set = r.headers['set-cookie'];
    return {
      cookie: String(Array.isArray(set) ? set[0] : set).split(';')[0]!,
      id: r.json().user.id as string,
    };
  };
  const entryBody = () => ({
    engine: 'PROBABILITY',
    tradeType: 'PROBABILITY_VALUE',
    marketId: MARKET,
    outcomeId: 'yes',
    quantity: '5',
    limitPrice: '0.50',
    timeInForce: 'IOC',
    idempotencyKey: randomUUID(),
    probability: {
      value: '0.60',
      source: 'USER_ESTIMATE',
      uncertaintyLow: null,
      uncertaintyHigh: null,
    },
    scalp: null,
    rationale: {
      summary: 'Synthetic load thesis.',
      reasonsFor: ['load'],
      reasonsAgainst: ['load'],
      assumptions: [],
      uncertainties: [],
      confidence: 'LOW',
      entryConditions: 'load',
      exitConditions: 'load',
      stopConditions: 'load',
      evidence: [],
    },
  });

  // 1. Entries: one per user (8 concurrent), each expedited through the durable job path.
  const users: { cookie: string; id: string }[] = [];
  for (let i = 0; i < USERS; i += 1) users.push(await register());
  const entryLat: number[] = [];
  let non201 = 0;
  for (let i = 0; i < users.length; i += 8)
    await Promise.all(
      users.slice(i, i + 8).map(async (u) => {
        const t = performance.now();
        const r = await app.inject({
          method: 'POST',
          url: '/paper/entries',
          headers: headers(u.cookie),
          payload: entryBody(),
        });
        entryLat.push(performance.now() - t);
        if (r.statusCode !== 201) non201 += 1;
      }),
    );
  const { rows: open } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM positions WHERE market_id = $1 AND status = 'OPEN'`,
    [MARKET],
  );

  // 2. Settlement throughput: resolve, then drain SETTLE_MARKET; then a correction.
  const handlers = app.intel.handlers;
  const settle = async () => {
    const t = performance.now();
    let n = 0;
    for (;;) {
      const r = await runWorkerOnce(db, handlers, NOW, { kinds: ['SETTLE_MARKET'] });
      n += r.claimed;
      if (r.claimed === 0) break;
    }
    return { ms: performance.now() - t, jobs: n };
  };
  const base = {
    source: 'SYNTHETIC_FIXTURE' as const,
    evidenceRef: 'load',
    recordedBy: 'load',
    resolvedAt: NOW,
  };
  const e1 = await appendResolutionEvent(
    db,
    {
      ...base,
      marketId: MARKET,
      status: 'RESOLVED',
      outcomeId: 'yes',
      supersedesEventId: null,
      dedupeKey: 'load-1',
    },
    NOW,
  );
  const s1 = await settle();
  await appendResolutionEvent(
    db,
    {
      ...base,
      marketId: MARKET,
      status: 'RESOLVED',
      outcomeId: 'no',
      supersedesEventId: e1.event.event_id,
      dedupeKey: 'load-2',
    },
    NOW,
  );
  const s2 = await settle();
  const { rows: st } = await db.query<{ kind: string; n: number }>(
    `SELECT kind, count(*)::int AS n FROM market_settlements GROUP BY kind ORDER BY kind`,
  );
  const { rows: recon } = await db.query<{ bad: number }>(
    `SELECT count(*)::int AS bad FROM trade_reports r JOIN positions p ON p.report_id = r.id
      WHERE r.market_id = $1 AND r.status = 'SETTLED'
        AND (SELECT sum(amount) FROM ledger_entries l WHERE l.report_id = r.id)
            <> p.realized_pnl + COALESCE((SELECT sum(realized_pnl_delta) FROM market_settlements s
                                           WHERE s.report_id = r.id AND s.kind = 'CORRECTION'), 0)`,
    [MARKET],
  );

  // 3. Analytics latency for one user with N forecasts (bulk fixture rows across resolution states).
  const analytics = [];
  const markets = [
    'mock-scb-rate-cut-mar-2027',
    'mock-mockcoin-100k-2027',
    'mock-helix-launch-q2-2027',
    'syn-mck-1600-jun27',
  ];
  for (const mk of markets)
    await app.inject({
      method: 'POST',
      url: '/forecasts',
      headers: headers(users[0]!.cookie),
      payload: {
        idempotencyKey: randomUUID(),
        marketId: mk,
        outcomeId: 'yes',
        probabilityYes: '0.5',
      },
    }); // upserts the markets
  for (const [mk, status, outcome] of [
    [markets[0], 'RESOLVED', 'yes'],
    [markets[1], 'VOID', null],
    [markets[2], 'DISPUTED', null],
  ] as const)
    await appendResolutionEvent(
      db,
      {
        ...base,
        marketId: mk!,
        status,
        outcomeId: outcome,
        supersedesEventId: null,
        dedupeKey: `load-${mk}`,
      },
      NOW,
    );
  for (const n of FORECASTS) {
    const u = await register();
    await admin.query(
      `INSERT INTO user_forecasts (id, user_id, idempotency_key, market_id, outcome_id, probability_yes, probability_no,
         forecast_type, source, model_id, model_version, request_hash, category, horizon_seconds, data_class, created_at, expires_at)
       SELECT gen_random_uuid(), $1, gen_random_uuid(), ($3::text[])[1 + g % 5], 'yes',
              CASE WHEN $5 THEN round(((g::bigint * 7919) % 99999989 + 1)::numeric / 100000000, 8) ELSE ((g * 37) % 99 + 1) / 100.0 END,
              1 - CASE WHEN $5 THEN round(((g::bigint * 7919) % 99999989 + 1)::numeric / 100000000, 8) ELSE ((g * 37) % 99 + 1) / 100.0 END,
              'USER_ESTIMATE', 'PROBABILITY_WORKSPACE',
              'user-estimate', 'manual-' || (g % 3), repeat('a', 64), 'cat-' || (g % 4), (g % 40) * 86400, 'SYNTHETIC',
              $2::timestamptz - make_interval(secs => g), $2::timestamptz + interval '1 day'
         FROM generate_series(1, $4) g`,
      [u.id, NOW.toISOString(), [...markets, MARKET], n, DISTINCT],
    );
    const lat: number[] = [];
    let firstMs = 0; // cold: the first request computes every new log-loss term
    for (let i = 0; i < 30; i += 1) {
      const t = performance.now();
      const r = await app.inject({
        method: 'GET',
        url: '/analytics/forecasts?limit=25',
        headers: headers(u.cookie),
      });
      lat.push(performance.now() - t);
      if (i === 0) firstMs = lat[0]!;
      if (r.statusCode !== 200) throw new Error(`analytics ${r.statusCode}`);
    }
    const body = (
      await app.inject({ method: 'GET', url: '/analytics/forecasts', headers: headers(u.cookie) })
    ).json();
    analytics.push({
      forecasts: n,
      counts: body.counts,
      firstRequestMs: Number(firstMs.toFixed(1)),
      latencyMs: { p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: pct(lat, 100) },
    });
    process.stdout.write(
      `analytics n=${n}: first ${firstMs.toFixed(0)} ms, p50 ${pct(lat, 50)} ms p95 ${pct(lat, 95)} ms\n`,
    );
  }
  const out = {
    harness: 'apps/api/scripts/load/loop-bench.ts',
    measuredAt: new Date().toISOString(),
    environment: {
      cpus: cpus().length,
      memGb: Math.round(totalmem() / 2 ** 30),
      node: process.version,
    },
    entries: {
      users: USERS,
      non201,
      openPositions: open[0]!.n,
      latencyMs: { p50: pct(entryLat, 50), p95: pct(entryLat, 95), p99: pct(entryLat, 99) },
    },
    settlement: {
      firstSettlement: {
        reports: open[0]!.n,
        ms: Number(s1.ms.toFixed(0)),
        reportsPerSecond: Number((open[0]!.n / (s1.ms / 1000)).toFixed(1)),
      },
      correction: {
        reports: open[0]!.n,
        ms: Number(s2.ms.toFixed(0)),
        reportsPerSecond: Number((open[0]!.n / (s2.ms / 1000)).toFixed(1)),
      },
      records: st,
      reconciliationMismatches: recon[0]!.bad,
    },
    analytics,
  };
  process.stdout.write(`${JSON.stringify(out.entries)}\n${JSON.stringify(out.settlement)}\n`);
  writeFileSync(
    new URL(
      `../../../../docs/perf/results/loop${DISTINCT ? '-distinct' : ''}.json`,
      import.meta.url,
    ),
    JSON.stringify(out, null, 2),
  );
  await app.close();
  await db.end();
  await admin.end();
}

await main();
