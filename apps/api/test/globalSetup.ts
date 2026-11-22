import pg from 'pg';
import { migrate, resolveMigrationsDir } from '../src/db/migrate';
import { syncReferenceData } from '../src/trading/referenceData';
import { TEST_DATABASE_URL } from './env';

/** Reset the dedicated TEST database once per run. Refuses to touch anything not named *_test. */
export default async function setup(): Promise<void> {
  const dbName = new URL(TEST_DATABASE_URL).pathname.slice(1);
  if (!dbName.endsWith('_test')) throw new Error(`Refusing to reset non-test database "${dbName}"`);
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool, resolveMigrationsDir());
    await syncReferenceData(pool);
  } finally {
    await pool.end();
  }
}
