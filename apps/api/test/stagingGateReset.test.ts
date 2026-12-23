import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/pool';
import { hitBucket } from '../src/db/rateLimitStore';
import { GATE_RESET_AUDIT_ACTION, resetGateAttempts } from '../src/http/stagingGateRoutes';
import { TEST_DATABASE_URL } from './env';
import { adminPool, count, makeApp, type TestContext } from './helpers';

// Real PostgreSQL. Failures are injected with temporary triggers created by the OWNER (fixtures only):
// the code under test runs as the least-privilege runtime role, exactly as the CLI does.

const GLOBAL: [string, string] = ['staging-gate|global', 'all'];
const SHARED: [string, string] = ['staging-gate|client', 'shared'];
const WINDOW = 15 * 60_000;

const slotOf = ([scope, key]: [string, string]) =>
  createHash('sha256').update(`${scope}|${key}`).digest().readUInt16BE(0);

let admin: Db;
let t: TestContext;
beforeAll(async () => {
  admin = adminPool();
  t = await makeApp();
});
afterAll(async () => {
  await t.close();
  await admin.end();
});
// Any slot can hold hits of an earlier test or file, so every test starts from empty counters.
beforeEach(async () => {
  await admin.query('DELETE FROM rate_limit_slots');
});

const auditCount = () =>
  count(admin, 'SELECT count(*) AS n FROM audit_events WHERE action = $1', [
    GATE_RESET_AUDIT_ACTION,
  ]);
/** Whether the bucket's slot still holds a live window owned by that bucket. */
async function live([scope, key]: [string, string]): Promise<boolean> {
  const bucket = createHash('sha256').update(`${scope}|${key}`).digest();
  return (
    (await count(
      admin,
      `SELECT count(*) AS n FROM rate_limit_slots
        WHERE slot = $1 AND bucket_key = $2 AND window_ends_at > clock_timestamp()`,
      [bucket.readUInt16BE(0), bucket.toString('hex')],
    )) === 1
  );
}
// Fixed addresses: a random one could share its slot with another bucket of the test by chance.
let nextIp = 0;
const uniqueIp = () => `198.18.0.${(nextIp += 1)}`;

/** Owner-installed trigger that makes one statement fail, removed afterwards. */
async function withFailingTrigger(
  table: string,
  event: 'INSERT' | 'UPDATE',
  when: string,
  fn: () => Promise<void>,
) {
  const name = `test_fail_${Math.random().toString(36).slice(2)}`;
  await admin.query(
    `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'injected failure'; END $$`,
  );
  await admin.query(
    `CREATE TRIGGER ${name} BEFORE ${event} ON ${table} FOR EACH ROW WHEN (${when})
       EXECUTE FUNCTION ${name}()`,
  );
  try {
    await fn();
  } finally {
    await admin.query(`DROP TRIGGER ${name} ON ${table}`);
    await admin.query(`DROP FUNCTION ${name}()`);
  }
}

describe('operator reset: one transaction for every counter update and the audit event', () => {
  it('success: ends exactly the targeted live windows and writes exactly one audit event', async () => {
    const ip = uniqueIp();
    const other = uniqueIp();
    for (const target of [GLOBAL, SHARED, ['staging-gate|client', ip] as [string, string]])
      await hitBucket(t.db, target[0], target[1], WINDOW);
    await hitBucket(t.db, 'staging-gate|client', other, WINDOW);
    const before = await auditCount();

    const result = await resetGateAttempts(t.db, [ip]);
    expect(result.windowsEnded).toBe(3);
    expect(result.auditCorrelationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await live(GLOBAL)).toBe(false);
    expect(await live(SHARED)).toBe(false);
    expect(await live(['staging-gate|client', ip])).toBe(false);
    expect(await live(['staging-gate|client', other])).toBe(true); // not targeted: untouched
    expect(await auditCount()).toBe(before + 1);

    const { rows } = await admin.query(
      `SELECT actor_type, actor_id, subject_user_id, entity_type, entity_id, correlation_id, metadata
         FROM audit_events WHERE correlation_id = $1`,
      [result.auditCorrelationId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'SYSTEM',
      actor_id: null,
      subject_user_id: null,
      entity_type: 'staging_gate',
      entity_id: 'attempt_counters',
    });
    expect(rows[0].metadata).toEqual({
      windowsEnded: 3,
      clientIpsGiven: 1,
      initiatedVia: 'cli:admin:staging-gate-reset',
      databaseRole: 'synodos_app', // the server-authenticated (shared) runtime role, not a person
      attribution: 'operator-initiated; not individually authenticated',
    });
    expect(JSON.stringify(rows[0])).not.toContain(ip); // no client IPs in the audit trail
  });

  it('a counter-update failure rolls back the earlier updates and writes no audit event', async () => {
    await hitBucket(t.db, GLOBAL[0], GLOBAL[1], WINDOW);
    await hitBucket(t.db, SHARED[0], SHARED[1], WINDOW);
    const before = await auditCount();
    // The global window (1st target) is ended, then the shared-client update (2nd target) fails.
    await withFailingTrigger(
      'rate_limit_slots',
      'UPDATE',
      `OLD.slot = ${slotOf(SHARED)}`,
      async () => {
        await expect(resetGateAttempts(t.db)).rejects.toThrow(/injected failure/);
      },
    );
    expect(await live(GLOBAL)).toBe(true); // rolled back
    expect(await live(SHARED)).toBe(true);
    expect(await auditCount()).toBe(before);
  });

  it('an audit-insert failure rolls back every counter update and reports failure', async () => {
    const ip = uniqueIp();
    for (const target of [GLOBAL, SHARED, ['staging-gate|client', ip] as [string, string]])
      await hitBucket(t.db, target[0], target[1], WINDOW);
    const before = await auditCount();
    let reported: unknown = 'not called';
    await withFailingTrigger(
      'audit_events',
      'INSERT',
      `NEW.action = '${GATE_RESET_AUDIT_ACTION}'`,
      async () => {
        reported = await resetGateAttempts(t.db, [ip]).catch((err: Error) => err);
      },
    );
    expect(reported).toBeInstanceOf(Error); // never a success result
    expect(await live(GLOBAL)).toBe(true);
    expect(await live(SHARED)).toBe(true);
    expect(await live(['staging-gate|client', ip])).toBe(true);
    expect(await auditCount()).toBe(before);
  });

  it('a reset never ends a colliding bucket that owns the slot', async () => {
    // Find a client IP whose gate bucket shares a slot with an unrelated bucket.
    const run = `collide-${Date.now()}-${Math.random()}`;
    const owner: [string, string] = [run, 'owner'];
    const target = slotOf(owner);
    let ip = '';
    for (let i = 0; i < 16_777_216 && !ip; i += 1) {
      const candidate = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      if (slotOf(['staging-gate|client', candidate]) === target) ip = candidate;
    }
    expect(ip).not.toBe('');
    await admin.query('DELETE FROM rate_limit_slots WHERE slot = $1', [target]);
    await hitBucket(t.db, owner[0], owner[1], WINDOW);
    await hitBucket(t.db, owner[0], owner[1], WINDOW); // owner: 2 hits, live

    const result = await resetGateAttempts(t.db, [ip]);
    expect(result.windowsEnded).toBe(0); // global/shared not live, the IP's slot is owned by another
    expect(await live(owner)).toBe(true);
    expect((await hitBucket(t.db, owner[0], owner[1], WINDOW)).current).toBe(3); // count intact
  });
});

