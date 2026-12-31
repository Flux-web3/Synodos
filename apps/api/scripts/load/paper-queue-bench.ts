// Build 6 — how paper execution and settlement behave at different queue limits. LOCAL ONLY, $0: a disposable
// *_load_test database, the SYNTHETIC provider, the real API (in-process) and real worker processes.
//
//   pnpm --filter @synodos/api exec tsx scripts/load/paper-queue-bench.ts [--users 300] [--quick]
//
// A. Inline mode (the API executes its own order): closed-loop clients; share answered 201 / 202 and latency.
// B. Worker mode: a burst queued behind a closed queue, then released: jobs/s through 3 workers x 4 slots.
// C. Settlement: 3 markets released together to 1 worker x 3 slots, with paper orders arriving meanwhile:
//    settlement time, and how long the orders wait.
// Every cell runs twice, the second time in reverse order. Results: docs/perf/results/paper-queues.json.
// Evidence for sizing on THIS machine only; not hosted capacity.
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { migrate, resolveMigrationsDir } from '../../src/db/migrate';
import { createPool } from '../../src/db/pool';
import { runWorkerOnce } from '../../src/intel/jobs';
import { setQueueLimit } from '../../src/intel/ops';
import { createIntelUniverse } from '../../src/intel/universe';
import { appendResolutionEvent } from '../../src/loop/resolution';
import { syncReferenceData } from '../../src/trading/referenceData';
import { ensureAppRole } from '../ensure-app-role';
import { explicitDatabase } from '../../../../scripts/db/explicit-database.mjs';

const at = process.argv.indexOf('--users');
const QUICK = process.argv.includes('--quick');
const USERS = at >= 0 ? Number(process.argv[at + 1]) : QUICK ? 30 : 300;
const ADMIN = explicitDatabase('LOAD_ADMIN_DATABASE_URL', '_test');
const RUNTIME = explicitDatabase('LOAD_DATABASE_URL', '_test');
const EXEC_MARKET = 'mock-arvenia-election-2027'; // never resolved here
// Other fictional markets with a tradable book; only their settlement is measured.
const SETTLE_MARKETS = createIntelUniverse('medium')
  .seeds.mock.filter(
    (m) =>
      m.id.startsWith('u-mock-') &&
      m.status === 'OPEN' &&
      m.baseYesTicks >= 30 &&
      m.baseYesTicks <= 70 &&
      m.halfSpreadTicks <= 2 &&
      (m.depthScale ?? 1) === 1,
  )
  .slice(0, 3)
  .map((m) => m.id);
/** [own probability, limit price]: well through the book, so the minute-by-minute mock drift is irrelevant. */
const PRICE = ['0.97', '0.95'] as const;
const ENV: Record<string, string> = {
  APP_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: RUNTIME,
  WEB_ORIGIN: 'http://localhost:3000',
  PUBLIC_WEB_URL: 'http://localhost:3000',
  MAIL_TRANSPORT: 'memory',
  AUTH_RATE_LIMIT_PER_MINUTE: '10000',
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? Number(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!.toFixed(1))
    : null;
};
const both = <T>(xs: T[]) => [
  ...xs.map((x) => ({ x, rep: 1 })),
  ...[...xs].reverse().map((x) => ({ x, rep: 2 })),
];
const say = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);

