import { randomUUID } from 'node:crypto';
import { withTransaction, type Db, type Queryable } from '../db/pool';
import { createLimiter } from './limit';

/**
 * Durable jobs on PostgreSQL (no external queue; ADR-005/ADR-015, lease protocol in ADR-016).
 *
 * Lease protocol
 *  - A claim sets status RUNNING, a fresh per-claim `lease_token`, `locked_by` and `locked_until`.
 *  - The worker renews the lease with `heartbeat()` (token must match). A heartbeat that matches nothing
 *    means the lease was lost (expired and reclaimed): the worker aborts the handler.
 *  - Effects that must not be committed by a stale owner run inside `fence(tx)`, which takes a FOR SHARE
 *    lock on the job row requiring the token AND an unexpired lease. A reclaim must update the row, so it
 *    waits for the fenced transaction; after the reclaim the old token no longer matches.
 *  - `finish()`/`release()` match the token, so a stale worker can never acknowledge, retry or release a
 *    job another worker now owns.
 *  - Crash: the lease expires, another worker reclaims (attempts + 1). A job whose final attempt crashed is
 *    dead-lettered (LEASE_EXPIRED); nothing stays RUNNING forever.
 *
 * Every handler is idempotent: its effects are guarded by database constraints, so a duplicate delivery or
 * a retry after a crash cannot duplicate accounting, signal versions or alerts.
 */

export type JobKind =
  | 'INGEST_OBSERVATIONS'
  | 'GENERATE_SIGNALS'
  | 'EVALUATE_SIGNALS'
  | 'DELIVER_ALERTS'
  | 'MONITOR_PAPER_EXITS'
  | 'SETTLE_PROPOSITIONS'
  | 'SYNC_CATALOG'
  | 'INGEST_INSTRUMENT'
  | 'COMPUTE_FEATURES'
  | 'PLAN_EVALUATION'
  | 'EVALUATE_PROPOSITION'
  | 'LIFECYCLE_CHECK'
  | 'SCORE_SIGNALS'
  | 'PURGE_JOBS'
  // Build 6 (0015): durable paper execution, market settlement and the SYNTHETIC resolver.
  | 'EXECUTE_PAPER_ORDER'
  | 'SETTLE_MARKET'
  | 'RESOLVE_MARKETS'
  | 'INGEST_FUNDAMENTAL_EVENTS';

/** Lower runs first. Upstream data work precedes evaluation; housekeeping last. */
export const JOB_PRIORITY: Record<JobKind, number> = {
  SYNC_CATALOG: 5,
  INGEST_OBSERVATIONS: 8,
  // A user is waiting on this result and its decision-time book goes stale (execution deadline).
  EXECUTE_PAPER_ORDER: 9,
  INGEST_INSTRUMENT: 10,
  COMPUTE_FEATURES: 20,
  LIFECYCLE_CHECK: 25,
  GENERATE_SIGNALS: 30,
  PLAN_EVALUATION: 30,
  DELIVER_ALERTS: 35,
  EVALUATE_PROPOSITION: 40,
  EVALUATE_SIGNALS: 40,
  MONITOR_PAPER_EXITS: 45,
  RESOLVE_MARKETS: 48,
  INGEST_FUNDAMENTAL_EVENTS: 12,
  SETTLE_PROPOSITIONS: 50,
  SETTLE_MARKET: 50,
  SCORE_SIGNALS: 60,
  PURGE_JOBS: 90,
};

export interface JobRow {
  id: string;
  kind: JobKind;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  lease_token: string;
  queue: string;
  priority: number;
  correlation_id: string | null;
  defer_count: number;
  /** How often the job was started again after it had ended DEAD (by an operator or by `requeueFailedScans`). */
  requeue_count?: number;
}

export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}
export class LeaseLostError extends Error {
  constructor(jobId: string) {
    super(`lease lost for job ${jobId}`);
    this.name = 'LeaseLostError';
  }
}

export interface JobContext {
  job: JobRow;
  workerId: string;
  now: () => Date;
  /** Aborted when the lease is lost (or the worker is force-stopped). */
  signal: AbortSignal;
  /** Inside a write transaction: prove this worker still owns the job (else LeaseLostError → rollback). */
  fence: (tx: Queryable) => Promise<void>;
  /**
   * Inside the SAME write transaction as the job's effects: mark the job SUCCEEDED, so the effects and the
   * acknowledgement commit atomically (no "committed but not acknowledged" window). The handler must then
   * return `{ completedInTx: true }` after that transaction committed.
   */
  complete: (tx: Queryable) => Promise<void>;
}
export type JobResult =
  void | { defer: { delayMs: number; reason: string } } | { completedInTx: true };
