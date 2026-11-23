// Resets a disposable test/E2E database. Refuses any database whose name does not end in _test or _e2e.
// Uses the OWNER credential (DATABASE_MIGRATION_URL) because the runtime role cannot drop objects.
import pg from 'pg';

const url = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_MIGRATION_URL (or DATABASE_URL) is required');
const name = new URL(url).pathname.slice(1);
if (!/_(test|e2e)$/.test(name))
  throw new Error(`Refusing to reset non-disposable database "${name}"`);
const pool = new pg.Pool({ connectionString: url });
try {
  await pool.query(
    // Recreate `public` exactly as PostgreSQL 15+ ships it (owner pg_database_owner, USAGE for PUBLIC).
    'DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION pg_database_owner; GRANT USAGE ON SCHEMA public TO PUBLIC;',
  );
} finally {
  await pool.end();
}
