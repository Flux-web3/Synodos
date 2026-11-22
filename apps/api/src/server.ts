import { buildApp } from './app';
import { loadConfig } from './config';
import { migrate, migrationStatus, resolveMigrationsDir } from './db/migrate';
import { createPool } from './db/pool';
import { runtimePrivilegeProblems } from './db/startupChecks';
import { reconcileStaleOrders } from './trading/reconciler';
import { syncReferenceData } from './trading/referenceData';

const config = loadConfig();
const deployed = config.APP_ENV === 'staging' || config.APP_ENV === 'production';
const db = createPool(config);
const migrationsDir = resolveMigrationsDir();

function fatal(message: string): never {
  // Fail loudly: a misconfigured or unmigrated deployment must never report healthy.
  console.error(`[startup] FATAL: ${message}`);
  process.exit(1);
}

// Local/test apply migrations automatically (with the owner credential when provided). Deployed
// environments run `pnpm db:migrate` as an explicit release step and only VERIFY here.
if (!deployed) {
  const migrationDb = config.DATABASE_MIGRATION_URL
    ? createPool({ ...config, DATABASE_URL: config.DATABASE_MIGRATION_URL })
    : db;
  await migrate(migrationDb, migrationsDir);
  if (migrationDb !== db) await migrationDb.end();
}

const status = await migrationStatus(db, migrationsDir);
if (!status.upToDate) {
  const detail = `pending=${status.pending.join(',') || '-'} modified=${status.modified.join(',') || '-'} unknown=${status.unknownApplied.join(',') || '-'}`;
  if (deployed) fatal(`database migrations are not in sync with this build (${detail})`);
  console.error(`[startup] WARNING: migrations out of sync (${detail})`);
}

const privilegeProblems = await runtimePrivilegeProblems(db);
if (privilegeProblems.length) {
  if (deployed) fatal(`runtime database role is over-privileged: ${privilegeProblems.join('; ')}`);
  console.error(`[startup] WARNING (local/test only): ${privilegeProblems.join('; ')}`);
}

await syncReferenceData(db);

const app = await buildApp({ config, db, migrationsDir });

// Stale-order reconciliation: runs once now, then periodically. Moves to the background worker in
// the next milestone (ADR-005); the function is idempotent and safe to run from several processes.
let reconcileTimer: NodeJS.Timeout | undefined;
let reconciling = false;
async function reconcileOnce(): Promise<void> {
  if (reconciling) return;
  reconciling = true;
  try {
    const r = await reconcileStaleOrders(db, {
      now: new Date(),
      authorizedTtlMs: config.ORDER_AUTHORIZED_TTL_MS,
      unknownTtlMs: config.ORDER_UNKNOWN_TTL_MS,
    });
    if (r.expired.length || r.failed.length || r.leftForManualReview.length)
      app.log.warn({ reconcile: r }, 'reconciled stale orders');
  } catch (err) {
    app.log.error({ err }, 'stale-order reconciliation failed');
  } finally {
    reconciling = false;
  }
}
await reconcileOnce();
if (config.RECONCILE_INTERVAL_MS > 0) {
  reconcileTimer = setInterval(() => void reconcileOnce(), config.RECONCILE_INTERVAL_MS);
  reconcileTimer.unref();
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  if (reconcileTimer) clearInterval(reconcileTimer);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  try {
    await app.close();
    await db.end();
  } finally {
    clearTimeout(force);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.HOST, port: config.PORT });