export type JobHandler = (job: JobRow, ctx: JobContext) => Promise<JobResult>;
export type JobHandlers = Partial<Record<JobKind, JobHandler>>;

export const JOB_LEASE_MS = 60_000;
export const MAX_DEFERS = 50;

const iso = (d: Date) => d.toISOString();

/**
 * Enqueue (idempotent by dedupe key). Pass a transaction to make it atomic with a state change (outbox).
 * Pass `runAfter` from the same clock the worker claims with (tests inject a clock).
 */
export async function enqueueJob(
  q: Queryable,
  kind: JobKind,
  payload: Record<string, unknown> = {},
  opts: {
    dedupeKey?: string;
    runAfter?: Date;
    maxAttempts?: number;
    queue?: string;
    priority?: number;
    correlationId?: string;
  } = {},
): Promise<boolean> {
  const { rowCount } = await q.query(
    `INSERT INTO jobs (kind, payload, dedupe_key, run_after, max_attempts, queue, priority, correlation_id)
     VALUES ($1, $2, $3, COALESCE($4, now()), $5, $6, $7, $8) ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      kind,
      JSON.stringify(payload),
      opts.dedupeKey ?? null,
      opts.runAfter ?? null,
      opts.maxAttempts ?? 5,
      opts.queue ?? 'default',
      opts.priority ?? JOB_PRIORITY[kind],
      opts.correlationId ?? null,
    ],
  );
  return (rowCount ?? 0) > 0;
}

/** Batch enqueue in ONE statement (fan-out). Returns how many were new (duplicates are ignored). */
export async function enqueueMany(
  q: Queryable,
  kind: JobKind,
  rows: { payload: Record<string, unknown>; dedupeKey: string; queue: string }[],
  opts: { runAfter: Date; maxAttempts?: number; priority?: number; correlationId?: string },
): Promise<number> {
  if (rows.length === 0) return 0;
  const { rowCount } = await q.query(
    `INSERT INTO jobs (kind, payload, dedupe_key, run_after, max_attempts, queue, priority, correlation_id)
     SELECT $1, p::jsonb, d, $4, $5, qu, $6, $7 FROM unnest($2::text[], $3::text[], $8::text[]) AS t(p, d, qu)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      kind,
      rows.map((r) => JSON.stringify(r.payload)),
      rows.map((r) => r.dedupeKey),
      iso(opts.runAfter),
      opts.maxAttempts ?? 5,
      opts.priority ?? JOB_PRIORITY[kind],
      opts.correlationId ?? null,
      rows.map((r) => r.queue),
    ],
  );
  return rowCount ?? 0;
}

export interface ClaimOptions {
  leaseMs?: number;
  /**
   * Per-process upper bound on RUNNING jobs per queue. The shared limit lives in `queue_limits` (the queue's
   * own row, else '*'); a process may only be stricter, never looser.
   */
  perQueueRunning?: number;
  /** Only these kinds (e.g. a dedicated worker pool). */
  kinds?: JobKind[];
  /** Queues considered per claim (bounded work per call). */
  maxQueues?: number;
  /**
   * Only these job ids (expedited execution of a job this process just enqueued). The claim still goes
   * through the queue's advisory lock and capacity check, so it can never exceed the queue's limit.
   */
  ids?: string[];
}

/** Why a candidate queue did or did not receive work in one claim (observability; ADR-016 amendment). */
export type QueueClaimReason =
  'CLAIMED' | 'QUEUE_AT_CAPACITY' | 'QUEUE_BUSY' | 'BATCH_FULL' | 'NO_DUE_JOBS';
export interface QueueClaimDiagnostic {
  queue: string;
  limit: number | null;
  running: number | null;
  claimed: number;
  reason: QueueClaimReason;
}

const CLAIMABLE = `((status = 'QUEUED' AND run_after <= $1) OR (status = 'RUNNING' AND locked_until < $1))
  AND attempts < max_attempts AND ($2::text[] IS NULL OR kind = ANY ($2))`;
