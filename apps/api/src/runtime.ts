// Process-lifecycle pieces shared by the long-running server (server.ts) and the serverless request
// handler (serverless.ts). Nothing here listens on a port or starts a timer.
import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from './config';
import { migrationStatus } from './db/migrate';
import type { Db } from './db/pool';
import { runtimePrivilegeProblems } from './db/startupChecks';
import { reconcileStaleOrders, type ReconcileResult } from './trading/reconciler';

export function isDeployed(config: Pick<AppConfig, 'APP_ENV'>): boolean {
  return config.APP_ENV === 'staging' || config.APP_ENV === 'production';
}

/**
 * Startup verification (no side effects). Returns the problems that make this process unfit to serve:
 * migrations out of sync with this build, or an over-privileged runtime role. Deployed callers must
 * refuse to serve when the list is non-empty; local/test callers only warn.
 */
export async function startupProblems(
  db: Db,
  migrationsDir: string,
  poolMode: AppConfig['DATABASE_POOL_MODE'] = 'session',
): Promise<string[]> {
  const problems: string[] = [];
  if (poolMode === 'transaction') {
    // No per-connection statement_timeout can be sent through a transaction pooler: the role must carry
    // one, or a runaway query could hold a pooled server connection indefinitely.
    const { rows } = await db.query<{ t: string }>(
      `SELECT current_setting('statement_timeout') AS t`,
    );
    if (rows[0]?.t === '0')
      problems.push(
        'DATABASE_POOL_MODE=transaction requires a role-level statement_timeout (scripts/db/create-app-role.sql)',
      );
  }
  const status = await migrationStatus(db, migrationsDir);
  if (!status.upToDate)
    problems.push(
      `database migrations are not in sync with this build (pending=${status.pending.join(',') || '-'} modified=${status.modified.join(',') || '-'} unknown=${status.unknownApplied.join(',') || '-'})`,
    );
  const privileges = await runtimePrivilegeProblems(db);
  if (privileges.length)
    problems.push(`runtime database role is over-privileged: ${privileges.join('; ')}`);
  return problems;
}

/**
 * Stale-order reconciliation trigger. The work itself (reconcileStaleOrders) is idempotent and safe
 * across processes: it locks rows with FOR UPDATE SKIP LOCKED and re-checks TTLs under the lock.
 *
 * - `runNow()` runs a sweep immediately (single-flight per process).
 * - `maybeRun(now)` runs a sweep only if none ran in this process within RECONCILE_INTERVAL_MS. A
 *   serverless instance calls it on incoming requests, so sweeps happen at the same cadence as the
 *   long-running server's timer whenever there is traffic. A scheduled trigger (POST /internal/reconcile)
 *   is the backstop for idle periods.
 *
 * The TTLs (ORDER_AUTHORIZED_TTL_MS / ORDER_UNKNOWN_TTL_MS) are unchanged by the trigger mode: an order
 * is only ever resolved once it is older than its TTL.
 */
export function createReconcileTrigger(
  db: Db,
  config: Pick<
    AppConfig,
    'RECONCILE_INTERVAL_MS' | 'ORDER_AUTHORIZED_TTL_MS' | 'ORDER_UNKNOWN_TTL_MS'
  >,
  log: Pick<FastifyBaseLogger, 'warn' | 'error'>,
  clock: () => Date = () => new Date(),
) {
  let inFlight: Promise<ReconcileResult | null> | null = null;
  let lastStartedAt = Number.NEGATIVE_INFINITY;

  function runNow(): Promise<ReconcileResult | null> {
    if (inFlight) return inFlight;
    const now = clock();
    lastStartedAt = now.getTime();
    inFlight = reconcileStaleOrders(db, {
      now,
      authorizedTtlMs: config.ORDER_AUTHORIZED_TTL_MS,
      unknownTtlMs: config.ORDER_UNKNOWN_TTL_MS,
    })
      .then((r) => {
        if (r.expired.length || r.failed.length || r.leftForManualReview.length)
          log.warn({ reconcile: r }, 'reconciled stale orders');
        return r;
      })
      .catch((err: unknown) => {
        // Reconciliation must never take a request down with it; the next trigger retries.
        log.error({ err }, 'stale-order reconciliation failed');
        return null;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  async function maybeRun(): Promise<void> {
    if (config.RECONCILE_INTERVAL_MS <= 0) return;
    if (inFlight) return void (await inFlight);
    if (clock().getTime() - lastStartedAt < config.RECONCILE_INTERVAL_MS) return;
    await runNow();
  }

  return { runNow, maybeRun };
}

export type ReconcileTrigger = ReturnType<typeof createReconcileTrigger>;
