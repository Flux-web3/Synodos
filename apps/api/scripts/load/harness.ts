// Load harness (Workstream J). LOCAL ONLY: it creates and drops a disposable database whose name must end
// in _load_test. All data is SYNTHETIC; nothing leaves this machine; no external service is used.
//
//   pnpm --filter @synodos/api load -- --profile small|medium|large|stress [--variants baseline,optimized]
//
// Profiles are "<propositions>/<API reads>": small 50/100, medium 500/1000, large 2500/5000, stress
// 10000/10000 (optional). For each variant the harness builds a fresh database and runs the real job
// pipeline (catalogue → ingestion fan-out → features → evaluation planning → per-proposition evaluation →
// alerts/lifecycle/scoring) to completion with the production handlers, then (optimized only) issues the
// API reads in-process and records EXPLAIN (ANALYZE, BUFFERS) plans with and without each index.
//   baseline  = row-by-row observation inserts, one job at a time
//   --pipeline-only skips the API reads and EXPLAIN section; --drop-index <name> drops one index after the
//   migrations (attribution runs, see scripts/load/ab.py); --out <file> writes the JSON there instead.
//   optimized = batched inserts (unnest, 500 rows), 8 concurrent jobs with per-queue fairness
// Results: docs/perf/results/<profile>.json (+ a printed summary). Numbers describe THIS machine only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { createSyntheticMarketData } from '@synodos/venues';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { migrate, resolveMigrationsDir } from '../../src/db/migrate';
import { createPool, type Db } from '../../src/db/pool';
import { mapBounded } from '../../src/intel/limit';
import { pipelineConfig, pipelineHandlers } from '../../src/intel/pipeline';
import { createIntelUniverse } from '../../src/intel/universe';
import { drainInline } from '../../src/intel/worker';
import { DEFAULT_PAPER_ASSUMPTIONS, PaperExecutionEngine } from '../../src/trading/execution';
import { PaperTradingService } from '../../src/trading/paperService';
import { syncReferenceData } from '../../src/trading/referenceData';
import { TradeReportRepository } from '../../src/trading/repository';
import { ensureAppRole } from '../ensure-app-role';

const PROFILES = {
  small: { propositions: 50, reads: 100 },
  medium: { propositions: 500, reads: 1000 },
  large: { propositions: 2500, reads: 5000 },
  stress: { propositions: 10_000, reads: 10_000 },
} as const;
type Profile = keyof typeof PROFILES;
const VARIANTS = {
  baseline: { concurrency: 1, rowByRow: true },
  optimized: { concurrency: 8, rowByRow: false },
} as const;
type Variant = keyof typeof VARIANTS;

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const profile = (arg('profile') ?? 'small') as Profile;
if (!(profile in PROFILES)) throw new Error(`unknown profile ${profile}`);
const variants = (arg('variants') ?? 'baseline,optimized').split(',') as Variant[];
const ADMIN_URL =
  process.env.LOAD_ADMIN_URL ??
  'postgres://synodos:synodos_local_dev@localhost:5432/synodos_load_test';
const RUNTIME_URL =
  process.env.LOAD_DATABASE_URL ??
  'postgres://synodos_app:synodos_app_local@localhost:5432/synodos_load_test';
const PIPELINE_ONLY = process.argv.includes('--pipeline-only');
const DROP_INDEX = arg('drop-index');
for (const u of [ADMIN_URL, RUNTIME_URL])
  if (!new URL(u).pathname.endsWith('_load_test'))
    throw new Error('Refusing: the load database name must end in _load_test');

const T0 = new Date('2026-12-03T09:00:30Z'); // fixed synthetic clock: reproducible runs
const { propositions, reads } = PROFILES[profile];
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const ms = (t: number) => Math.round(performance.now() - t);
const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};

async function freshDatabase(): Promise<void> {
  const dbName = new URL(ADMIN_URL).pathname.slice(1);
  const maint = new URL(ADMIN_URL);
  maint.pathname = '/postgres';
  const c = new pg.Client({ connectionString: maint.toString() });
  await c.connect();
  try {
    const id = pg.escapeIdentifier(dbName);
    await c.query(`DROP DATABASE IF EXISTS ${id} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${id}`);
    await c.query(`GRANT CONNECT ON DATABASE ${id} TO synodos_app`);
  } finally {
    await c.end();
  }
  await ensureAppRole(ADMIN_URL);
  const admin = new pg.Pool({ connectionString: ADMIN_URL });
  try {
    await migrate(admin, resolveMigrationsDir());
    if (DROP_INDEX) await admin.query(`DROP INDEX ${pg.escapeIdentifier(DROP_INDEX)}`);
  } finally {
    await admin.end();
  }
  const rt = new pg.Pool({ connectionString: RUNTIME_URL });
  try {
    await syncReferenceData(rt);
  } finally {
    await rt.end();
  }
}

