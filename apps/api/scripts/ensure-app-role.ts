// Ensures the least-privilege runtime role exists in a LOCAL/TEST cluster so tests run with production
// privileges. Never used for staging/production: there an administrator runs scripts/db/create-app-role.sql.
import pg from 'pg';

export const LOCAL_APP_ROLE_PASSWORD = 'synodos_app_local'; // local/test placeholder, not a secret
export const OWNER_MEMBER_LOCAL_PASSWORD = 'synodos_owner_member_local'; // test-cluster placeholder, not a secret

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

/**
 * LOCAL/TEST ONLY. Creates NOLOGIN roles that let the test suite prove the database guarantees hold on
 * a Supabase-like cluster:
 *   anon, authenticated, service_role — the Supabase Data API roles migration 0008 must lock out;
 *   synodos_owner_member              — a LOGIN role that inherits the schema owner's rights, which the
 *                                       runtime privilege check must reject.
 * Requires an admin that can create roles (CI's service-container superuser). Locally, run once as a
 * superuser: psql -f scripts/db/create-test-roles.sql
 */
export async function ensureTestRoles(adminUrl: string): Promise<void> {
  const env = process.env.APP_ENV ?? 'test';
  if (env !== 'local' && env !== 'test')
    throw new Error(`ensureTestRoles is for local/test only (APP_ENV=${env})`);
  const pool = new pg.Pool({ connectionString: adminUrl });
  try {
    const { rows } = await pool.query<{ rolname: string }>(
      `SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role', 'synodos_owner_member')`,
    );
    const have = new Set(rows.map((r) => r.rolname));
    const owner = (await pool.query<{ u: string }>('SELECT current_user AS u')).rows[0]!.u;
    try {
      for (const r of ['anon', 'authenticated', 'service_role'])
        if (!have.has(r)) await pool.query(`CREATE ROLE ${r} NOLOGIN`);
      if (!have.has('synodos_owner_member'))
        await pool.query(
          `CREATE ROLE synodos_owner_member LOGIN PASSWORD '${OWNER_MEMBER_LOCAL_PASSWORD}' IN ROLE "${owner.replace(/"/g, '""')}"`,
        );
    } catch (err) {
      throw new Error(
        `Test roles are missing and could not be created (${(err as Error).message}). ` +
          'Create them once as a superuser: psql -v owner=synodos -f scripts/db/create-test-roles.sql',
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
  await ensureTestRoles(url);
}