/** CLAIMABLE plus an optional id filter bound at parameter position `n` (NULL = every job). */
const claimable = (n: number) =>
  `${CLAIMABLE} AND ($${n}::bigint[] IS NULL OR id = ANY ($${n}::bigint[]))`;

/**
 * Claim up to `limit` due jobs (QUEUED and due, or RUNNING with an expired lease: a crashed worker).
 *
 * Hard per-queue invariant: RUNNING jobs with a live lease in a queue never exceed that queue's limit,
 * however many workers claim at once. Each queue's capacity decision runs inside one transaction holding
 * that queue's advisory lock (`pg_try_advisory_xact_lock`): the running count is re-read under the lock and
 * the claim commits before the lock is released, so the next claimer sees it. A queue another claimer is
 * deciding on right now is skipped (QUEUE_BUSY), never waited on, so claimers cannot deadlock. Capacity held
 * by a crashed worker returns when its lease expires; a stale worker can neither finish nor release a newer
 * claim (token-checked). Fairness: free capacity is handed out round-robin across queues in priority order.
 */
export async function claimJobsDetailed(
  db: Db,
  workerId: string,
  limit: number,
  now: Date,
  opts: ClaimOptions = {},
): Promise<{ jobs: JobRow[]; queues: QueueClaimDiagnostic[] }> {
  const leaseMs = opts.leaseMs ?? JOB_LEASE_MS;
  const processCap = opts.perQueueRunning ?? Number.MAX_SAFE_INTEGER;
  const kinds = opts.kinds ?? null;
  const ids = opts.ids ?? null;
  // A job whose worker crashed on its LAST attempt is terminal: dead-letter it instead of leaving it RUNNING.
  await db.query(
    `UPDATE jobs SET status = 'DEAD', last_error_category = COALESCE(last_error_category, 'LEASE_EXPIRED'),
            error_class = 'LEASE_EXPIRED', lease_token = NULL, completed_at = now(), updated_at = now()
      WHERE status = 'RUNNING' AND locked_until < $1 AND attempts >= max_attempts`,
    [iso(now)],
  );
  if (limit <= 0) return { jobs: [], queues: [] };
  // Candidate queues with their due backlog (capped: allocation never needs more than `limit` per queue).
  const { rows: candidates } = await db.query<{ queue: string; due: number }>(
    `SELECT queue, LEAST(count(*), $4)::int AS due FROM jobs WHERE ${claimable(5)}
      GROUP BY queue ORDER BY min(priority), min(run_after), queue LIMIT $3`,
    [iso(now), kinds, opts.maxQueues ?? 64, limit, ids],
  );
  if (candidates.length === 0) return { jobs: [], queues: [] };
  return withTransaction(db, async (tx) => {
    const diag = new Map<string, QueueClaimDiagnostic>();
    const held: string[] = [];
    for (const { queue } of candidates) {
      const { rows } = await tx.query<{ ok: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended('jobq:' || $1, 0)) AS ok`,
        [queue],
      );
      if (rows[0]!.ok) held.push(queue);
      else diag.set(queue, { queue, limit: null, running: null, claimed: 0, reason: 'QUEUE_BUSY' });
    }
    if (held.length === 0) return { jobs: [], queues: [...diag.values()] };
    const { rows: lim } = await tx.query<{ queue: string; max_running: number }>(
      `SELECT queue, max_running FROM queue_limits WHERE queue = ANY ($1) OR queue = '*'`,
      [held],
    );
    const fallback = lim.find((l) => l.queue === '*')?.max_running ?? 0; // no default row: fail closed
    const { rows: run } = await tx.query<{ queue: string; n: number }>(
      `SELECT queue, count(*)::int AS n FROM jobs
        WHERE status = 'RUNNING' AND locked_until >= $1 AND queue = ANY ($2) GROUP BY queue`,
      [iso(now), held],
    );
    const free = new Map<string, number>();
    for (const q of held) {
      const shared = lim.find((l) => l.queue === q)?.max_running ?? fallback;
      const max = Math.min(shared, processCap);
      const running = run.find((r) => r.queue === q)?.n ?? 0;
      const due = candidates.find((c) => c.queue === q)?.due ?? 0;
      free.set(q, Math.max(0, Math.min(max - running, due)));
      diag.set(q, {
        queue: q,
        limit: max,
        running,
        claimed: 0,
        reason: max - running > 0 ? 'BATCH_FULL' : 'QUEUE_AT_CAPACITY',
      });
    }
    // Round-robin allocation of this batch across queues with free capacity (in priority order).
    const alloc = new Map<string, number>();
    let remaining = limit;
    while (remaining > 0) {
      let gave = false;
      for (const q of held) {
        if (remaining === 0) break;
        if ((free.get(q) ?? 0) > (alloc.get(q) ?? 0)) {
          alloc.set(q, (alloc.get(q) ?? 0) + 1);
          remaining -= 1;
          gave = true;
        }
      }
      if (!gave) break;
    }
    const jobs: JobRow[] = [];
    for (const q of held) {
      const n = alloc.get(q) ?? 0;
      if (n === 0) continue;
      const { rows } = await tx.query<JobRow>(
        `UPDATE jobs j SET status = 'RUNNING', attempts = j.attempts + 1, locked_by = $4, lease_token = gen_random_uuid(),
                locked_until = $1::timestamptz + make_interval(secs => $5::double precision / 1000),
                heartbeat_at = $1, started_at = $1, updated_at = now()
          WHERE j.id IN (SELECT id FROM jobs WHERE queue = $3 AND ${claimable(7)}
                          ORDER BY priority, run_after, id LIMIT $6 FOR UPDATE SKIP LOCKED)
         RETURNING j.id::text, j.kind, j.payload, j.attempts, j.max_attempts, j.lease_token::text, j.queue, j.priority,
                   j.correlation_id, j.defer_count, j.requeue_count`,
        [iso(now), kinds, q, workerId, leaseMs, n, ids],
      );
      jobs.push(...rows);
      const d = diag.get(q)!;
      d.claimed = rows.length;
      d.reason = rows.length > 0 ? 'CLAIMED' : 'NO_DUE_JOBS';
    }
    // UPDATE … RETURNING has no guaranteed order: process by priority, then enqueue order, so a tick's
    // INGEST always runs before its GENERATE/EVALUATE work.
    jobs.sort((a, b) => a.priority - b.priority || Number(a.id) - Number(b.id));
    return { jobs, queues: [...diag.values()] };
  });
}

export async function claimJobs(
  db: Db,
  workerId: string,
  limit: number,
  now: Date,
  opts: ClaimOptions = {},
): Promise<JobRow[]> {
  return (await claimJobsDetailed(db, workerId, limit, now, opts)).jobs;
}

/** Renew a lease this worker still owns. false ⇒ the lease was lost: abort the handler. */
export async function heartbeat(
  db: Queryable,
  job: Pick<JobRow, 'id' | 'lease_token'>,
  now: Date,
  leaseMs = JOB_LEASE_MS,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE jobs SET locked_until = $3::timestamptz + make_interval(secs => $4::double precision / 1000), heartbeat_at = $3, updated_at = now()
      WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING' AND locked_until >= $3`,
    [job.id, job.lease_token, iso(now), leaseMs],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Inside the transaction that commits the job's effects: acknowledge it (SUCCEEDED) atomically with them.
 * Requires the same unexpired lease as the fence; otherwise LeaseLostError rolls the effects back.
 */
export async function completeJobInTx(
  tx: Queryable,
  job: Pick<JobRow, 'id' | 'lease_token'>,
  now: Date,
  durationMs: number,
): Promise<void> {
  const { rowCount } = await tx.query(
    `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), locked_until = NULL, lease_token = NULL,
            last_duration_ms = $4::int, total_duration_ms = total_duration_ms + $4::int, updated_at = now()
      WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING' AND locked_until >= $3`,
    [job.id, job.lease_token, iso(now), Math.max(0, Math.round(durationMs))],
  );
  if (!rowCount) throw new LeaseLostError(job.id);
}

/** Inside a write transaction: this worker must still own an unexpired lease. */
export async function fenceJob(
  tx: Queryable,
  job: Pick<JobRow, 'id' | 'lease_token'>,
  now: Date,
): Promise<void> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM jobs WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING' AND locked_until >= $3 FOR SHARE`,
    [job.id, job.lease_token, iso(now)],
  );
  if (!rowCount) throw new LeaseLostError(job.id);
}

export function errorCategory(err: unknown): string {
  const code = (err as { code?: string }).code;
  if (code && /^[0-9A-Z]{5}$/.test(code)) return `DB_${code}`;
  const name = (err as Error)?.name;
  if (name === 'ProviderUnavailableError') return 'PROVIDER_UNAVAILABLE';
  if (name === 'AppError') return `APP_${(err as { code?: string }).code ?? 'ERROR'}`;
  if (name === 'ZodError') return 'VALIDATION';
  return name || 'ERROR';
}

export const isPermanent = (err: unknown) =>
  (err as Error)?.name === 'PermanentJobError' ||
  (err as Error)?.name === 'ZodError' ||
  (err as Error)?.name === 'NoHandler';

/** Bounded exponential backoff: 5 s, 10 s, 20 s … capped at 5 minutes (deterministic; see ADR-016). */
export const backoffMs = (attempts: number) =>
  Math.min(300_000, 5_000 * 2 ** Math.max(0, attempts - 1));

/** Strip anything that could carry a secret or a connection string from a stored error message. */
export const safeErrorMessage = (err: unknown) =>
  String((err as Error)?.message ?? err)
    .replace(/postgres(ql)?:\/\/\S+/gi, 'postgres://[redacted]')
    .replace(/(password|secret|token|key)=\S+/gi, '$1=[redacted]')
    .slice(0, 500);

async function recordStats(
  db: Queryable,
  kind: JobKind,
  now: Date,
  durationMs: number,
  failed: boolean,
): Promise<void> {
  await db.query(
    `INSERT INTO job_kind_stats (kind, day, runs, failures, total_ms, max_ms) VALUES ($1, $2::date, 1, $3, $4::int, $4::int)
     ON CONFLICT (kind, day) DO UPDATE SET runs = job_kind_stats.runs + 1, failures = job_kind_stats.failures + EXCLUDED.failures,
       total_ms = job_kind_stats.total_ms + EXCLUDED.total_ms, max_ms = GREATEST(job_kind_stats.max_ms, EXCLUDED.max_ms), updated_at = now()`,
    [kind, iso(now).slice(0, 10), failed ? 1 : 0, Math.max(0, Math.round(durationMs))],
  );
}

export type FinishOutcome = 'SUCCEEDED' | 'RETRY' | 'DEAD' | 'DEFERRED' | 'STALE';

/** Acknowledge a job this worker owns. A stale owner (token no longer matches) changes nothing. */
export async function finishJob(
  db: Db,
  job: JobRow,
  result: { error: unknown } | { ok: true; defer?: { delayMs: number; reason: string } },
  now: Date,
  durationMs: number,
): Promise<FinishOutcome> {
  let outcome: FinishOutcome;
  let res;
  // Out of deferrals and still blocked: the work was NOT done. Dead-letter it (visible, operator retry); a
  // success here would silently drop it.
  if ('ok' in result && result.defer && job.defer_count >= MAX_DEFERS)
    result = {
      error: new PermanentJobError(
        `still blocked after ${MAX_DEFERS} deferrals: ${result.defer.reason}`,
      ),
    };
  if ('ok' in result && result.defer) {
    outcome = 'DEFERRED';
    res = await db.query(
      `UPDATE jobs SET status = 'QUEUED', attempts = GREATEST(0, attempts - 1), defer_count = defer_count + 1,
              priority = GREATEST(priority, 95), run_after = $3, lease_token = NULL, locked_until = NULL, last_error_category = $4, updated_at = now()
        WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING'`,
      [
        job.id,
        job.lease_token,
        iso(new Date(now.getTime() + result.defer.delayMs)),
        `DEFERRED:${result.defer.reason}`.slice(0, 100),
      ],
    );
  } else if ('ok' in result) {
    outcome = 'SUCCEEDED';
    res = await db.query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), locked_until = NULL, lease_token = NULL,
              last_duration_ms = $3::int, total_duration_ms = total_duration_ms + $3::int, updated_at = now()
        WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING'`,
      [job.id, job.lease_token, Math.round(durationMs)],
    );
  } else {
    const permanent = isPermanent(result.error);
    const dead = permanent || job.attempts >= job.max_attempts;
    outcome = dead ? 'DEAD' : 'RETRY';
    res = await db.query(
      `UPDATE jobs SET status = $3, run_after = $4, locked_until = NULL, lease_token = NULL, last_error_category = $5,
              last_error = $6, error_class = $7, last_duration_ms = $8::int, total_duration_ms = total_duration_ms + $8::int,
              updated_at = now(), completed_at = CASE WHEN $3 = 'DEAD' THEN now() ELSE NULL END
        WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING'`,
      [
        job.id,
        job.lease_token,
        dead ? 'DEAD' : 'QUEUED',
        iso(new Date(now.getTime() + backoffMs(job.attempts))),
        errorCategory(result.error),
        safeErrorMessage(result.error),
        permanent ? 'PERMANENT' : 'RETRYABLE',
        Math.round(durationMs),
      ],
    );
  }
  if (!res.rowCount) return 'STALE';
  await recordStats(db, job.kind, now, durationMs, outcome === 'DEAD' || outcome === 'RETRY');
  return outcome;
}

