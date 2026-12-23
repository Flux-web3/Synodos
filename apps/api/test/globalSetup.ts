import pg from 'pg';
import { ensureAppRole, ensureTestRoles } from '../scripts/ensure-app-role';
import { migrate, resolveMigrationsDir } from '../src/db/migrate';
import { syncReferenceData } from '../src/trading/referenceData';
import { ISOLATED_DATABASES, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl } from './env';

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
  // Per-file isolated databases (see env.ts): created empty, then migrated and seeded exactly like the
  // shared one (owner migrates, runtime role syncs reference data), so grants and triggers are identical.
  // Not a TEMPLATE copy: a transaction pooler keeps server connections open to the source database.
  const src = new URL(TEST_ADMIN_DATABASE_URL).pathname.slice(1);
  const maint = new URL(TEST_ADMIN_DATABASE_URL);
  maint.pathname = '/postgres';
  for (const name of ISOLATED_DATABASES) {
    const adminUrl = isolatedUrl(TEST_ADMIN_DATABASE_URL, name);
    const db = new URL(adminUrl).pathname.slice(1);
    if (!db.endsWith('_test') || db === src) throw new Error(`Refusing isolated database "${db}"`);
    const m = new pg.Client({ connectionString: maint.toString() });
    await m.connect();
    try {
      const id = pg.escapeIdentifier;
      await m.query(`DROP DATABASE IF EXISTS ${id(db)} WITH (FORCE)`);
      await m.query(`CREATE DATABASE ${id(db)}`);
      await m.query(`GRANT CONNECT ON DATABASE ${id(db)} TO synodos_app`);
    } finally {
      await m.end();
    }
    const a = new pg.Pool({ connectionString: adminUrl });
    try {
      await migrate(a, resolveMigrationsDir());
    } finally {
      await a.end();
    }
    const r = new pg.Pool({ connectionString: isolatedUrl(TEST_DATABASE_URL, name) });
    try {
      await syncReferenceData(r);
    } finally {
      await r.end();
    }
  }
}
