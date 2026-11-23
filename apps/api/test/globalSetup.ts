import pg from 'pg';
import { ensureAppRole, ensureTestRoles } from '../scripts/ensure-app-role';
import { migrate, resolveMigrationsDir } from '../src/db/migrate';
import { syncReferenceData } from '../src/trading/referenceData';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL } from './env';

/**
 * Reset the dedicated TEST database once per run. Refuses anything not named *_test. Migrations run
 * as the owner; reference data is synced as the runtime role to prove its grants are sufficient.
 */
export default async function setup(): Promise<void> {
  for (const url of [TEST_DATABASE_URL, TEST_ADMIN_DATABASE_URL]) {
    const dbName = new URL(url).pathname.slice(1);
    if (!dbName.endsWith('_test'))
      throw new Error(`Refusing to reset non-test database "${dbName}"`);
  }
  await ensureAppRole(TEST_ADMIN_DATABASE_URL);
  await ensureTestRoles(TEST_ADMIN_DATABASE_URL);
  const admin = new pg.Pool({ connectionString: TEST_ADMIN_DATABASE_URL });
  try {
    await admin.query(
      // Recreate `public` exactly as PostgreSQL 15+ ships it (owner pg_database_owner, USAGE for PUBLIC),
      // so privilege tests see the same defaults as a real cluster or managed provider.
      'DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION pg_database_owner; GRANT USAGE ON SCHEMA public TO PUBLIC;',
    );
    await migrate(admin, resolveMigrationsDir());
  } finally {
    await admin.end();
  }
  const runtime = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  try {
    await syncReferenceData(runtime);
  } finally {
    await runtime.end();
  }
}