/** Give a job back without consuming the attempt (graceful shutdown). Token must match. */
export async function releaseJob(db: Db, job: JobRow, now: Date): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE jobs SET status = 'QUEUED', attempts = GREATEST(0, attempts - 1), lease_token = NULL, locked_until = NULL,
            run_after = $3, last_error_category = 'RELEASED_ON_SHUTDOWN', updated_at = now()
      WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING'`,
    [job.id, job.lease_token, iso(now)],
  );
  return (rowCount ?? 0) > 0;
}

export interface WorkerResult {
  claimed: number;
  succeeded: number;
  failed: number;
  deferred?: number;
  stale?: number;
}

export interface RunOptions {
  workerId?: string;
  limit?: number;
  concurrency?: number;
  leaseMs?: number;
  perQueueRunning?: number;
  kinds?: JobKind[];
  /** Clock for heartbeats/fences while the batch runs (defaults to the claim instant). */
  clock?: () => Date;
  /** Heartbeat period (default leaseMs / 3). */
  heartbeatMs?: number;
}

/** Run one claimed job with heartbeat renewal and lease fencing. */
export async function runClaimedJob(
  db: Db,
  handlers: JobHandlers,
  job: JobRow,
  workerId: string,
  clock: () => Date,
  leaseMs: number,
  heartbeatMs: number,
): Promise<FinishOutcome> {
  const ac = new AbortController();
  const started = Date.now();
  const timer = setInterval(() => {
    heartbeat(db, job, clock(), leaseMs)
      .then((ok) => {
        if (!ok) ac.abort(new LeaseLostError(job.id));
      })
      .catch(() => undefined); // a transient heartbeat failure is retried next tick; expiry is the backstop
  }, heartbeatMs);
  timer.unref?.();
  const ctx: JobContext = {
    job,
    workerId,
    now: clock,
    signal: ac.signal,
    fence: async (tx) => {
      if (ac.signal.aborted) throw new LeaseLostError(job.id);
      await fenceJob(tx, job, clock());
    },
    complete: async (tx) => {
      if (ac.signal.aborted) throw new LeaseLostError(job.id);
      await completeJobInTx(tx, job, clock(), Date.now() - started);
    },
  };
  let result: { ok: true; defer?: { delayMs: number; reason: string } } | { error: unknown };
  try {
    const handler = handlers[job.kind];
    if (!handler)
      throw Object.assign(new Error(`no handler for ${job.kind}`), { name: 'NoHandler' });
    const r = await handler(job, ctx);
    if (r && 'completedInTx' in r) {
      // Acknowledged inside the committed effects transaction: nothing left to finish.
      clearInterval(timer);
      await recordStats(db, job.kind, clock(), Date.now() - started, false).catch(() => undefined);
      return 'SUCCEEDED';
    }
    result = { ok: true, ...(r && 'defer' in r ? { defer: r.defer } : {}) };
  } catch (err) {
    clearInterval(timer);
    if ((err as Error)?.name === 'LeaseLostError') return 'STALE';
    result = { error: err };
  } finally {
    clearInterval(timer);
  }
  try {
    return await finishJob(db, job, result, clock(), Date.now() - started);
  } catch {
    // Acknowledgement failed (e.g. database unavailable): the lease expires and the job is reclaimed;
    // the handler's effects are idempotent, so the re-run is harmless. Never abort the whole batch.
    return 'STALE';
  }
}

