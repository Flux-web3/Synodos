// Resets a disposable test/E2E database. Refuses any database whose name does not end in _test or _e2e.
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const name = new URL(url).pathname.slice(1);
if (!/_(test|e2e)$/.test(name))
  throw new Error(`Refusing to reset non-disposable database "${name}"`);
const pool = new pg.Pool({ connectionString: url });
try {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
} finally {
  await pool.end();
}
