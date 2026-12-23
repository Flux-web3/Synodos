import { randomUUID } from 'node:crypto';
import { audit } from '../audit';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';

/**
 * Operator metrics (Workstream C5): database-backed, no external monitoring service. Exposed ONLY through
 * the operator boundary (admin:jobs CLI and the CRON_SECRET-protected /internal/ops/status), never to
 * ordinary users. Contains counts, ages, durations and error CATEGORIES — never payloads or messages.
 */
export async function opsStatus(q: Queryable, now: Date = new Date()) {
  const [byKind, oldest, stats, workers, checkpoints, freshness] = [
    await q.query<{ kind: string; status: string; n: string; retried: string }>(
      `SELECT kind, status, count(*)::text AS n, count(*) FILTER (WHERE attempts > 1 OR (status = 'QUEUED' AND attempts > 0))::text AS retried
         FROM jobs GROUP BY kind, status ORDER BY kind, status`,
    ),
    await q.query<{ kind: string; age_seconds: string | null }>(
      `SELECT kind, EXTRACT(EPOCH FROM ($1::timestamptz - min(run_after)))::bigint::text AS age_seconds
         FROM jobs WHERE status = 'QUEUED' AND run_after <= $1 GROUP BY kind ORDER BY kind`,
      [now.toISOString()],
    ),
    await q.query<{
      kind: string;
      runs: string;
      failures: string;
      avg_ms: string | null;
      max_ms: number;
    }>(
      `SELECT kind, sum(runs)::text AS runs, sum(failures)::text AS failures,
              (sum(total_ms) / NULLIF(sum(runs), 0))::bigint::text AS avg_ms, max(max_ms) AS max_ms
         FROM job_kind_stats WHERE day >= ($1::timestamptz - interval '1 day')::date GROUP BY kind ORDER BY kind`,
      [now.toISOString()],
    ),
    await q.query(
      `SELECT worker_id, state, in_flight, processed, failed, started_at, last_seen_at, stopped_at FROM worker_heartbeats ORDER BY last_seen_at DESC LIMIT 50`,
    ),
    await q.query(
      `SELECT name, run_id, batch, completed, failed, state, last_success_at, updated_at FROM pipeline_checkpoints ORDER BY name`,
    ),
    await q.query(
      `SELECT (SELECT max(ingested_at) FROM market_observations) AS last_ingestion,
              (SELECT max(computed_at) FROM feature_snapshots) AS last_features,
              (SELECT max(last_success_at) FROM market_processing_state) AS last_evaluation,
              (SELECT count(*) FROM market_processing_state WHERE last_status = 'ERROR')::int AS markets_in_error,
              (SELECT max(resolved_at) FROM proposition_resolutions) AS last_settlement,
              (SELECT max(finished_at) FROM scoring_runs) AS last_scoring,
              (SELECT count(*) FROM catalog_entity_state WHERE status = 'ERROR')::int AS catalog_errors`,
    ),
  ];
  // Per-queue capacity: live RUNNING vs the shared limit, due backlog and its oldest wait (fairness view).
  const queues = await q.query<{
    queue: string;
    running: number;
    due: number;
    limit: number;
    oldest_wait_seconds: string | null;
  }>(
    `WITH q AS (SELECT DISTINCT queue FROM jobs WHERE status IN ('QUEUED', 'RUNNING'))
     SELECT q.queue,
            (SELECT count(*)::int FROM jobs j WHERE j.queue = q.queue AND j.status = 'RUNNING' AND j.locked_until >= $1) AS running,
            (SELECT count(*)::int FROM jobs j WHERE j.queue = q.queue AND j.status = 'QUEUED' AND j.run_after <= $1) AS due,
            COALESCE((SELECT max_running FROM queue_limits l WHERE l.queue = q.queue),
                     (SELECT max_running FROM queue_limits WHERE queue = '*'), 0) AS "limit",
            (SELECT EXTRACT(EPOCH FROM ($1::timestamptz - min(run_after)))::bigint::text FROM jobs j
              WHERE j.queue = q.queue AND j.status = 'QUEUED' AND j.run_after <= $1) AS oldest_wait_seconds
       FROM q ORDER BY 1 LIMIT 200`,
    [now.toISOString()],
  );
  const errorCats = await q.query<{ kind: string; category: string; n: string }>(
    `SELECT kind, COALESCE(last_error_category, 'UNKNOWN') AS category, count(*)::text AS n FROM jobs
      WHERE status = 'DEAD' OR (status = 'QUEUED' AND attempts > 0 AND last_error_category IS NOT NULL AND last_error_category NOT LIKE 'DEFERRED:%')
      GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 50`,
  );
  // How the last scan of each official source ended (categories and counts; entries are only in the log).
  const sources = await q.query(
    `SELECT substr(name, 13) AS source_id, state, details->>'outcome' AS outcome, completed AS readable, failed AS unreadable,
            COALESCE((details->>'stored')::int, 0) AS stored, COALESCE((details->>'rejected')::int, 0) AS rejected,
            COALESCE((details->>'failedAttempts')::int, 0) AS failed_attempts, last_error_category, last_success_at, updated_at
       FROM pipeline_checkpoints WHERE name LIKE 'fundamental:%' ORDER BY name`,
  );
  return {
    asOf: now.toISOString(),
    jobs: byKind.rows,
    oldestQueuedSeconds: oldest.rows,
    queues: queues.rows,
    processing24h: stats.rows,
    errorCategories: errorCats.rows,
    workers: workers.rows,
    checkpoints: checkpoints.rows,
    fundamentalSources: sources.rows,
    freshness: freshness.rows[0],
  };
}

