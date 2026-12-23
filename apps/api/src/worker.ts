// Dedicated background worker (Workstream C). Runs the signal pipeline without any HTTP request:
//
//   DATABASE_URL=<runtime url> ... pnpm --filter @synodos/api worker        (local: tsx src/worker.ts)
//
// Responsibilities: schedule periodic pipeline jobs (deduplicated per bucket), claim and run jobs with
// bounded concurrency, renew leases by heartbeat, fence writes with the lease, and shut down gracefully on
// SIGTERM/SIGINT (stop claiming → finish or release in-flight jobs). The API process keeps serving users;
// set INTEL_PIPELINE_MODE=worker there so it only schedules. Several workers may run at once safely.
//
// Never: live trading, venue writes, credentials. All data is SYNTHETIC; all execution is PAPER.
import { createServer } from 'node:http';
import type { FastifyBaseLogger } from 'fastify';
import { createSyntheticMarketData } from '@synodos/venues';
import { loadConfig } from './config';
import { resolveMigrationsDir } from './db/migrate';
import { createPool } from './db/pool';
import { pipelineConfig, pipelineHandlers } from './intel/pipeline';
import { createIntelUniverse } from './intel/universe';
import { createPublicOfficialFundamentalAdapters } from './intel/publicOfficialAdapters';
import { runWorkerOnce, type JobKind } from './intel/jobs';
import { JobWorker } from './intel/worker';
import { startupProblems } from './runtime';
import { DEFAULT_PAPER_ASSUMPTIONS, PaperExecutionEngine } from './trading/execution';
import { PaperTradingService } from './trading/paperService';
import { syncReferenceData } from './trading/referenceData';
import { TradeReportRepository } from './trading/repository';

const config = loadConfig();
// Structured JSON logs to stdout (no hosted logging; secrets are never logged: only names/codes/counts).
const LEVELS = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: 99,
} as const;
const minLevel = LEVELS[config.LOG_LEVEL as keyof typeof LEVELS] ?? 30;
const emit = (level: keyof typeof LEVELS) => (obj: unknown, msg?: string) => {
  if (LEVELS[level] < minLevel) return;
  const o = typeof obj === 'string' ? { msg: obj } : { ...(obj as object), msg };
  process.stdout.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), service: 'synodos-worker', ...o })}\n`,
  );
};
const log = {
  info: emit('info'),
  warn: emit('warn'),
  error: emit('error'),
  fatal: emit('fatal'),
} as unknown as FastifyBaseLogger;
const deployed = config.APP_ENV === 'staging' || config.APP_ENV === 'production';
const db = createPool(config);

const problems = await startupProblems(db, resolveMigrationsDir(), config.DATABASE_POOL_MODE);
for (const p of problems) {
  if (deployed) {
    log.fatal({ problem: p }, 'worker refuses to start');
    process.exit(1);
  }
  log.warn({ problem: p }, 'startup warning (local/test only)');
}
await syncReferenceData(db);

const now = () => new Date();
const universe = createIntelUniverse(config.INTEL_UNIVERSE);
const provider = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
const trading = new PaperTradingService({
  db,
  provider,
  providerTimeoutMs: config.PROVIDER_TIMEOUT_MS,
  now,
  execution: new PaperExecutionEngine(DEFAULT_PAPER_ASSUMPTIONS),
  reports: new TradeReportRepository(),
  assumptions: DEFAULT_PAPER_ASSUMPTIONS,
  // This process IS the worker: an exit it authorizes (monitor) is executed here through the job path.
  executionMode: 'expedite',
  executionDeadlineMs: config.ORDER_AUTHORIZED_TTL_MS,
  jobLeaseMs: config.WORKER_LEASE_MS,
});
const cfg = pipelineConfig(config);
const handlers = pipelineHandlers({
  db,
  provider,
  providerTimeoutMs: config.PROVIDER_TIMEOUT_MS,
  now,
  trading,
  intervalMs: config.INTEL_PIPELINE_INTERVAL_MS,
  log,
  universe,
  mode: 'worker',
  fundamentalEventAdapters: createPublicOfficialFundamentalAdapters(),
  cfg,
});
// One-shot drain (operations and E2E): `worker --once [KIND,KIND]` claims and runs due jobs through the
// normal claim path (leases, fences, queue limits) until none are due, prints counts, and exits.
const onceAt = process.argv.indexOf('--once');
if (onceAt >= 0) {
  const kinds = process.argv[onceAt + 1]?.split(',').filter(Boolean) as JobKind[] | undefined;
  const total = { claimed: 0, succeeded: 0, failed: 0, deferred: 0, stale: 0 };
  for (let i = 0; i < 200; i += 1) {
    const r = await runWorkerOnce(db, handlers, new Date(), {
      limit: cfg.batchSize,
      concurrency: cfg.concurrency,
      perQueueRunning: cfg.perQueueRunning,
      leaseMs: cfg.leaseMs,
      kinds: kinds?.length ? kinds : undefined,
      clock: () => new Date(),
    });
    total.claimed += r.claimed;
    total.succeeded += r.succeeded;
    total.failed += r.failed;
    total.deferred += r.deferred ?? 0;
    total.stale += r.stale ?? 0;
    if (r.claimed === 0) break;
  }
  process.stdout.write(`${JSON.stringify({ once: true, ...total })}\n`);
  await db.end();
  process.exit(0);
}

const worker = new JobWorker(
  db,
  handlers,
  {
    concurrency: config.WORKER_CONCURRENCY,
    batchSize: config.WORKER_BATCH_SIZE,
    leaseMs: config.WORKER_LEASE_MS,
    pollMs: config.WORKER_POLL_MS,
    shutdownGraceMs: config.WORKER_SHUTDOWN_GRACE_MS,
    perQueueRunning: config.WORKER_QUEUE_RUNNING_CAP,
    schedule: { evalIntervalMs: config.INTEL_EVAL_INTERVAL_MS },
  },
  log,
);
worker.start();
log.info({ worker: worker.status(), universe: universe.profile }, 'worker started');

// Optional loopback-only liveness/readiness (never public; no internal details beyond counts).
const health =
  config.WORKER_HEALTH_PORT > 0
    ? createServer((req, res) => {
        const ok =
          req.url === '/live' ? worker.live() : req.url === '/ready' ? worker.ready() : null;
        if (ok === null) {
          res.writeHead(404).end();
          return;
        }
        res
          .writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ok, state: worker.status().state }));
      }).listen(config.WORKER_HEALTH_PORT, '127.0.0.1')
    : null;

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'worker draining');
  const force = setTimeout(() => process.exit(1), config.WORKER_SHUTDOWN_GRACE_MS + 10_000);
  force.unref();
  try {
    const r = await worker.stop();
    log.info(r, 'worker drained');
    health?.close();
    await db.end();
  } finally {
    clearTimeout(force);
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
