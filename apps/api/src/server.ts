import { buildApp } from './app';
import { loadConfig } from './config';
import { migrate, resolveMigrationsDir } from './db/migrate';
import { createPool } from './db/pool';
import { startupProblems } from './runtime';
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

const problems = await startupProblems(db, migrationsDir, config.DATABASE_POOL_MODE);
for (const p of problems) {
  if (deployed) fatal(p);
  console.error(`[startup] WARNING (local/test only): ${p}`);
}

await syncReferenceData(db);

const app = await buildApp({ config, db, migrationsDir });

// Stale-order reconciliation: runs once now, then periodically. Moves to the background worker in
// the next milestone (ADR-005); the sweep is idempotent and safe to run from several processes.
await app.reconcile.runNow();
let reconcileTimer: NodeJS.Timeout | undefined;
if (config.RECONCILE_INTERVAL_MS > 0) {
  reconcileTimer = setInterval(() => void app.reconcile.runNow(), config.RECONCILE_INTERVAL_MS);
  reconcileTimer.unref();
}

// Signal pipeline over SYNTHETIC data: durable jobs in PostgreSQL, safe from several processes.
void app.intel.runNow();
let intelTimer: NodeJS.Timeout | undefined;
if (config.INTEL_PIPELINE_INTERVAL_MS > 0) {
  intelTimer = setInterval(() => void app.intel.runNow(), config.INTEL_PIPELINE_INTERVAL_MS);
  intelTimer.unref();
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  if (reconcileTimer) clearInterval(reconcileTimer);
  if (intelTimer) clearInterval(intelTimer);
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