/** Process one batch with bounded concurrency. A failing handler never affects other jobs. */
export async function runWorkerOnce(
  db: Db,
  handlers: JobHandlers,
  now: Date,
  opts: RunOptions = {},
): Promise<WorkerResult> {
  const workerId = opts.workerId ?? `worker-${randomUUID()}`;
  const leaseMs = opts.leaseMs ?? JOB_LEASE_MS;
  const jobs = await claimJobs(db, workerId, opts.limit ?? 20, now, {
    leaseMs,
    perQueueRunning: opts.perQueueRunning,
    kinds: opts.kinds,
  });
  const clock = opts.clock ?? (() => now);
  const limit = createLimiter(Math.max(1, opts.concurrency ?? 1));
  const res: WorkerResult = {
    claimed: jobs.length,
    succeeded: 0,
    failed: 0,
    deferred: 0,
    stale: 0,
  };
  // Priority groups run in order (upstream data before evaluation); jobs within a group run concurrently.
  const groups = new Map<number, JobRow[]>();
  for (const j of jobs) groups.set(j.priority, [...(groups.get(j.priority) ?? []), j]);
  for (const p of [...groups.keys()].sort((a, b) => a - b)) {
    const outcomes = await Promise.all(
      groups
        .get(p)!
        .map((j) =>
          limit(() =>
            runClaimedJob(
              db,
              handlers,
              j,
              workerId,
              clock,
              leaseMs,
              opts.heartbeatMs ?? Math.max(1000, leaseMs / 3),
            ),
          ),
        ),
    );
    for (const o of outcomes) {
      if (o === 'SUCCEEDED') res.succeeded += 1;
      else if (o === 'DEFERRED') res.deferred! += 1;
      else if (o === 'STALE') res.stale! += 1;
      else res.failed += 1;
    }
  }
  return res;
}