async function main() {
  const maint = new URL(ADMIN);
  maint.pathname = '/postgres';
  const m = new pg.Client({ connectionString: maint.toString() });
  await m.connect();
  await m.query('DROP DATABASE IF EXISTS synodos_queue_load_test WITH (FORCE)');
  await m.query('CREATE DATABASE synodos_queue_load_test');
  await m.query('GRANT CONNECT ON DATABASE synodos_queue_load_test TO synodos_app');
  await m.end();
  await ensureAppRole(ADMIN);
  const admin = new pg.Pool({ connectionString: ADMIN, max: 4 });
  await migrate(admin, resolveMigrationsDir());
  const conf = (mode: string) =>
    loadConfig({ ...ENV, INTEL_UNIVERSE: 'medium', INTEL_PIPELINE_MODE: mode });
  const db = createPool(conf('off'));
  await syncReferenceData(db);
  const inline = await buildApp({ config: conf('off'), db }); // executes its own orders
  const queued = await buildApp({ config: conf('worker'), db }); // only queues them
  await inline.ready();
  await queued.ready();
  type App = typeof inline;

  const headers = (cookie?: string) => ({
    'x-synodos-csrf': '1',
    origin: 'http://localhost:3000',
    ...(cookie ? { cookie } : {}),
  });
  const users: string[] = [];
  for (let i = 0; i < USERS; i += 1) {
    const r = await inline.inject({
      method: 'POST',
      url: '/auth/register',
      headers: headers(),
      payload: {
        email: `load-${randomUUID()}@example.com`,
        password: 'correct horse battery staple',
      },
    });
    const c = r.headers['set-cookie'];
    users.push(String(Array.isArray(c) ? c[0] : c).split(';')[0]!);
  }
  let turn = 0;
  const errors: Record<string, number> = {};
  const enter = async (app: App, marketId: string, cookie = users[turn++ % users.length]!) => {
    const [value, limitPrice] = PRICE;
    const r = await app.inject({
      method: 'POST',
      url: '/paper/entries',
      headers: headers(cookie),
      payload: {
        engine: 'PROBABILITY',
        tradeType: 'PROBABILITY_VALUE',
        marketId,
        outcomeId: 'yes',
        quantity: '5',
        limitPrice,
        timeInForce: 'IOC',
        idempotencyKey: randomUUID(),
        probability: {
          value,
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
      },
    });
    if (r.statusCode !== 201 && r.statusCode !== 202) {
      const k = `${r.statusCode} ${String(r.json().error?.code ?? r.json().code ?? '')}`;
      errors[k] = (errors[k] ?? 0) + 1;
    }
    return r.statusCode;
  };
  /** `clients` closed-loop clients issue `n` entries. */
  const load = async (app: App, marketId: string, n: number, clients: number) => {
    const codes: number[] = [];
    const lat: number[] = [];
    let left = n;
    const t = performance.now();
    await Promise.all(
      Array.from({ length: clients }, async () => {
        while (left-- > 0) {
          const s = performance.now();
          codes.push(await enter(app, marketId));
          lat.push(performance.now() - s);
        }
      }),
    );
    return { codes, lat, ms: performance.now() - t };
  };
  const pending = async (kind: string) =>
    (
      await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM jobs WHERE kind = $1 AND status IN ('QUEUED', 'RUNNING')`,
        [kind],
      )
    ).rows[0]!.n;
  const drained = async (kind: string) => {
    while ((await pending(kind)) > 0) await sleep(20);
  };

  // ---------------------------------------------------------------- A. inline mode
  const nA = QUICK ? 40 : 120;
  const A = [];
  for (const clients of [4, 16])
    for (const { x: limit, rep } of both([1, 2, 4, 8, 16])) {
      await setQueueLimit(db, 'paper:exec', limit);
      const r = await load(inline, EXEC_MARKET, nA, clients);
      const n = (c: number) => r.codes.filter((x) => x === c).length;
      const row = {
        limit,
        clients,
        rep,
        entries: nA,
        executed201: n(201),
        queued202: n(202),
        other: nA - n(201) - n(202),
        entriesPerSecond: Number((nA / (r.ms / 1000)).toFixed(1)),
        latencyMs: { p50: pct(r.lat, 50), p95: pct(r.lat, 95), p99: pct(r.lat, 99) },
      };
      A.push(row);
      say({ A: row });
      // Clear what stayed queued so the next cell starts empty.
      await setQueueLimit(db, 'paper:exec', 16);
      while ((await pending('EXECUTE_PAPER_ORDER')) > 0)
        await runWorkerOnce(db, inline.intel.handlers, new Date(), {
          kinds: ['EXECUTE_PAPER_ORDER'],
          concurrency: 8,
          clock: () => new Date(),
        });
    }

  // Real worker processes (they also run the normal curated pipeline in the background).
  let workers: ChildProcess[] = [];
  const startWorkers = async (n: number, concurrency: number) => {
    workers = Array.from({ length: n }, () =>
      spawn(process.execPath, ['--import', 'tsx', 'src/worker.ts'], {
        cwd: new URL('../../', import.meta.url).pathname,
        env: { ...process.env, ...ENV, WORKER_CONCURRENCY: String(concurrency) },
        stdio: 'ignore',
      }),
    );
    for (;;) {
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM worker_heartbeats WHERE state = 'RUNNING' AND last_seen_at > now() - interval '10 seconds'`,
      );
      if (rows[0]!.n >= n) break;
      await sleep(200);
    }
    await sleep(8_000); // let the start-up pipeline burst finish
  };
  const stopWorkers = async () => {
    await Promise.all(
      workers.map(
        (w) =>
          new Promise<void>((res) => {
            w.once('exit', () => res());
            w.kill('SIGTERM');
          }),
      ),
    );
    await admin.query(`UPDATE worker_heartbeats SET last_seen_at = now() - interval '1 hour'`);
  };

  // ---------------------------------------------------------------- B. worker mode, burst
  const nB = QUICK ? 60 : 240;
  const B = [];
  await startWorkers(3, 4);
  for (const { x: limit, rep } of both([1, 2, 4, 8, 12])) {
    await setQueueLimit(db, 'paper:exec', 0);
    const { codes } = await load(queued, EXEC_MARKET, nB, 8);
    const { rows: before } = await admin.query<{ id: string }>(
      `SELECT id::text FROM jobs WHERE kind = 'EXECUTE_PAPER_ORDER' AND status = 'QUEUED'`,
    );
    const ids = before.map((r) => r.id);
    const t = performance.now();
    await setQueueLimit(db, 'paper:exec', limit);
    await drained('EXECUTE_PAPER_ORDER');
    const ms = performance.now() - t;
    const { rows } = await admin.query<{ expired: number; run95: number }>(
      `SELECT count(*) FILTER (WHERE o.status = 'EXPIRED')::int AS expired,
              percentile_disc(0.95) WITHIN GROUP (ORDER BY j.last_duration_ms)::int AS run95
         FROM jobs j JOIN orders o ON j.dedupe_key = 'paper-exec:' || o.id WHERE j.id = ANY ($1::bigint[])`,
      [ids],
    );
    const row = {
      limit,
      rep,
      queued: codes.filter((c) => c === 202).length,
      drainMs: Math.round(ms),
      jobsPerSecond: Number((ids.length / (ms / 1000)).toFixed(1)),
      jobRunP95Ms: rows[0]!.run95,
      expired: rows[0]!.expired,
    };
    B.push(row);
    say({ B: row });
  }
  await stopWorkers();

  // ---------------------------------------------------------------- C. settlement beside execution
  await setQueueLimit(db, 'paper:exec', 8);
  const heads: Record<string, string | null> = {};
  for (const mk of SETTLE_MARKETS) {
    heads[mk] = null;
    let i = 0;
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        while (i < users.length) await enter(inline, mk, users[i++]!);
      }),
    );
  }
  await setQueueLimit(db, 'paper:exec', 16);
  while (
    (
      await runWorkerOnce(db, inline.intel.handlers, new Date(), {
        kinds: ['EXECUTE_PAPER_ORDER'],
        concurrency: 8,
        clock: () => new Date(),
      })
    ).claimed > 0
  );
  await setQueueLimit(db, 'paper:exec', 8);
  const { rows: pos } = await admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM positions WHERE status = 'OPEN' AND market_id = ANY ($1)`,
    [SETTLE_MARKETS],
  );
  const C = [];
  await startWorkers(1, 3);
  let round = 0;
  for (const { x: limit, rep } of both([1, 2, 8])) {
    round += 1;
    await setQueueLimit(db, 'paper:settlement', 0);
    const now = new Date();
    for (const mk of SETTLE_MARKETS) {
      const e = await appendResolutionEvent(
        db,
        {
          marketId: mk,
          status: 'RESOLVED',
          outcomeId: round % 2 ? 'yes' : 'no',
          source: 'SYNTHETIC_FIXTURE',
          evidenceRef: 'load',
          recordedBy: 'load',
          resolvedAt: now,
          supersedesEventId: heads[mk]!,
          dedupeKey: `load-${mk}-${round}`,
        },
        now,
      );
      heads[mk] = e.event.event_id;
    }
    const since = new Date();
    const t = performance.now();
    await setQueueLimit(db, 'paper:settlement', limit);
    let settling = true;
    // One paper order every 100 ms while the settlement runs.
    const orders = (async () => {
      const sent: Promise<number>[] = [];
      while (settling) {
        sent.push(enter(queued, EXEC_MARKET));
        await sleep(100);
      }
      return (await Promise.all(sent)).length;
    })();
    await drained('SETTLE_MARKET');
    const ms = performance.now() - t;
    settling = false;
    const sent = await orders;
    await drained('EXECUTE_PAPER_ORDER');
    const { rows } = await admin.query<{ w: number }>(
      `SELECT (EXTRACT(EPOCH FROM started_at - run_after) * 1000)::float8 AS w FROM jobs
        WHERE kind = 'EXECUTE_PAPER_ORDER' AND run_after >= $1`,
      [since.toISOString()],
    );
    const waits = rows.map((r) => r.w);
    const row = {
      limit,
      rep,
      kind: round === 1 ? 'first settlement' : 'correction',
      positions: pos[0]!.n,
      settleMs: Math.round(ms),
      reportsPerSecond: Number((pos[0]!.n / (ms / 1000)).toFixed(1)),
      ordersDuring: sent,
      orderWaitMs: { p50: pct(waits, 50), p95: pct(waits, 95), max: pct(waits, 100) },
    };
    C.push(row);
    say({ C: row });
  }
  await stopWorkers();

  const { rows: bad } = await admin.query<{ dead: number; mismatched: number }>(
    `SELECT (SELECT count(*)::int FROM jobs WHERE status = 'DEAD') AS dead,
            (SELECT count(*)::int FROM trade_reports r JOIN positions p ON p.report_id = r.id
              WHERE r.status = 'SETTLED' AND (SELECT sum(amount) FROM ledger_entries l WHERE l.report_id = r.id)
                <> p.realized_pnl + COALESCE((SELECT sum(realized_pnl_delta) FROM market_settlements s
                                               WHERE s.report_id = r.id AND s.kind = 'CORRECTION'), 0)) AS mismatched`,
  );
  const out = {
    harness: 'apps/api/scripts/load/paper-queue-bench.ts',
    label: 'LOCAL, SYNTHETIC; not hosted capacity',
    measuredAt: new Date().toISOString(),
    environment: {
      cpu: cpus()[0]!.model,
      cpus: cpus().length,
      memGb: Math.round(totalmem() / 2 ** 30),
      node: process.version,
    },
    users: USERS,
    inlineMode: A,
    workerBurst: B,
    settlementBesideExecution: C,
    rejectedEntries: errors,
    deadJobs: bad[0]!.dead,
    reconciliationMismatches: bad[0]!.mismatched,
  };
  say({ rejectedEntries: errors, ...bad[0] });
  if (!QUICK)
    writeFileSync(
      new URL('../../../../docs/perf/results/paper-queues.json', import.meta.url),
      JSON.stringify(out, null, 2) + '\n',
    );
  await inline.close();
  await queued.close();
  await db.end();
  await admin.end();
}

await main();
