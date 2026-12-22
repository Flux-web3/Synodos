// Build 6 — scheduler performance investigation. LOCAL ONLY, $0: a disposable *_load_test database,
// synthetic job rows, the production claim path (claimJobsDetailed / runWorkerOnce). No external service.
//
//   pnpm --filter @synodos/api exec tsx scripts/load/scheduler-bench.ts [--sizes 50,500,2500,5000,10000]
//        [--history 0,200000] [--variant baseline|optimized] [--out docs/perf/results/scheduler-<variant>.json]
//
// For every (backlog size × retained history) cell, on a fresh table:
//   backlog   = due QUEUED jobs spread over 64 category queues (EVALUATE_PROPOSITION, priority 40) plus
//               10 % not-yet-due retries (run_after in the future, attempts 1–4) and 1 % DEAD rows;
//   history   = SUCCEEDED rows (what 48 h of retention keeps) — they never qualify but sit in the table;
//   measured  = EXPLAIN (ANALYZE, BUFFERS) of the candidate query, single-claimer claim latency (p50/p95/p99
//               over 40 claims of 20), 4-way concurrent drain throughput with a no-op handler, and the queue
//               wait of an EXECUTE_PAPER_ORDER job (priority 9, own queue) enqueued behind the backlog.
// variant baseline drops jobs_queue_claim_idx (migration 0016); optimized keeps it. Write cost: the bulk
// enqueue time of the due backlog, with and without the index.
// Numbers describe THIS container only.
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import { loadConfig } from '../../src/config';
import { migrate, resolveMigrationsDir } from '../../src/db/migrate';
import { createPool, type Db } from '../../src/db/pool';
import {
  claimJobsDetailed,
  enqueueJob,
  runWorkerOnce,
  type JobHandlers,
} from '../../src/intel/jobs';
import { ensureAppRole } from '../ensure-app-role';

const arg = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1]! : d;
};
const SIZES = arg('sizes', '50,500,2500,5000,10000').split(',').map(Number);
const HISTORY = arg('history', '0,50000').split(',').map(Number);
const VARIANT = arg('variant', 'baseline');
const OUT = arg('out', `../../docs/perf/results/scheduler-${VARIANT}.json`);
const ADMIN =
  process.env.LOAD_ADMIN_DATABASE_URL ??
  'postgres://synodos:synodos_local_dev@localhost:5432/synodos_sched_load_test';
const RUNTIME =
  process.env.LOAD_DATABASE_URL ??
  'postgres://synodos_app:synodos_app_local@localhost:5432/synodos_sched_load_test';
const NOW = new Date('2026-12-03T09:00:30.000Z');
const QUEUES = 64;

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? Number(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!.toFixed(2))
    : 0;
};

