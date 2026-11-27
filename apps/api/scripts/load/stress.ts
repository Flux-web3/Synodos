// Build 4 Workstream E — multi-process stress profile. LOCAL ONLY, $0: a disposable *_load_test database,
// SYNTHETIC data, the real worker binary (src/worker.ts) as separate OS processes, and in-process API reads.
// No external service, no real market data, no orders.
//
//   pnpm --filter @synodos/api exec tsx scripts/load/stress.ts --propositions 2500 --seconds 120 --run 1 \
//        [--workers 3] [--faults kill,terminate,restart] [--seed 42]
//
// Timeline: fresh DB → N worker processes start (they schedule and run the real pipeline on the wall clock)
// → catalogue built → synthetic users with watchlists/alerts → measured window with concurrent API reads,
// a duplicate scheduler, and injected faults:
//   kill      SIGKILL one worker at 30 % and restart it at 45 % (crash → lease-expiry recovery)
//   terminate pg_terminate_backend() every runtime connection at 55 % (DB interruption)
//   restart   `service postgresql restart` at 75 % (real server restart; needs the local service)
// → SIGTERM all workers (graceful drain) → integrity and fairness checks → docs/perf/results/stress-*.json.
// Numbers describe THIS container only.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { migrate, resolveMigrationsDir } from '../../src/db/migrate';
import { createPool } from '../../src/db/pool';
import { enqueueJob, schedulePipeline } from '../../src/intel/jobs';
import { createIntelUniverse } from '../../src/intel/universe';
import { syncReferenceData } from '../../src/trading/referenceData';
import { ensureAppRole } from '../ensure-app-role';

const arg = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1]! : d;
};
const N = Number(arg('propositions', '2500'));
const SECONDS = Number(arg('seconds', '120'));
const RUN = arg('run', '1');
const WORKERS = Number(arg('workers', '3'));
const FAULTS = new Set(arg('faults', 'kill,terminate').split(',').filter(Boolean));
let seed = Number(arg('seed', '42'));
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const QUEUE_LIMIT = 4; // '*' limit: 3 workers × 4 slots = 12 > 4 per queue, so fairness binds
const READ_CONCURRENCY = 16;
const USERS = 20;
const ADMIN_URL =
  process.env.LOAD_ADMIN_URL ??
  'postgres://synodos:synodos_local_dev@localhost:5432/synodos_load_test';
const RUNTIME_URL =
  process.env.LOAD_DATABASE_URL ??
  'postgres://synodos_app:synodos_app_local@localhost:5432/synodos_load_test';
for (const u of [ADMIN_URL, RUNTIME_URL])
  if (!new URL(u).pathname.endsWith('_load_test'))
    throw new Error('load DB must end in _load_test');

/** Harness pools get the same lifetime error listener as createPool (they survive the injected faults). */
function resilient(p: pg.Pool): pg.Pool {
  p.on('error', () => undefined);
  p.on('connect', (c) => c.on('error', () => undefined));
  return p;
}