function configFor() {
  return loadConfig({
    APP_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: RUNTIME_URL,
    DATABASE_MIGRATION_URL: ADMIN_URL,
    WEB_ORIGIN: 'http://localhost:3000',
    PUBLIC_WEB_URL: 'http://localhost:3000',
    MAIL_TRANSPORT: 'memory',
    AUTH_RATE_LIMIT_PER_MINUTE: '10000',
    INTEL_UNIVERSE: String(propositions),
    INTEL_PIPELINE_MODE: 'off',
    INTEL_MAX_QUEUED_EVALUATIONS: '1000000',
    DATABASE_POOL_MAX: '20',
  });
}

async function runPipeline(variant: Variant) {
  await freshDatabase();
  const config = configFor();
  const db = createPool(config);
  const now = () => T0;
  const universe = createIntelUniverse(propositions);
  const provider = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
  const trading = new PaperTradingService({
    db,
    provider,
    providerTimeoutMs: config.PROVIDER_TIMEOUT_MS,
    now,
    execution: new PaperExecutionEngine(DEFAULT_PAPER_ASSUMPTIONS),
    reports: new TradeReportRepository(),
    assumptions: DEFAULT_PAPER_ASSUMPTIONS,
  });
  const v = VARIANTS[variant];
  const handlers = pipelineHandlers({
    db,
    provider,
    providerTimeoutMs: config.PROVIDER_TIMEOUT_MS,
    now,
    trading,
    intervalMs: 0,
    log: silent,
    universe,
    mode: 'inline',
    cfg: { ...pipelineConfig(config), concurrency: v.concurrency, ingestRowByRow: v.rowByRow },
  });
  const t = performance.now();
  const r = await drainInline(db, handlers, now, {
    concurrency: v.concurrency,
    batchSize: 50,
    perQueueRunning: 8,
    maxBatches: 1_000_000,
    schedule: { evalIntervalMs: 60_000 },
  });
  const wallMs = ms(t);
  const q = async (sql: string) => (await db.query(sql)).rows;
  const counts = (
    await q(`SELECT
      (SELECT count(*) FROM propositions)::int AS propositions,
      (SELECT count(*) FROM venue_listings)::int AS listings,
      (SELECT count(*) FROM venue_listing_versions)::int AS listing_versions,
      (SELECT count(*) FROM instruments)::int AS instruments,
      (SELECT count(*) FROM market_observations)::int AS observations,
      (SELECT count(*) FROM feature_snapshots)::int AS feature_snapshots,
      (SELECT count(*) FROM signals)::int AS signals,
      (SELECT count(*) FROM signal_versions)::int AS signal_versions,
      (SELECT count(*) FROM jobs)::int AS jobs,
      (SELECT count(*) FROM jobs WHERE status = 'DEAD')::int AS dead_jobs,
      (SELECT count(*) FROM jobs WHERE status IN ('QUEUED', 'RUNNING'))::int AS unfinished_jobs,
      pg_database_size(current_database())::bigint AS db_bytes`)
  )[0];
  const kinds = await q(
    `SELECT kind, sum(runs)::int AS runs, sum(failures)::int AS failures, sum(total_ms)::int AS total_ms, max(max_ms)::int AS max_ms
       FROM job_kind_stats GROUP BY kind ORDER BY sum(total_ms) DESC`,
  );
  const out = {
    variant,
    concurrency: v.concurrency,
    ingest: v.rowByRow ? 'row-by-row' : 'batched',
    wallMs,
    jobs: r,
    jobsPerSecond: Math.round((r.claimed / Math.max(1, wallMs)) * 1000 * 10) / 10,
    counts,
    kinds,
  };
  return { out, db, config };
}