async function freshDb(): Promise<void> {
  const dbName = new URL(ADMIN).pathname.slice(1);
  if (!dbName.endsWith('_load_test')) throw new Error('refusing a non-load database');
  const maint = new URL(ADMIN);
  maint.pathname = '/postgres';
  const m = new pg.Client({ connectionString: maint.toString() });
  await m.connect();
  await m.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(dbName)} WITH (FORCE)`);
  await m.query(`CREATE DATABASE ${pg.escapeIdentifier(dbName)}`);
  await m.query(`GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(dbName)} TO synodos_app`);
  await m.end();
  await ensureAppRole(ADMIN);
  const a = new pg.Pool({ connectionString: ADMIN });
  await migrate(a, resolveMigrationsDir());
  // baseline = the scheduler as it was before Build 6's migration 0016 (index dropped);
  // optimized = with jobs_queue_claim_idx (0016). The claim code is identical in both.
  if (VARIANT === 'baseline') await a.query(`DROP INDEX jobs_queue_claim_idx`);
  await a.end();
}

async function seed(admin: pg.Pool, size: number, history: number): Promise<number> {
  await admin.query(`ALTER TABLE jobs DISABLE TRIGGER USER`); // bulk fixture rows (owner, rolled forward)
  await admin.query(`DELETE FROM jobs`);
  await admin.query(`ALTER TABLE jobs ENABLE TRIGGER USER`);
  const t0 = performance.now();
  // Due backlog across 64 queues.
  await admin.query(
    `INSERT INTO jobs (kind, payload, dedupe_key, run_after, queue, priority)
     SELECT 'EVALUATE_PROPOSITION', '{}'::jsonb, 'due:' || g, $1::timestamptz - make_interval(secs => g % 600),
            'category:q' || (g % ${QUEUES}), 40 FROM generate_series(1, $2) g`,
    [NOW.toISOString(), size],
  );
  const enqueueMs = performance.now() - t0;
  // Not-yet-due retries (10 %) and DEAD rows (1 %).
  await admin.query(
    `INSERT INTO jobs (kind, payload, dedupe_key, run_after, queue, priority, attempts, last_error_category)
     SELECT 'EVALUATE_PROPOSITION', '{}'::jsonb, 'retry:' || g, $1::timestamptz + make_interval(secs => 5 + g % 300),
            'category:q' || (g % ${QUEUES}), 40, 1 + g % 4, 'DB_40001' FROM generate_series(1, $2) g`,
    [NOW.toISOString(), Math.ceil(size / 10)],
  );
  await admin.query(
    `INSERT INTO jobs (kind, payload, dedupe_key, run_after, queue, priority, status, attempts, completed_at)
     SELECT 'EVALUATE_PROPOSITION', '{}'::jsonb, 'dead:' || g, $1, 'category:q' || (g % ${QUEUES}), 40, 'DEAD', 5, $1
       FROM generate_series(1, $2) g`,
    [NOW.toISOString(), Math.ceil(size / 100)],
  );
  if (history > 0)
    await admin.query(
      `INSERT INTO jobs (kind, payload, dedupe_key, run_after, queue, priority, status, attempts, completed_at)
       SELECT 'EVALUATE_PROPOSITION', '{}'::jsonb, 'done:' || g, $1, 'category:q' || (g % ${QUEUES}), 40,
              'SUCCEEDED', 1, $1 FROM generate_series(1, $2) g`,
      [NOW.toISOString(), history],
    );
  await admin.query(`ANALYZE jobs`);
  return enqueueMs;
}

const CANDIDATES = `SELECT queue, LEAST(count(*), 20)::int AS due FROM jobs
  WHERE ((status = 'QUEUED' AND run_after <= $1) OR (status = 'RUNNING' AND locked_until < $1))
    AND attempts < max_attempts
  GROUP BY queue ORDER BY min(priority), min(run_after), queue LIMIT 64`;

function planSummary(node: Record<string, unknown>): string {
  const parts: string[] = [];
  const walk = (n: Record<string, unknown>) => {
    const idx = n['Index Name'] ? `(${String(n['Index Name'])})` : '';
    parts.push(`${String(n['Node Type'])}${idx}`);
    for (const c of (n.Plans as Record<string, unknown>[] | undefined) ?? []) walk(c);
  };
  walk(node);
  return parts.join(' → ');
}

async function main() {
  await freshDb();
  const admin = new pg.Pool({ connectionString: ADMIN, max: 4 });
  const config = loadConfig({
    APP_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: RUNTIME,
    WEB_ORIGIN: 'http://localhost:3000',
    PUBLIC_WEB_URL: 'http://localhost:3000',
    DATABASE_POOL_MAX: '20',
  });
  const db: Db = createPool(config);
  const noop: JobHandlers = {
    EVALUATE_PROPOSITION: async () => undefined,
    EXECUTE_PAPER_ORDER: async () => undefined,
  };
  const cells = [];
  for (const history of HISTORY)
    for (const size of SIZES) {
      const enqueueMs = await seed(admin, size, history);
      const { rows: ex } = await admin.query<{ 'QUERY PLAN': [Record<string, unknown>] }>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${CANDIDATES}`,
        [NOW.toISOString()],
      );
      const root = ex[0]!['QUERY PLAN'][0]!;
      const plan = root.Plan as Record<string, unknown>;
      // Claim latency: one claimer, claims of 20 (released immediately so the backlog stays the same).
      const lat: number[] = [];
      for (let i = 0; i < 40; i += 1) {
        const t = performance.now();
        const r = await claimJobsDetailed(db, 'bench', 20, NOW, { leaseMs: 60_000 });
        lat.push(performance.now() - t);
        if (r.jobs.length)
          await admin.query(
            `UPDATE jobs SET status = 'QUEUED', attempts = attempts - 1, lease_token = NULL, locked_until = NULL
              WHERE id = ANY ($1::bigint[])`,
            [r.jobs.map((j) => j.id)],
          );
      }
      // Paper execution queue wait: one EXECUTE_PAPER_ORDER job behind the whole backlog.
      await enqueueJob(
        db,
        'EXECUTE_PAPER_ORDER',
        {},
        {
          dedupeKey: `bench-exec:${size}:${history}`,
          runAfter: NOW,
          queue: 'paper:exec',
        },
      );
      const tExec = performance.now();
      let execClaims = 0;
      for (; execClaims < 50; execClaims += 1) {
        const r = await claimJobsDetailed(db, 'bench-exec', 20, NOW, { leaseMs: 60_000 });
        if (r.jobs.some((j) => j.kind === 'EXECUTE_PAPER_ORDER')) break;
      }
      const execWaitMs = performance.now() - tExec;
      // Throughput: 4 concurrent claimers draining (no-op handlers), capped at 3 000 jobs or 20 s.
      await admin.query(
        `UPDATE jobs SET status = 'QUEUED', attempts = 0, lease_token = NULL, locked_until = NULL WHERE status = 'RUNNING'`,
      );
      const target = Math.min(size, 3000);
      let done = 0;
      const t1 = performance.now();
      await Promise.all(
        [0, 1, 2, 3].map(async (w) => {
          while (done < target && performance.now() - t1 < 20_000) {
            const r = await runWorkerOnce(db, noop, NOW, {
              workerId: `bench-${w}`,
              limit: 20,
              concurrency: 4,
              clock: () => NOW,
            });
            done += r.succeeded;
            if (r.claimed === 0) break;
          }
        }),
      );
      const secs = (performance.now() - t1) / 1000;
      const { rows: rel } = await admin.query<{ total: string; idx: string }>(
        `SELECT pg_size_pretty(pg_total_relation_size('jobs')) AS total,
                pg_size_pretty(pg_indexes_size('jobs')) AS idx`,
      );
      const cell = {
        size,
        history,
        tableRows: size + Math.ceil(size / 10) + Math.ceil(size / 100) + history + 1,
        enqueueMsForBacklog: Number(enqueueMs.toFixed(1)),
        candidateQuery: {
          executionMs: Number(root['Execution Time']),
          planningMs: Number(root['Planning Time']),
          sharedHit: Number(plan['Shared Hit Blocks'] ?? 0),
          sharedRead: Number(plan['Shared Read Blocks'] ?? 0),
          plan: planSummary(plan),
        },
        claimLatencyMs: {
          p50: pct(lat, 50),
          p95: pct(lat, 95),
          p99: pct(lat, 99),
          max: pct(lat, 100),
        },
        paperExecWait: { claimsUntilClaimed: execClaims + 1, ms: Number(execWaitMs.toFixed(1)) },
        drain: {
          workers: 4,
          jobs: done,
          seconds: Number(secs.toFixed(2)),
          jobsPerSecond: Number((done / secs).toFixed(1)),
        },
        size_on_disk: rel[0],
      };
      cells.push(cell);
      process.stdout.write(
        `${VARIANT} size=${size} history=${history}: candidates ${cell.candidateQuery.executionMs} ms [${cell.candidateQuery.plan}] claim p50/p95 ${cell.claimLatencyMs.p50}/${cell.claimLatencyMs.p95} ms, exec wait ${cell.paperExecWait.claimsUntilClaimed} claim(s), drain ${cell.drain.jobsPerSecond}/s\n`,
      );
    }
  await db.end();
  await admin.end();
  mkdirSync(new URL('../../../../docs/perf/results/', import.meta.url), { recursive: true });
  writeFileSync(
    OUT,
    JSON.stringify(
      {
        harness: 'apps/api/scripts/load/scheduler-bench.ts',
        variant: VARIANT,
        measuredAt: new Date().toISOString(),
        environment: {
          cpus: cpus().length,
          memGb: Math.round(totalmem() / 2 ** 30),
          node: process.version,
          note: 'one container, local PostgreSQL; synthetic job rows; numbers describe this machine only',
        },
        queues: QUEUES,
        cells,
      },
      null,
      2,
    ),
  );
}

await main();