/**
 * Run specific jobs now (e.g. the paper execution job the API just enqueued with its order). Same claim
 * path as the worker: queue advisory lock, capacity limit, lease, heartbeat, fence. A job that a worker
 * already holds, or whose queue is at capacity, is simply not claimed here; the worker runs it later.
 */
export async function runJobsById(
  db: Db,
  handlers: JobHandlers,
  ids: string[],
  now: () => Date,
  opts: { workerId?: string; leaseMs?: number; kinds?: JobKind[] } = {},
): Promise<FinishOutcome[]> {
  if (ids.length === 0) return [];
  const workerId = opts.workerId ?? `api-${randomUUID()}`;
  const leaseMs = opts.leaseMs ?? JOB_LEASE_MS;
  const jobs = await claimJobs(db, workerId, ids.length, now(), {
    leaseMs,
    kinds: opts.kinds,
    ids,
  });
  const out: FinishOutcome[] = [];
  for (const j of jobs)
    out.push(
      await runClaimedJob(db, handlers, j, workerId, now, leaseMs, Math.max(1000, leaseMs / 3)),
    );
  return out;
}

export interface ScheduleOptions {
  catalogIntervalMs?: number;
  evalIntervalMs?: number;
}

/** Waiting time of a failed scan before it starts again: 5 min, 10 min, 20 min … at most 1 hour. */
export const SCAN_RECOVERY = { firstSeconds: 300, maxSeconds: 3_600 } as const;

