import { readFileSync } from 'node:fs';
import pg from 'pg';
import type { AppConfig } from '../config';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = pg.Pool | pg.PoolClient;

// Keep NUMERIC/INT8 as strings (pg default) — never parse money into JS numbers.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => v);

/**
 * Connection pool. For Supabase from Render use the Supavisor SESSION pooler (port 5432) with TLS;
 * the shared transaction pooler is unsuitable for persistent workers (ADR-004).
 */
/**
 * TLS options. `require` encrypts but does NOT authenticate the server (acceptable only for staging);
 * `verify-full` checks the certificate chain and host name, optionally against a pinned CA file.
 */
export function sslOptions(
  config: Pick<AppConfig, 'DATABASE_SSL' | 'DATABASE_SSL_CA_FILE'>,
): false | pg.ConnectionConfig['ssl'] {
  if (config.DATABASE_SSL === 'disable') return false;
  if (config.DATABASE_SSL === 'require') return { rejectUnauthorized: false };
  return config.DATABASE_SSL_CA_FILE
    ? { rejectUnauthorized: true, ca: readFileSync(config.DATABASE_SSL_CA_FILE, 'utf8') }
    : { rejectUnauthorized: true };
}

export function createPool(config: AppConfig): Db {
  const ssl = sslOptions(config);
  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: config.DATABASE_POOL_MAX,
    ssl,
    statement_timeout: config.DATABASE_STATEMENT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: `synodos-api-${config.APP_ENV}`,
  });
  return pool;
}

/** Run fn in a transaction; rolls back on any error. No implicit retries. */
export async function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
