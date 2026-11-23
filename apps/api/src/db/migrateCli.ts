import { loadConfig } from '../config';
import { migrate, resolveMigrationsDir } from './migrate';
import { createPool } from './pool';

const config = loadConfig();
// Migrations need the OWNER credential; the runtime role (DATABASE_URL) cannot run DDL.
// Always a session-mode (direct) connection: migrations hold a session-level advisory lock, which a
// transaction-mode pooler would break. DATABASE_MIGRATION_URL must not point at a transaction pooler.
const db = createPool({
  ...config,
  DATABASE_URL: config.DATABASE_MIGRATION_URL ?? config.DATABASE_URL,
  DATABASE_POOL_MODE: 'session',
});
try {
  const r = await migrate(db, resolveMigrationsDir());
  console.log(JSON.stringify({ applied: r.applied, alreadyApplied: r.alreadyApplied.length }));
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