/**
 * An official source is polled by a chain of jobs: each scan enqueues the next one. A scan that used up its
 * attempts would end the chain, so a short outage would silence the source until an operator noticed. Every
 * scheduler tick therefore starts such a scan again, in the same row and with a growing pause:
 *  - at most one job per source: only its latest failed scan, and only while no other job of it is waiting
 *    or running. Two schedulers cannot start it twice (the row is locked and its status checked again);
 *  - never work that failed PERMANENTLY (wrong payload, unknown source), and never a source that is
 *    switched off: these stay DEAD for an operator;
 *  - `requeue_count` and the last error stay in the row, so a source that keeps failing stays visible.
 */
export async function requeueFailedScans(q: Queryable, now: Date): Promise<number> {
  const { rowCount } = await q.query(
    `UPDATE jobs j SET status = 'QUEUED', attempts = 0, run_after = $1, lease_token = NULL, locked_until = NULL,
            completed_at = NULL, requeue_count = j.requeue_count + 1, updated_at = now()
      WHERE j.status = 'DEAD'
        AND j.id IN (SELECT DISTINCT ON (payload->>'sourceId') id FROM jobs
                      WHERE kind = 'INGEST_FUNDAMENTAL_EVENTS' AND status = 'DEAD'
                        AND error_class IN ('RETRYABLE', 'LEASE_EXPIRED')
                      ORDER BY payload->>'sourceId', id DESC)
        AND GREATEST(j.run_after, j.locked_until)
            + make_interval(secs => LEAST($3::int, $2::int * 2 ^ LEAST(j.requeue_count, 10))) <= $1
        AND EXISTS (SELECT 1 FROM intel_content_sources s
                     WHERE s.source_id = j.payload->>'sourceId' AND s.enabled)
        AND NOT EXISTS (SELECT 1 FROM jobs live
                         WHERE live.kind = 'INGEST_FUNDAMENTAL_EVENTS' AND live.status IN ('QUEUED', 'RUNNING')
                           AND live.payload->>'sourceId' = j.payload->>'sourceId')`,
    [iso(now), SCAN_RECOVERY.firstSeconds, SCAN_RECOVERY.maxSeconds],
  );
  return rowCount ?? 0;
}