/** Dead-letter inspection (no payloads; error category plus a redacted message only). */
export async function deadJobs(q: Queryable, o: { kind?: string; limit?: number } = {}) {
  const { rows } = await q.query(
    `SELECT id::text, kind, queue, attempts, max_attempts, error_class, last_error_category, last_error, requeue_count, updated_at
       FROM jobs WHERE status = 'DEAD' AND ($1::text IS NULL OR kind = $1) ORDER BY updated_at DESC LIMIT $2`,
    [o.kind ?? null, o.limit ?? 50],
  );
  return rows;
}

/**
 * Safe manual retry of DEAD jobs (operator CLI only). Idempotent: only rows still DEAD are requeued
 * (a second retry of the same id is a no-op), attempts reset, requeue_count incremented, audited in the
 * same transaction. Handlers are idempotent, so a retried job cannot duplicate effects.
 */
export async function retryDeadJobs(
  db: Db,
  o: { ids?: string[]; kind?: string; limit?: number },
): Promise<{ requeued: number; correlationId: string }> {
  const correlationId = randomUUID();
  const requeued = await withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `UPDATE jobs SET status = 'QUEUED', attempts = 0, defer_count = 0, run_after = now(), lease_token = NULL, locked_until = NULL,
              error_class = NULL, requeue_count = requeue_count + 1, completed_at = NULL, updated_at = now()
        WHERE id IN (SELECT id FROM jobs WHERE status = 'DEAD' AND ($1::bigint[] IS NULL OR id = ANY ($1)) AND ($2::text IS NULL OR kind = $2)
                     ORDER BY updated_at LIMIT $3 FOR UPDATE SKIP LOCKED)
        RETURNING id::text`,
      [o.ids ?? null, o.kind ?? null, o.limit ?? 100],
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: null,
      action: 'ops.jobs_requeued',
      entityType: 'jobs',
      correlationId,
      metadata: {
        operatorInitiated: true,
        authenticatedOperator: false,
        count: rows.length,
        kind: o.kind ?? null,
        ids: rows.map((r) => r.id).slice(0, 100),
      },
    });
    return rows.length;
  });
  return { requeued, correlationId };
}

/**
 * Change a queue's shared running-job limit ('*' is the default for queues without their own row).
 * Takes the queue's claim lock so the change and in-flight claim decisions serialise; jobs already running
 * keep running (no pre-emption) and new claims wait until the queue is back under the new limit. Audited and
 * recorded in append-only queue_limit_events.
 */
export async function setQueueLimit(
  db: Db,
  queue: string,
  maxRunning: number,
): Promise<{ queue: string; oldLimit: number | null; newLimit: number; correlationId: string }> {
  if (!Number.isInteger(maxRunning) || maxRunning < 0 || maxRunning > 1000)
    throw new RangeError('limit must be an integer between 0 and 1000');
  const correlationId = randomUUID();
  return withTransaction(db, async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('jobq:' || $1, 0))`, [queue]);
    const { rows } = await tx.query<{ max_running: number }>(
      `SELECT max_running FROM queue_limits WHERE queue = $1 FOR UPDATE`,
      [queue],
    );
    const oldLimit = rows[0]?.max_running ?? null;
    await tx.query(
      `INSERT INTO queue_limits (queue, max_running) VALUES ($1, $2)
       ON CONFLICT (queue) DO UPDATE SET max_running = EXCLUDED.max_running, updated_at = now()`,
      [queue, maxRunning],
    );
    await tx.query(
      `INSERT INTO queue_limit_events (queue, old_limit, new_limit, correlation_id) VALUES ($1, $2, $3, $4)`,
      [queue, oldLimit, maxRunning, correlationId],
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: null,
      action: 'ops.queue_limit_changed',
      entityType: 'queue_limits',
      entityId: queue,
      correlationId,
      metadata: {
        operatorInitiated: true,
        authenticatedOperator: false,
        oldLimit,
        newLimit: maxRunning,
      },
    });
    return { queue, oldLimit, newLimit: maxRunning, correlationId };
  });
}
