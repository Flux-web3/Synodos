// Ensures the least-privilege runtime role exists in a LOCAL/TEST cluster so tests run with production
// privileges. Never used for staging/production: there an administrator runs scripts/db/create-app-role.sql.
import pg from 'pg';

export const LOCAL_APP_ROLE_PASSWORD = 'synodos_app_local'; // local/test placeholder, not a secret

export async function ensureAppRole(
  adminUrl: string,
  password = LOCAL_APP_ROLE_PASSWORD,
): Promise<void> {
  const env = process.env.APP_ENV ?? 'test';
  if (env !== 'local' && env !== 'test')
    throw new Error(`ensureAppRole is for local/test only (APP_ENV=${env})`);
  const pool = new pg.Pool({ connectionString: adminUrl });
  try {
    const { rows } = await pool.query(`SELECT 1 FROM pg_roles WHERE rolname = 'synodos_app'`);
    if (rows.length) return;
    try {
      await pool.query(
        `CREATE ROLE synodos_app LOGIN PASSWORD '${password.replace(/'/g, "''")}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
      );
    } catch (err) {
      throw new Error(
        `Role synodos_app is missing and could not be created (${(err as Error).message}). ` +
          'Create it once as an administrator: psql -v app_password=synodos_app_local -f scripts/db/create-app-role.sql',
      );
    }
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_MIGRATION_URL (or DATABASE_URL) is required');
  await ensureAppRole(url);
}
