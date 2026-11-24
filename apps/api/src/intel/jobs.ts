import { randomUUID } from 'node:crypto';
import type { Db, Queryable } from '../db/pool';

/**
 * Durable jobs on PostgreSQL (no external queue; ADR-005). Intent is persisted before work is done;
 * claims use FOR UPDATE SKIP LOCKED with a lease, so concurrent workers never process the same job and a
 * crashed worker's job is reclaimed after its lease expires. Handlers must be idempotent: every effect
 * they write is guarded by a database constraint (unique keys, primary keys, state guards), so a
 * duplicate delivery or a retry after a crash cannot duplicate accounting or history.
 */

export type JobKind =
  | 'INGEST_OBSERVATIONS'
  | 'GENERATE_SIGNALS'
  | 'EVALUATE_SIGNALS'
  | 'DELIVER_ALERTS'
  | 'MONITOR_PAPER_EXITS'
  | 'SETTLE_PROPOSITIONS';

export interface JobRow {
  id: string;
  kind: JobKind;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export type JobHandler = (job: JobRow) => Promise<void>;
export type JobHandlers = Partial<Record<JobKind, JobHandler>>;

export const JOB_LEASE_MS = 60_000;

/**
 * Enqueue (idempotent by dedupe key). Pass a transaction to make it atomic with a state change (outbox).
 * Pass `runAfter` from the same clock the worker claims with (tests inject a clock).
 */
export async function enqueueJob(
  q: Queryable,
  kind: JobKind,
  payload: Record<string, unknown> = {},
  opts: { dedupeKey?: string; runAfter?: Date; maxAttempts?: number } = {},
): Promise<boolean> {
  const { rowCount } = await q.query(
    `INSERT INTO jobs (kind, payload, dedupe_key, run_after, max_attempts)
     VALUES ($1, $2, $3, COALESCE($4, now()), $5) ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      kind,
      JSON.stringify(payload),
      opts.dedupeKey ?? null,
      opts.runAfter ?? null,
      opts.maxAttempts ?? 5,
    ],
  );
  return (rowCount ?? 0) > 0;
}

/** Claim up to `limit` due jobs (QUEUED, or RUNNING with an expired lease = a crashed worker). */
export async function claimJobs(
  db: Db,
  workerId: string,
  limit: number,
  now: Date,
): Promise<JobRow[]> {
  // A job whose worker crashed on its LAST attempt is terminal: dead-letter it instead of leaving it RUNNING.
  await db.query(
    `UPDATE jobs SET status = 'DEAD', last_error_category = COALESCE(last_error_category, 'LEASE_EXPIRED'),
            completed_at = now(), updated_at = now()
      WHERE status = 'RUNNING' AND locked_until < $1 AND attempts >= max_attempts`,
    [now.toISOString()],
  );
  const { rows } = await db.query<JobRow>(
    `UPDATE jobs SET status = 'RUNNING', attempts = attempts + 1, locked_by = $2,
            locked_until = $3::timestamptz + make_interval(secs => $4::double precision / 1000), updated_at = now()
      WHERE id IN (
        SELECT id FROM jobs
         WHERE ((status = 'QUEUED' AND run_after <= $3) OR (status = 'RUNNING' AND locked_until < $3))
           AND attempts < max_attempts
         ORDER BY run_after, id
         FOR UPDATE SKIP LOCKED
         LIMIT $1)
      RETURNING id::text, kind, payload, attempts, max_attempts`,
    [limit, workerId, now.toISOString(), JOB_LEASE_MS],
  );
  // UPDATE … RETURNING has no guaranteed order: process in enqueue order so a tick's INGEST always runs
  // before its GENERATE (otherwise generation could see the previous bucket's bars and abstain as STALE).
  return rows.sort((a, b) => Number(a.id) - Number(b.id));
}

export function errorCategory(err: unknown): string {
  const code = (err as { code?: string }).code;
  if (code && /^[0-9A-Z]{5}$/.test(code)) return `DB_${code}`;
  if ((err as Error).name === 'ProviderUnavailableError') return 'PROVIDER_UNAVAILABLE';
  if ((err as Error).name === 'AppError')
    return `APP_${(err as { code?: string }).code ?? 'ERROR'}`;
  return (err as Error).name || 'ERROR';
}

/** Bounded exponential backoff: 5 s, 10 s, 20 s … capped at 5 minutes. */
export const backoffMs = (attempts: number) =>
  Math.min(300_000, 5_000 * 2 ** Math.max(0, attempts - 1));

async function finish(
  db: Db,
  job: JobRow,
  workerId: string,
  err: unknown | null,
  now: Date,
): Promise<void> {
  if (err === null) {
    await db.query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), locked_until = NULL, updated_at = now()
        WHERE id = $1 AND locked_by = $2`,
      [job.id, workerId],
    );
    return;
  }
  const dead = job.attempts >= job.max_attempts;
  await db.query(
    `UPDATE jobs SET status = $3, run_after = $4, locked_until = NULL, last_error_category = $5,
            last_error = left($6, 500), updated_at = now(), completed_at = CASE WHEN $3 = 'DEAD' THEN now() ELSE NULL END
      WHERE id = $1 AND locked_by = $2`,
    [
      job.id,
      workerId,
      dead ? 'DEAD' : 'QUEUED',
      new Date(now.getTime() + backoffMs(job.attempts)).toISOString(),
      errorCategory(err),
      (err as Error).message ?? String(err),
    ],
  );
}

export interface WorkerResult {
  claimed: number;
  succeeded: number;
  failed: number;
}

/** Process one batch. A failing handler never affects other jobs; its effects were rolled back by its own transaction. */
export async function runWorkerOnce(
  db: Db,
  handlers: JobHandlers,
  now: Date,
  opts: { workerId?: string; limit?: number } = {},
): Promise<WorkerResult> {
  const workerId = opts.workerId ?? `worker-${randomUUID()}`;
  const jobs = await claimJobs(db, workerId, opts.limit ?? 20, now);
  let succeeded = 0;
  let failed = 0;
  for (const job of jobs) {
    const handler = handlers[job.kind];
    try {
      if (!handler)
        throw Object.assign(new Error(`no handler for ${job.kind}`), { name: 'NoHandler' });
      await handler(job);
      await finish(db, job, workerId, null, now);
      succeeded += 1;
    } catch (err) {
      await finish(db, job, workerId, err, now);
      failed += 1;
    }
  }
  return { claimed: jobs.length, succeeded, failed };
}

/** Periodic pipeline jobs, deduplicated per time bucket so several schedulers cannot double-enqueue. */
export async function schedulePipeline(q: Queryable, now: Date): Promise<void> {
  const b1 = Math.floor(now.getTime() / 60_000);
  const b5 = Math.floor(now.getTime() / 300_000);
  await enqueueJob(q, 'INGEST_OBSERVATIONS', {}, { dedupeKey: `ingest:${b5}`, runAfter: now });
  await enqueueJob(q, 'GENERATE_SIGNALS', {}, { dedupeKey: `generate:${b1}`, runAfter: now });
  await enqueueJob(q, 'MONITOR_PAPER_EXITS', {}, { dedupeKey: `exits:${b1}`, runAfter: now });
  await enqueueJob(q, 'SETTLE_PROPOSITIONS', {}, { dedupeKey: `settle:${b5}`, runAfter: now });
}

export async function jobStats(q: Queryable) {
  const { rows } = await q.query<{ kind: string; status: string; n: string }>(
    `SELECT kind, status, count(*)::text AS n FROM jobs GROUP BY kind, status ORDER BY kind, status`,
  );
  return rows;
}
