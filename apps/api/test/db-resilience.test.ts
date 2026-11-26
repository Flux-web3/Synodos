import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { withSnapshot, withTransaction } from '../src/db/pool';
import { TEST_DATABASE_URL } from './env';

/**
 * Build 4 Workstream E finding: when the server ended a connection while it was checked out inside a
 * transaction (DB restart/failover, pooler recycling, an administrator terminating the backend), pg
 * emitted an unhandled 'error' event and the whole API or worker process crashed. The transaction must
 * instead fail like any other error, the broken client must be discarded, and the pool must keep working.
 */
const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
pool.on('error', () => undefined);
const killer = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
afterAll(async () => {
  await pool.end();
  await killer.end();
});
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.each([
  ['withTransaction', withTransaction],
  ['withSnapshot', withSnapshot],
] as const)('%s survives the connection being terminated mid-transaction', (_name, run) => {
  it('rejects the transaction, keeps the process alive and the pool usable', async () => {
    let pid = 0;
    const tx = run(pool, async (c) => {
      pid = (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const ok = await killer.query('SELECT pg_terminate_backend($1) AS ok', [pid]);
      expect(ok.rows[0].ok).toBe(true);
      await pause(300); // the termination arrives while the app is between statements
      return c.query('SELECT 1');
    });
    await expect(tx).rejects.toThrow();
    // The broken client was destroyed, not returned: fresh connections work and none is the dead one.
    const pids = await Promise.all(
      [1, 2, 3].map(async () => (await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid),
    );
    expect(pids).not.toContain(pid);
    expect((await pool.query('SELECT 2 AS x')).rows[0].x).toBe(2);
  });
});

describe('a client handed from one caller to a waiting caller always has an error listener', () => {
  it('no window exists in which a server error would be unhandled (createPool)', async () => {
    const { createPool } = await import('../src/db/pool');
    const p = createPool({
      DATABASE_URL: TEST_DATABASE_URL,
      DATABASE_POOL_MAX: 1,
      DATABASE_SSL: 'disable',
      DATABASE_SSL_CA_FILE: undefined,
      DATABASE_STATEMENT_TIMEOUT_MS: 15_000,
      DATABASE_POOL_MODE: 'session',
      APP_ENV: 'test',
    } as never);
    try {
      const a = await p.connect();
      const waiting = p.connect(); // queued: the pool is full
      a.release(); // pg-pool hands `a` to the waiter synchronously and removes its idle listener
      // Same tick, before the waiter's code runs: this is where a FATAL already in the socket buffer lands.
      expect(a.listenerCount('error')).toBeGreaterThan(0);
      (await waiting).release();
    } finally {
      await p.end();
    }
  });
});
