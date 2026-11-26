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

export function createPool(
  config: Pick<
    AppConfig,
    | 'DATABASE_URL'
    | 'DATABASE_POOL_MAX'
    | 'DATABASE_SSL'
    | 'DATABASE_SSL_CA_FILE'
    | 'DATABASE_STATEMENT_TIMEOUT_MS'
    | 'DATABASE_POOL_MODE'
    | 'APP_ENV'
  >,
): Db {
  const ssl = sslOptions(config);
  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: config.DATABASE_POOL_MAX,
    ssl,
    // Transaction-mode poolers reject startup parameters; there the role-level setting applies.
    ...(config.DATABASE_POOL_MODE === 'session'
      ? { statement_timeout: config.DATABASE_STATEMENT_TIMEOUT_MS }
      : {}),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: `synodos-api-${config.APP_ENV}`,
  });
  // An idle client can be closed by the server, a pooler (Supavisor closes idle client connections) or a
  // suspended serverless instance. pg reports that as an 'error' event on the POOL; without a listener
  // Node treats it as unhandled and the process crashes. The broken client is already discarded by pg;
  // the next query opens a fresh connection. Only the message is logged (never connection details).
  pool.on('error', (err) => {
    console.error(`[db] idle client error (connection discarded): ${err.message}`);
  });
  // Every client keeps an 'error' listener for its whole life. pg-pool removes its idle listener when it
  // hands a released client straight to a caller waiting in pool.connect(); that caller only attaches its
  // own handling a microtask later. A FATAL message already in the same socket read (the server sends one
  // to every session when it shuts down) is emitted in that gap, and with no listener Node kills the
  // process. Reproduced in Build 4 stress testing with a real PostgreSQL restart. The client is still
  // marked unqueryable by pg, so its next query rejects and pg-pool discards it on release.
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      console.error(`[db] client connection error (client will be discarded): ${err.message}`);
    });
  });
  return pool;
}

/**
 * Check a client out of the pool with an 'error' listener attached for as long as it is held.
 *
 * pg emits 'error' on a CHECKED-OUT client when the server ends its connection between statements
 * (database restart or failover, a pooler recycling connections, an administrator terminating the backend).
 * The pool's own listener covers idle clients only, so without this an unhandled 'error' event crashes the
 * whole process (reproduced in Build 4 stress testing). With it the error is contained: the next statement
 * on that client rejects, the transaction fails like any other error, and the broken client is destroyed
 * on release instead of being returned to the pool.
 */
async function checkout(db: Db): Promise<{ client: pg.PoolClient; release: () => void }> {
  const client = await db.connect();
  let broken: Error | undefined;
  const onError = (err: Error) => {
    broken = err; // logged once by the pool-wide client listener; here it only marks the client for disposal
  };
  client.on('error', onError);
  return {
    client,
    release: () => {
      client.off('error', onError);
      client.release(broken);
    },
  };
}

/** Run fn in a transaction; rolls back on any error. No implicit retries. */
export async function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const { client, release } = await checkout(db);
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    release();
  }
}

/**
 * Read-only REPEATABLE READ transaction: every query in fn sees ONE consistent snapshot, so data and the
 * authorization inputs read alongside it (e.g. current rights policies) cannot interleave with writes.
 */
export async function withSnapshot<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const { client, release } = await checkout(db);
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    release();
  }
}