const t0 = performance.now();
const sec = () => Math.round((performance.now() - t0) / 100) / 10;
const log = (m: string) => process.stdout.write(`[${sec()}s] ${m}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};

// ------------------------------------------------------------------ database
async function freshDatabase() {
  const name = new URL(ADMIN_URL).pathname.slice(1);
  const maint = new URL(ADMIN_URL);
  maint.pathname = '/postgres';
  const c = new pg.Client({ connectionString: maint.toString() });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(name)} WITH (FORCE)`);
  await c.query(`CREATE DATABASE ${pg.escapeIdentifier(name)}`);
  await c.query(`GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(name)} TO synodos_app`);
  await c.end();
  await ensureAppRole(ADMIN_URL);
  const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
  await migrate(admin, resolveMigrationsDir());
  await admin.query(`UPDATE queue_limits SET max_running = $1 WHERE queue = '*'`, [QUEUE_LIMIT]);
  // Same commit-time overrun detector as test/fairness.test.ts (owner-installed, measurement only).
  await admin.query(`
    CREATE TABLE fairness_violations (id serial PRIMARY KEY, queue text, running int, lim int, at timestamptz DEFAULT clock_timestamp());
    CREATE FUNCTION fairness_check() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE n int; l int;
    BEGIN
      PERFORM pg_advisory_xact_lock(4242);
      IF NEW.status = 'RUNNING' THEN
        SELECT count(*) INTO n FROM jobs WHERE queue = NEW.queue AND status = 'RUNNING' AND locked_until >= NEW.started_at;
        SELECT COALESCE((SELECT max_running FROM queue_limits WHERE queue = NEW.queue),
                        (SELECT max_running FROM queue_limits WHERE queue = '*')) INTO l;
        IF n > l THEN INSERT INTO fairness_violations (queue, running, lim) VALUES (NEW.queue, n, l); END IF;
      END IF;
      RETURN NULL;
    END $f$;
    CREATE CONSTRAINT TRIGGER fairness_check AFTER UPDATE ON jobs DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION fairness_check();
    GRANT SELECT, INSERT ON fairness_violations TO synodos_app;
    GRANT USAGE ON SEQUENCE fairness_violations_id_seq TO synodos_app;`);
  await admin.end();
  const rt = new pg.Pool({ connectionString: RUNTIME_URL, max: 2 });
  await syncReferenceData(rt);
  await rt.end();
}

const ENV: Record<string, string> = {
  APP_ENV: 'test',
  LOG_LEVEL: 'warn',
  DATABASE_URL: RUNTIME_URL,
  DATABASE_MIGRATION_URL: ADMIN_URL,
  WEB_ORIGIN: 'http://localhost:3000',
  PUBLIC_WEB_URL: 'http://localhost:3000',
  MAIL_TRANSPORT: 'memory',
  AUTH_RATE_LIMIT_PER_MINUTE: '10000',
  INTEL_UNIVERSE: String(N),
  INTEL_PIPELINE_MODE: 'off',
  INTEL_EVAL_INTERVAL_MS: '60000',
  INTEL_MAX_QUEUED_EVALUATIONS: '20000',
  WORKER_CONCURRENCY: '4',
  WORKER_BATCH_SIZE: '20',
  WORKER_LEASE_MS: '15000',
  WORKER_POLL_MS: '250',
  WORKER_SHUTDOWN_GRACE_MS: '10000',
  WORKER_QUEUE_RUNNING_CAP: '8',
  DATABASE_POOL_MAX: '8',
};