describe('admin:staging-gate-reset CLI: staging only, refused before any connection', () => {
  const apiDir = fileURLToPath(new URL('..', import.meta.url));
  let server: Server;
  let connections = 0;
  let port = 0;
  beforeAll(async () => {
    server = createServer((socket) => {
      connections += 1;
      socket.destroy(); // not PostgreSQL: any connection attempt is simply counted
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const SECRET = 'cli-test-proxy-secret-'.repeat(2);
  const baseEnv = (url: string) => ({
    DATABASE_URL: url,
    INTERNAL_PROXY_SECRET: SECRET,
    WEB_ORIGIN: 'https://staging.example',
    PUBLIC_WEB_URL: 'https://staging.example',
    MAIL_TRANSPORT: 'console',
    LOG_LEVEL: 'silent',
  });
  function runCli(env: Record<string, string | undefined>, args: string[] = []) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const clean: Record<string, string> = { PATH: process.env.PATH ?? '' };
      for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
      const child = spawn(
        `${apiDir}node_modules/.bin/tsx`,
        ['src/admin/stagingGateResetCli.ts', ...args],
        { cwd: apiDir, env: clean },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
  }

  it.each([
    ['production', { DATABASE_SSL: 'verify-full' }],
    ['local', {}],
    ['test', {}],
    [undefined, {}],
    ['Staging', {}],
    ['staging ', {}],
  ])(
    'APP_ENV=%s is refused with exit 3, a safe message and no connection',
    async (appEnv, extra) => {
      const url = `postgres://synodos_app:cli-test-password@127.0.0.1:${port}/synodos`;
      const before = connections;
      const r = await runCli({ ...baseEnv(url), ...extra, APP_ENV: appEnv });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain('staging-only');
      expect(r.stderr).toContain('Nothing was changed');
      expect(r.stderr + r.stdout).not.toContain('cli-test-password');
      expect(r.stderr + r.stdout).not.toContain(String(port));
      expect(r.stderr + r.stdout).not.toContain(SECRET);
      expect(connections).toBe(before); // refused before any database connection
    },
  );

  it('APP_ENV=staging passes the guard, validates the staging config and only then connects', async () => {
    const url = `postgres://synodos_app:cli-test-password@127.0.0.1:${port}/synodos`;
    // Invalid staging config (TLS disabled) is refused by validation, still before connecting.
    const before = connections;
    const invalid = await runCli({ ...baseEnv(url), APP_ENV: 'staging', DATABASE_SSL: 'disable' });
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain('DATABASE_SSL');
    expect(invalid.stderr).not.toContain('cli-test-password');
    expect(connections).toBe(before);
    // Valid staging config: the CLI proceeds to the database (here a non-PostgreSQL listener, so it
    // fails safely after connecting and reports only an error code).
    const valid = await runCli({ ...baseEnv(url), APP_ENV: 'staging', DATABASE_SSL: 'require' });
    expect(connections).toBeGreaterThan(before);
    expect(valid.code).toBe(1);
    expect(valid.stderr).toContain('reset failed; nothing was changed');
    expect(valid.stderr).not.toContain('cli-test-password');
    expect(valid.stderr).not.toContain(String(port));
  });

  it('a refused invocation against the REAL database changes no counter and writes no audit event', async () => {
    await hitBucket(t.db, GLOBAL[0], GLOBAL[1], WINDOW);
    const before = await auditCount();
    for (const appEnv of ['production', 'local', 'test'])
      expect(
        (
          await runCli({
            ...baseEnv(TEST_DATABASE_URL),
            APP_ENV: appEnv,
            DATABASE_SSL: appEnv === 'production' ? 'verify-full' : 'disable',
          })
        ).code,
      ).toBe(3);
    expect(await live(GLOBAL)).toBe(true);
    expect(await auditCount()).toBe(before);
  });
});