async function apiReads(db: Db, config: ReturnType<typeof configFor>) {
  const app = await buildApp({
    config,
    db,
    now: () => T0,
    universe: createIntelUniverse(propositions),
  });
  await app.ready();
  const reg = await app.inject({
    method: 'POST',
    url: '/auth/register',
    headers: { 'content-type': 'application/json', 'x-synodos-csrf': '1' },
    payload: { email: `load-${Date.now()}@example.com`, password: 'correct horse battery staple' },
  });
  if (reg.statusCode !== 201) throw new Error(`register failed ${reg.statusCode} ${reg.body}`);
  const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
  const ids = (
    await db.query<{ id: string }>(`SELECT proposition_id AS id FROM propositions ORDER BY 1`)
  ).rows.map((r) => r.id);
  const cursors: Record<string, string | null> = {};
  const ENDPOINTS: { name: string; path: (i: number) => string; walk?: boolean }[] = [
    { name: 'propositions:page', path: () => '/propositions?status=ALL&limit=25', walk: true },
    { name: 'signals:history-page', path: () => '/signals?live=false&limit=25', walk: true },
    {
      name: 'propositions:detail',
      path: (i) => `/propositions/${encodeURIComponent(ids[(i * 7919) % ids.length]!)}`,
    },
    {
      name: 'propositions:category',
      path: () => '/propositions?status=ALL&category=Sports&limit=25',
      walk: true,
    },
    {
      name: 'propositions:search',
      path: () => '/propositions?status=ALL&q=fictional&limit=25',
      walk: true,
    },
    { name: 'signals:live', path: () => '/signals?limit=25', walk: true },
  ];
  const lat: Record<string, number[]> = {};
  const status: Record<string, number> = {};
  const t = performance.now();
  await mapBounded(
    Array.from({ length: reads }, (_, i) => i),
    16,
    async (i) => {
      const e = ENDPOINTS[i % ENDPOINTS.length]!;
      let url = e.path(i);
      if (e.walk && cursors[e.name]) url += `&cursor=${encodeURIComponent(cursors[e.name]!)}`;
      const s = performance.now();
      const res = await app.inject({ method: 'GET', url, headers: { cookie } });
      (lat[e.name] ??= []).push(performance.now() - s);
      status[res.statusCode] = (status[res.statusCode] ?? 0) + 1;
      if (e.walk && res.statusCode === 200) cursors[e.name] = res.json().nextCursor ?? null;
    },
  );
  const wallMs = ms(t);
  await app.close();
  const all = Object.values(lat).flat();
  return {
    requests: reads,
    concurrency: 16,
    wallMs,
    requestsPerSecond: Math.round((reads / Math.max(1, wallMs)) * 1000),
    status,
    overall: { p50: pct(all, 50), p95: pct(all, 95), p99: pct(all, 99), max: pct(all, 100) },
    byEndpoint: Object.fromEntries(
      Object.entries(lat).map(([k, xs]) => [
        k,
        { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99) },
      ]),
    ),
  };
}