// ------------------------------------------------------------------ workers
const workers: (ChildProcess | null)[] = [];
const workerLog: string[] = [];
function startWorker(i: number) {
  const p = spawn(process.execPath, ['--import', 'tsx', 'src/worker.ts'], {
    cwd: new URL('../../', import.meta.url).pathname,
    env: { ...process.env, ...ENV },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (b: Buffer) => {
    for (const line of b.toString().split('\n').filter(Boolean))
      if (workerLog.length < 400) workerLog.push(`w${i}: ${line.slice(0, 300)}`);
  };
  p.stdout!.on('data', keep);
  p.stderr!.on('data', keep);
  workers[i] = p;
  return p;
}
const live = () => workers.filter((w): w is ChildProcess => !!w && w.exitCode === null);

// ------------------------------------------------------------------ sampling
type Sample = {
  t: number;
  succeeded: number;
  queued: number;
  running: number;
  dead: number;
  maxQueueRunning: number;
  conns: Record<string, number>;
  workerRssMb: number;
  workerCpu: number;
  pgRssMb: number;
  pgCpu: number;
  harnessRssMb: number;
};
const samples: Sample[] = [];
const slowQueries: { t: number; ms: number; query: string }[] = [];
const sampleErrors: string[] = [];
function psSum(args: string[]): { rss: number; cpu: number } {
  try {
    const out = execFileSync('ps', args, { encoding: 'utf8' });
    let rss = 0;
    let cpu = 0;
    for (const l of out.trim().split('\n')) {
      const [r, c] = l.trim().split(/\s+/);
      rss += Number(r) || 0;
      cpu += Number(c) || 0;
    }
    return { rss: rss / 1024, cpu };
  } catch {
    return { rss: 0, cpu: 0 };
  }
}
let sampling = true;
async function sampleLoop() {
  while (sampling) {
    try {
      const [{ rows: j }, { rows: q }, { rows: c }, { rows: s }] = await Promise.all([
        sampler.query(`SELECT count(*) FILTER (WHERE status='SUCCEEDED')::int AS succeeded,
            count(*) FILTER (WHERE status='QUEUED')::int AS queued,
            count(*) FILTER (WHERE status='RUNNING')::int AS running,
            count(*) FILTER (WHERE status='DEAD')::int AS dead FROM jobs`),
        sampler.query(`SELECT COALESCE(max(n),0)::int AS m FROM (SELECT count(*) n FROM jobs
            WHERE status='RUNNING' AND locked_until >= now() GROUP BY queue) x`),
        sampler.query(`SELECT usename, count(*)::int n FROM pg_stat_activity
            WHERE datname = current_database() GROUP BY usename`),
        sampler.query(`SELECT extract(epoch FROM now()-query_start)*1000 AS ms, left(query, 160) AS query
            FROM pg_stat_activity WHERE datname = current_database() AND state='active'
              AND pid <> pg_backend_pid() AND now()-query_start > interval '250 ms'`),
      ]);
      const pids = live()
        .map((w) => w.pid)
        .filter(Boolean)
        .join(',');
      const w = pids ? psSum(['-o', 'rss=,pcpu=', '-p', pids]) : { rss: 0, cpu: 0 };
      const pgp = psSum(['-o', 'rss=,pcpu=', '-C', 'postgres']);
      samples.push({
        t: sec(),
        ...j[0],
        maxQueueRunning: q[0].m,
        conns: Object.fromEntries(c.map((r) => [r.usename, r.n])),
        workerRssMb: Math.round(w.rss),
        workerCpu: Math.round(w.cpu),
        pgRssMb: Math.round(pgp.rss),
        pgCpu: Math.round(pgp.cpu),
        harnessRssMb: Math.round(process.memoryUsage().rss / 1048576),
      });
      for (const r of s)
        if (slowQueries.length < 200)
          slowQueries.push({ t: sec(), ms: Math.round(r.ms), query: r.query });
    } catch (e) {
      if (sampleErrors.length < 50) sampleErrors.push(`${sec()}s ${(e as Error).message}`);
    }
    await sleep(1000);
  }
}

// ------------------------------------------------------------------ main
const results: Record<string, unknown> = {
  profile: {
    propositions: N,
    seconds: SECONDS,
    run: RUN,
    workers: WORKERS,
    seed,
    faults: [...FAULTS],
  },
  environment: {
    node: process.version,
    cpus: cpus().length,
    cpuModel: cpus()[0]?.model,
    memGb: Math.round(totalmem() / 2 ** 30),
    postgres: '',
    workerEnv: ENV,
    queueLimit: QUEUE_LIMIT,
    readConcurrency: READ_CONCURRENCY,
  },
  dataClass: 'SYNTHETIC',
};
log(
  `stress N=${N} run=${RUN} workers=${WORKERS} faults=${[...FAULTS].join(',')} seconds=${SECONDS}`,
);
await freshDatabase();
const sampler = resilient(new pg.Pool({ connectionString: ADMIN_URL, max: 3 }));
(results.environment as Record<string, unknown>).postgres = (
  await sampler.query('SHOW server_version')
).rows[0].server_version;

for (let i = 0; i < WORKERS; i += 1) startWorker(i);
void sampleLoop();
const startedAt = sec();
// Catalogue: wait for the propositions to exist (bounded).
let catalogSec: number | null = null;
for (
  let i = 0;
  i < (process.env.STRESS_CATALOG_POLLS ? Number(process.env.STRESS_CATALOG_POLLS) : 600);
  i += 1
) {
  const n = (await sampler.query(`SELECT count(*)::int n FROM propositions`)).rows[0].n;
  if (n >= N * 0.95) {
    catalogSec = Math.round((sec() - startedAt) * 10) / 10;
    break;
  }
  await sleep(500);
}
if (catalogSec === null) {
  process.stdout.write(`${workerLog.slice(0, 40).join('\n')}\n`);
  for (const w of live()) w.kill('SIGKILL');
  throw new Error('catalogue did not complete in 300 s');
}
log(`catalogue ready in ${catalogSec}s`);

// Synthetic users with watchlists and alert preferences (alerts fan out on state changes).
const config = loadConfig({ ...ENV, LOG_LEVEL: 'silent' });
const apiDb = createPool(config);
apiDb.on('error', () => undefined);
const app = await buildApp({ config, db: apiDb, universe: createIntelUniverse(String(N)) });
await app.ready();
const ids = (
  await sampler.query<{ id: string }>(`SELECT proposition_id id FROM propositions ORDER BY 1`)
).rows.map((r) => r.id);
const cookies: string[] = [];
for (let u = 0; u < USERS; u += 1) {
  const r = await app.inject({
    method: 'POST',
    url: '/auth/register',
    headers: { 'content-type': 'application/json', 'x-synodos-csrf': '1' },
    payload: { email: `stress-${RUN}-${u}@example.com`, password: 'correct horse battery staple' },
  });
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  cookies.push(cookie);
  const h = { cookie, 'content-type': 'application/json', 'x-synodos-csrf': '1' };
  await app.inject({
    method: 'PUT',
    url: '/alerts/preferences',
    headers: h,
    payload: {
      enabled: true,
      entryTriggered: true,
      exitTriggered: true,
      invalidated: true,
      expired: true,
      browserPermission: 'default',
    },
  });
  for (let k = 0; k < 50; k += 1) {
    const id = ids[Math.floor(rand() * ids.length)]!;
    await app.inject({
      method: 'PUT',
      url: `/watchlist/${encodeURIComponent(id)}`,
      headers: h,
      payload: { active: true },
    });
  }
}
log(`${USERS} users with 50-item watchlists`);

// Measured window.
const windowStart = sec();
const ENDPOINTS: { name: string; path: (i: number) => string; walk?: boolean }[] = [
  { name: 'propositions:page', path: () => '/propositions?status=ALL&limit=25', walk: true },
  { name: 'signals:live', path: () => '/signals?limit=25', walk: true },
  { name: 'signals:history', path: () => '/signals?live=false&limit=25', walk: true },
  {
    name: 'propositions:search',
    path: () => '/propositions?status=ALL&q=fictional&limit=25',
    walk: true,
  },
  {
    name: 'propositions:detail',
    path: () => `/propositions/${encodeURIComponent(ids[Math.floor(rand() * ids.length)]!)}`,
  },
  { name: 'alerts', path: () => '/alerts?limit=25', walk: true },
  { name: 'watchlist', path: () => '/watchlist' },
];
const lat: Record<string, number[]> = {};
const perSecond: Record<number, { n: number; err: number; worst: number }> = {};
const status: Record<string, number> = {};
const cursorErrors: string[] = [];
const cursors: Record<string, string | null> = {};
let reading = true;
let reqs = 0;
async function reader(k: number) {
  while (reading) {
    const e = ENDPOINTS[(reqs += 1) % ENDPOINTS.length]!;
    const cookie = cookies[k % cookies.length]!;
    const key = `${e.name}:${k}`;
    let url = e.path(reqs);
    if (e.walk && cursors[key]) url += `&cursor=${encodeURIComponent(cursors[key]!)}`;
    const s = performance.now();
    let code = 0;
    try {
      const res = await app.inject({ method: 'GET', url, headers: { cookie } });
      code = res.statusCode;
      if (e.walk && code === 200) cursors[key] = res.json().nextCursor ?? null;
      if (e.walk && code === 400 && cursorErrors.length < 20)
        cursorErrors.push(`${url} ${res.body.slice(0, 120)}`);
    } catch (err) {
      code = 599;
      if (cursorErrors.length < 20) cursorErrors.push(String(err).slice(0, 120));
    }
    const d = performance.now() - s;
    (lat[e.name] ??= []).push(d);
    status[code] = (status[code] ?? 0) + 1;
    const b = (perSecond[Math.floor(sec())] ??= { n: 0, err: 0, worst: 0 });
    b.n += 1;
    if (code >= 500) b.err += 1;
    b.worst = Math.max(b.worst, Math.round(d));
  }
}
const readers = Array.from({ length: READ_CONCURRENCY }, (_, k) => reader(k));

// Duplicate scheduler + duplicate job re-enqueue attempts.
let dupAttempts = 0;
let dupAccepted = 0;
let duplicating = true;
const dupDb = resilient(new pg.Pool({ connectionString: RUNTIME_URL, max: 2 }));
const dupLoop = (async () => {
  while (duplicating) {
    try {
      await schedulePipeline(dupDb, new Date(), { evalIntervalMs: 60_000 });
      const r = await dupDb.query(
        `INSERT INTO jobs (kind, dedupe_key, payload, queue, priority, run_after)
         SELECT kind, dedupe_key, payload, queue, priority, now() FROM jobs
          WHERE dedupe_key IS NOT NULL ORDER BY random() LIMIT 20
         ON CONFLICT (dedupe_key) DO NOTHING`,
      );
      dupAttempts += 20;
      dupAccepted += r.rowCount ?? 0;
    } catch {
      /* interruption windows */
    }
    await sleep(1000);
  }
})();

// Faults.
const faults: Record<string, unknown>[] = [];
const at = (f: number) => windowStart + SECONDS * f;
async function until(t: number) {
  while (sec() < t) await sleep(200);
}
/**
 * Recovery probe: after a fault, enqueue a fresh job (retrying while the database is unreachable) and time
 * until a worker has completed it; also count workers whose heartbeat is newer than the fault.
 */
async function recoveryProbe(label: string, from: number, faultWall: Date) {
  const key = `stress-probe:${label}:${Date.now()}`;
  let dbBackSec: number | null = null;
  for (let i = 0; i < 600 && dbBackSec === null; i += 1) {
    try {
      await enqueueJob(dupDb, 'LIFECYCLE_CHECK', {}, { dedupeKey: key, priority: 0 });
      dbBackSec = Math.round((sec() - from) * 10) / 10;
    } catch {
      await sleep(250);
    }
  }
  let probeDoneSec: number | null = null;
  for (let i = 0; i < 600 && probeDoneSec === null; i += 1) {
    const r = await sampler
      .query(`SELECT status FROM jobs WHERE dedupe_key = $1`, [key])
      .catch(() => ({ rows: [] as { status: string }[] }));
    if (r.rows[0]?.status === 'SUCCEEDED') probeDoneSec = Math.round((sec() - from) * 10) / 10;
    else await sleep(250);
  }
  // Seconds until every live worker has heartbeated (RUNNING) since the fault, bounded at 60 s.
  let allHeartbeatSec: number | null = null;
  let hbN = 0;
  for (let i = 0; i < 240 && allHeartbeatSec === null; i += 1) {
    hbN = (
      await sampler
        .query(
          `SELECT count(*)::int n FROM worker_heartbeats WHERE last_seen_at > $1 AND state = 'RUNNING'`,
          [faultWall],
        )
        .catch(() => ({ rows: [{ n: 0 }] }))
    ).rows[0].n;
    if (hbN >= live().length) allHeartbeatSec = Math.round((sec() - from) * 10) / 10;
    else await sleep(250);
  }
  log(
    `${label}: db back ${dbBackSec}s, probe job done ${probeDoneSec}s, all ${hbN} workers heartbeating at ${allHeartbeatSec}s`,
  );
  return {
    dbBackSec,
    probeJobDoneSec: probeDoneSec,
    workersHeartbeating: hbN,
    allWorkersHeartbeatingSec: allHeartbeatSec,
  };
}
if (FAULTS.has('kill') && WORKERS > 1) {
  await until(at(0.3));
  const victim = workers[0]!;
  // Kill while the victim actually holds work (bounded wait), so crash recovery is exercised.
  for (let i = 0; i < 100; i += 1) {
    const n = (
      await sampler.query(
        `SELECT count(*)::int n FROM jobs WHERE status='RUNNING' AND locked_by LIKE $1`,
        [`worker-${victim.pid}-%`],
      )
    ).rows[0].n;
    if (n > 0) break;
    await sleep(100);
  }
  const held = (
    await sampler.query(`SELECT id FROM jobs WHERE status='RUNNING' AND locked_by LIKE $1`, [
      `worker-${victim.pid}-%`,
    ])
  ).rows.map((r) => r.id);
  const killedAt = sec();
  victim.kill('SIGKILL');
  log(`SIGKILL worker 0 (pid ${victim.pid}) holding ${held.length} running job(s)`);
  let reclaimedSec: number | null = held.length ? null : 0;
  for (let i = 0; i < 120 && reclaimedSec === null; i += 1) {
    await sleep(500);
    const still = (
      await sampler.query(
        `SELECT count(*)::int n FROM jobs WHERE id = ANY($1::bigint[]) AND status='RUNNING' AND locked_by LIKE $2`,
        [held, `worker-${victim.pid}-%`],
      )
    ).rows[0].n;
    if (still === 0) reclaimedSec = Math.round((sec() - killedAt) * 10) / 10;
  }
  faults.push({
    fault: 'SIGKILL worker',
    at: killedAt,
    heldJobs: held.length,
    heldJobsFreedSec: reclaimedSec,
    leaseMs: 15000,
  });
  await until(at(0.45));
  startWorker(0);
  log('worker 0 restarted');
}
if (FAULTS.has('terminate')) {
  await until(at(0.55));
  const from = sec();
  const wallFrom = new Date();
  // The app's owner role may not signal other backends; the LOCAL postgres superuser (peer auth) does it.
  const dbName = new URL(ADMIN_URL).pathname.slice(1);
  const out = execFileSync(
    'su',
    [
      'postgres',
      '-c',
      `psql -Atc "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE usename = 'synodos_app' AND datname = '${dbName}'"`,
    ],
    { encoding: 'utf8' },
  );
  const r = { rows: [{ n: Number(out.trim()) }] };
  log(`terminated ${r.rows[0].n} runtime connection(s)`);
  faults.push({
    fault: 'terminate all runtime connections',
    at: from,
    terminated: r.rows[0].n,
    ...(await recoveryProbe('terminate', from, wallFrom)),
  });
}
if (FAULTS.has('restart')) {
  await until(at(0.75));
  const from = sec();
  const wallFrom = new Date();
  execFileSync('service', ['postgresql', 'restart'], { stdio: 'ignore' });
  log('postgresql restarted');
  faults.push({
    fault: 'postgresql restart',
    at: from,
    restartSec: Math.round((sec() - from) * 10) / 10,
    ...(await recoveryProbe('restart', from, wallFrom)),
  });
}
await until(windowStart + SECONDS);
reading = false;
duplicating = false;
await Promise.all(readers);
await dupLoop;
const windowEnd = sec();

// Graceful stop: SIGTERM, measure drain.
const stopAt = sec();
const stopping = live();
const exitCodes = await Promise.all(
  stopping.map(
    (w) =>
      new Promise<number | null>((r) => {
        w.once('exit', (code) => r(code));
        w.kill('SIGTERM');
      }),
  ),
);
const drainSec = Math.round((sec() - stopAt) * 10) / 10;
log(`workers drained in ${drainSec}s`);
sampling = false;
await app.close();
await apiDb.end().catch(() => undefined);
await dupDb.end().catch(() => undefined);

// ------------------------------------------------------------------ integrity and analysis
const one = async (q: string, p: unknown[] = []) => (await sampler.query(q, p)).rows[0];
const all = async (q: string, p: unknown[] = []) => (await sampler.query(q, p)).rows;
const integrity = {
  fairnessViolations: (await one(`SELECT count(*)::int n FROM fairness_violations`)).n,
  maxSampledRunningPerQueue: Math.max(0, ...samples.map((s) => s.maxQueueRunning)),
  duplicateDedupeKeys: (
    await one(
      `SELECT count(*)::int n FROM (SELECT dedupe_key FROM jobs WHERE dedupe_key IS NOT NULL GROUP BY 1 HAVING count(*)>1) x`,
    )
  ).n,
  duplicateEnqueueAttempts: dupAttempts,
  duplicateEnqueueAccepted: dupAccepted,
  identicalConsecutiveSignalVersions: (
    await one(
      `SELECT count(*)::int n FROM signal_versions a JOIN signal_versions b ON b.signal_id=a.signal_id AND b.version=a.version+1 AND b.content_hash=a.content_hash`,
    )
  ).n,
  duplicateAlerts: (
    await one(
      `SELECT count(*)::int n FROM (SELECT user_id, dedupe_key FROM alerts GROUP BY 1,2 HAVING count(*)>1) x`,
    )
  ).n,
  runningAfterDrain: (await one(`SELECT count(*)::int n FROM jobs WHERE status='RUNNING'`)).n,
  heldByNobodyButRunning: (
    await one(`SELECT count(*)::int n FROM jobs WHERE status='RUNNING' AND locked_until < now()`)
  ).n,
};
const jobsSummary = await one(`SELECT count(*)::int total,
  count(*) FILTER (WHERE status='SUCCEEDED')::int succeeded, count(*) FILTER (WHERE status='QUEUED')::int queued,
  count(*) FILTER (WHERE status='DEAD')::int dead, count(*) FILTER (WHERE attempts>1)::int retried,
  COALESCE(sum(requeue_count),0)::int requeues, COALESCE(sum(defer_count),0)::int defers FROM jobs`);
const wait = await one(`SELECT
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) p95,
  percentile_cont(0.99) WITHIN GROUP (ORDER BY ms) p99, max(ms) max
  FROM (SELECT extract(epoch FROM started_at - run_after)*1000 ms FROM jobs WHERE status='SUCCEEDED' AND started_at IS NOT NULL) x`);
const waitByKind = await all(`SELECT kind, count(*)::int n,
  round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)::numeric) p50, round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)::numeric) p95,
  round(percentile_cont(0.95) WITHIN GROUP (ORDER BY last_duration_ms)::numeric) run_p95, max(last_duration_ms) run_max
  FROM (SELECT kind, last_duration_ms, extract(epoch FROM started_at - run_after)*1000 ms FROM jobs WHERE status='SUCCEEDED' AND started_at IS NOT NULL) x
  GROUP BY kind ORDER BY n DESC`);
const deadLetters = await all(
  `SELECT kind, error_class, last_error_category, count(*)::int n FROM jobs WHERE status='DEAD' GROUP BY 1,2,3`,
);
const queueFairness = await all(`SELECT queue, count(*)::int done,
  round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM started_at - run_after))::numeric, 1) wait_p95_s
  FROM jobs WHERE status='SUCCEEDED' AND started_at IS NOT NULL GROUP BY queue ORDER BY done DESC LIMIT 12`);
const counts = await one(`SELECT (SELECT count(*) FROM propositions)::int propositions,
  (SELECT count(*) FROM venue_listings)::int listings, (SELECT count(*) FROM market_observations)::int observations,
  (SELECT count(*) FROM signals)::int signals, (SELECT count(*) FROM signal_versions)::int signal_versions,
  (SELECT count(*) FROM alerts)::int alerts, pg_database_size(current_database())::bigint db_bytes`);
// Plans for the hot queries at this size, with the final backlog in place.
const plan = async (sqlText: string) => {
  const r = (await sampler.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sqlText}`)).rows[0][
    'QUERY PLAN'
  ][0];
  const nodes: string[] = [];
  const walk = (n: { 'Node Type': string; 'Index Name'?: string; Plans?: unknown[] }) => {
    nodes.push(n['Index Name'] ? `${n['Node Type']}(${n['Index Name']})` : n['Node Type']);
    for (const p of (n.Plans ?? []) as (typeof n)[]) walk(p);
  };
  walk(r.Plan);
  return { ms: Math.round(r['Execution Time'] * 100) / 100, nodes: nodes.slice(0, 6) };
};
const plans = {
  claimCandidates: await plan(
    `SELECT queue, LEAST(count(*), 50)::int FROM jobs WHERE status='QUEUED' AND run_after <= now() GROUP BY queue ORDER BY min(priority), min(run_after), queue LIMIT 50`,
  ),
  runningPerQueue: await plan(
    `SELECT count(*) FROM jobs WHERE queue = 'default' AND status='RUNNING' AND locked_until >= now()`,
  ),
  signalFeed: await plan(
    `SELECT signal_id FROM signals ORDER BY (CASE state WHEN 'ENTRY_TRIGGERED' THEN 0 WHEN 'EXIT_TRIGGERED' THEN 1 WHEN 'WATCH' THEN 2 ELSE 3 END), state_changed_at DESC, signal_id LIMIT 26`,
  ),
};
await sampler.end();

const allLat = Object.values(lat).flat();
const inWindow = samples.filter((s) => s.t >= windowStart && s.t <= windowEnd);
const thr =
  inWindow.length > 1
    ? (inWindow.at(-1)!.succeeded - inWindow[0]!.succeeded) / (inWindow.at(-1)!.t - inWindow[0]!.t)
    : 0;
Object.assign(results, {
  timeline: {
    catalogSec,
    windowStart,
    windowEnd,
    drainSec,
    workersStopped: stopping.length,
    exitCodes,
  },
  throughput: {
    jobsPerSecondInWindow: Math.round(thr * 10) / 10,
    maxBacklog: Math.max(0, ...samples.map((s) => s.queued)),
    finalBacklog: jobsSummary.queued,
  },
  jobs: jobsSummary,
  queueWaitMs: Object.fromEntries(
    Object.entries(wait).map(([k, v]) => [k, v === null ? null : Math.round(Number(v))]),
  ),
  byKind: waitByKind,
  queueFairness,
  deadLetters,
  integrity,
  api: {
    requests: allLat.length,
    requestsPerSecond: Math.round(allLat.length / Math.max(1, windowEnd - windowStart)),
    status,
    overall: {
      p50: pct(allLat, 50),
      p95: pct(allLat, 95),
      p99: pct(allLat, 99),
      max: pct(allLat, 100),
    },
    byEndpoint: Object.fromEntries(
      Object.entries(lat).map(([k, xs]) => [
        k,
        { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99) },
      ]),
    ),
    errorsBySecond: Object.fromEntries(Object.entries(perSecond).filter(([, v]) => v.err > 0)),
    cursorOrTransportErrors: cursorErrors,
  },
  resources: {
    workerRssMbMax: Math.max(0, ...samples.map((s) => s.workerRssMb)),
    workerCpuPctMax: Math.max(0, ...samples.map((s) => s.workerCpu)),
    postgresRssMbMax: Math.max(0, ...samples.map((s) => s.pgRssMb)),
    postgresCpuPctMax: Math.max(0, ...samples.map((s) => s.pgCpu)),
    harnessRssMbMax: Math.max(0, ...samples.map((s) => s.harnessRssMb)),
    connectionsMax: Math.max(
      0,
      ...samples.map((s) => Object.values(s.conns).reduce((a, b) => a + b, 0)),
    ),
    runtimeConnectionsMax: Math.max(0, ...samples.map((s) => s.conns.synodos_app ?? 0)),
  },
  slowQueries: {
    over250ms: slowQueries.length,
    worst: [...slowQueries].sort((a, b) => b.ms - a.ms).slice(0, 8),
  },
  plans,
  faults,
  counts,
  samplerErrors: sampleErrors.slice(0, 10),
  workerLogTail: workerLog.filter((l) => /"level":"(error|fatal)"/.test(l)).slice(0, 15),
  samples,
});
const dir = new URL('../../../../docs/perf/results/', import.meta.url);
mkdirSync(dir, { recursive: true });
const file = new URL(`stress-${N}-run${RUN}.json`, dir);
writeFileSync(file, `${JSON.stringify(results, null, 1)}\n`);
log(
  JSON.stringify({
    N,
    run: RUN,
    jobsPerSecond: (results.throughput as { jobsPerSecondInWindow: number }).jobsPerSecondInWindow,
    api: (results.api as { overall: unknown }).overall,
    integrity,
    faults,
  }),
);
process.exit(0);