/** Periodic pipeline jobs, deduplicated per time bucket so several schedulers cannot double-enqueue. */
export async function schedulePipeline(
  q: Queryable,
  now: Date,
  o: ScheduleOptions = {},
): Promise<void> {
  const b = (ms: number) => Math.floor(now.getTime() / ms);
  const catalogMs = o.catalogIntervalMs ?? 15 * 60_000;
  const evalMs = o.evalIntervalMs ?? 60_000;
  const at = { runAfter: now };
  await enqueueJob(
    q,
    'SYNC_CATALOG',
    { runId: `catalog-${b(catalogMs)}` },
    { ...at, dedupeKey: `catalog:${b(catalogMs)}` },
  );
  await enqueueJob(
    q,
    'INGEST_OBSERVATIONS',
    { bucket: b(300_000) },
    { ...at, dedupeKey: `ingest:${b(300_000)}` },
  );
  await enqueueJob(q, 'LIFECYCLE_CHECK', {}, { ...at, dedupeKey: `lifecycle:${b(60_000)}` });
  await enqueueJob(
    q,
    'PLAN_EVALUATION',
    { bucket: b(evalMs), bucketMs: evalMs },
    { ...at, dedupeKey: `plan:${evalMs}:${b(evalMs)}` },
  );
  await enqueueJob(q, 'MONITOR_PAPER_EXITS', {}, { ...at, dedupeKey: `exits:${b(60_000)}` });
  await enqueueJob(q, 'SETTLE_PROPOSITIONS', {}, { ...at, dedupeKey: `settle:${b(300_000)}` });
  await enqueueJob(q, 'RESOLVE_MARKETS', {}, { ...at, dedupeKey: `resolve:${b(300_000)}` });
  await enqueueJob(
    q,
    'SCORE_SIGNALS',
    { bucket: b(15 * 60_000) },
    { ...at, dedupeKey: `score:${b(15 * 60_000)}` },
  );
  await enqueueJob(q, 'PURGE_JOBS', {}, { ...at, dedupeKey: `purge:${b(3_600_000)}` });
  await requeueFailedScans(q, now);
}

/** Retention for operational rows: only SUCCEEDED jobs past `retentionHours` (DB trigger enforces ≥ 1 h). */
export async function purgeJobs(
  db: Queryable,
  now: Date,
  retentionHours = 48,
  batch = 5000,
): Promise<number> {
  const { rowCount } = await db.query(
    `DELETE FROM jobs WHERE id IN (
       SELECT id FROM jobs WHERE status = 'SUCCEEDED' AND completed_at < $1 AND completed_at < now() - interval '1 hour'
        ORDER BY completed_at LIMIT $2)`,
    [iso(new Date(now.getTime() - retentionHours * 3_600_000)), batch],
  );
  return rowCount ?? 0;
}

export async function jobStats(q: Queryable) {
  const { rows } = await q.query<{ kind: string; status: string; n: string }>(
    `SELECT kind, status, count(*)::text AS n FROM jobs GROUP BY kind, status ORDER BY kind, status`,
  );
  return rows;
}