/** EXPLAIN (ANALYZE, BUFFERS) with the index, then with it dropped inside a rolled-back transaction. */
async function indexEvidence() {
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  const plan = async (sql: string) => {
    const { rows } = await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
    const top = rows[0]['QUERY PLAN'][0];
    const nodes: string[] = [];
    const walk = (n: { 'Node Type': string; 'Index Name'?: string; Plans?: unknown[] }) => {
      nodes.push(n['Index Name'] ? `${n['Node Type']}(${n['Index Name']})` : n['Node Type']);
      for (const p of (n.Plans ?? []) as (typeof n)[]) walk(p);
    };
    walk(top.Plan);
    return {
      executionMs: Math.round(top['Execution Time'] * 100) / 100,
      sharedHit: top.Plan['Shared Hit Blocks'] ?? 0,
      sharedRead: top.Plan['Shared Read Blocks'] ?? 0,
      nodes: nodes.slice(0, 8),
    };
  };
  const CASES: { index: string | null; purpose: string; sql: string; setup?: string }[] = [
    {
      index: 'propositions_discovery_idx',
      purpose: 'Discover first page (keyset order)',
      sql: `SELECT proposition_id FROM propositions WHERE mode = 'LIVE_SYNTHETIC' ORDER BY observe_at, proposition_id LIMIT 26`,
    },
    {
      index: 'propositions_category_idx',
      purpose: 'Discover filtered by category',
      sql: `SELECT proposition_id FROM propositions WHERE mode = 'LIVE_SYNTHETIC' AND category = 'Sports' ORDER BY observe_at, proposition_id LIMIT 26`,
    },
    {
      index: null,
      purpose: 'Full-text search as the API runs it (no dedicated index: filtered keyset scan)',
      sql: `SELECT proposition_id FROM propositions WHERE mode = 'LIVE_SYNTHETIC' AND search_tsv @@ to_tsquery('simple', 'qx001') ORDER BY observe_at, proposition_id LIMIT 26`,
    },
    {
      index: 'signals_feed_idx',
      purpose: 'Signal feed keyset order',
      sql: `SELECT signal_id FROM signals ORDER BY (CASE state WHEN 'ENTRY_TRIGGERED' THEN 0 WHEN 'EXIT_TRIGGERED' THEN 1 WHEN 'WATCH' THEN 2 ELSE 3 END), state_changed_at DESC, signal_id LIMIT 26`,
    },
    {
      index: 'jobs_claim_idx',
      purpose:
        'Job claim candidates (20,000 queued jobs inserted for the measurement, rolled back)',
      setup: `INSERT INTO jobs (kind, dedupe_key, run_after, queue, priority) SELECT 'EVALUATE_PROPOSITION', 'explain-' || g, now() - interval '1 minute', 'category:' || (g % 6), 50 FROM generate_series(1, 20000) g`,
      sql: `SELECT id FROM jobs WHERE status = 'QUEUED' AND run_after <= now() ORDER BY priority, run_after, id LIMIT 50`,
    },
    {
      index: 'venue_listings_proposition_idx',
      purpose: 'Listings of one proposition',
      sql: `SELECT listing_id FROM venue_listings WHERE proposition_id = (SELECT proposition_id FROM propositions ORDER BY proposition_id DESC LIMIT 1)`,
    },
    {
      index: null,
      purpose:
        'Latest contract match for a listing version (served by the UNIQUE listing/matcher/terms key)',
      sql: `SELECT cm.result FROM contract_matches cm JOIN (SELECT listing_id, terms_hash FROM venue_listings ORDER BY listing_id LIMIT 1) l ON cm.listing_id = l.listing_id AND cm.listing_terms_hash = l.terms_hash ORDER BY cm.id DESC LIMIT 1`,
    },
    {
      index: null,
      purpose:
        'Latest feature snapshot per instrument (served by the primary key, scanned backward)',
      sql: `SELECT as_of FROM feature_snapshots WHERE instrument_id = (SELECT instrument_id FROM instruments ORDER BY instrument_id DESC LIMIT 1) ORDER BY as_of DESC LIMIT 1`,
    },
  ];
  const out = [];
  try {
    for (const k of CASES) {
      await c.query('BEGIN');
      try {
        if (k.setup) await c.query(k.setup);
        await c.query('ANALYZE');
        const withIdx = await plan(k.sql);
        let without = null;
        if (k.index) {
          await c.query(`DROP INDEX ${pg.escapeIdentifier(k.index)}`);
          without = await plan(k.sql);
        }
        out.push({ index: k.index, purpose: k.purpose, with: withIdx, without });
      } finally {
        await c.query('ROLLBACK');
      }
    }
  } finally {
    await c.end();
  }
  return out;
}

const results: Record<string, unknown> = {
  profile,
  propositions,
  reads,
  clock: T0.toISOString(),
  machine: { node: process.version, cpus: (await import('node:os')).cpus().length },
  dataClass: 'SYNTHETIC',
  ...(DROP_INDEX ? { droppedIndex: DROP_INDEX } : {}),
};
const pipeline: unknown[] = [];
for (const v of variants) {
  process.stdout.write(`[${profile}] pipeline ${v}…\n`);
  const { out, db, config } = await runPipeline(v);
  pipeline.push(out);
  process.stdout.write(
    `  ${out.wallMs} ms, ${out.jobs.claimed} jobs, dead ${out.counts.dead_jobs}\n`,
  );
  if (!PIPELINE_ONLY && (v === 'optimized' || variants.length === 1)) {
    process.stdout.write(`[${profile}] API reads…\n`);
    results.api = await apiReads(db, config);
    await db.end();
    process.stdout.write(`[${profile}] EXPLAIN with and without indexes…\n`);
    results.indexes = await indexEvidence();
  } else await db.end();
}
results.pipeline = pipeline;
const dir = new URL('../../../../docs/perf/results/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(
  arg('out') ?? new URL(`${profile}.json`, dir),
  `${JSON.stringify(results, null, 2)}\n`,
);
process.stdout.write(
  `${JSON.stringify(
    {
      profile,
      pipeline: pipeline.map((p) => {
        const x = p as { variant: string; wallMs: number; jobsPerSecond: number; counts: unknown };
        return { variant: x.variant, wallMs: x.wallMs, jobsPerSecond: x.jobsPerSecond };
      }),
      api: (results.api as { overall: unknown; requestsPerSecond: number } | undefined)?.overall,
    },
    null,
    2,
  )}\n`,
);
