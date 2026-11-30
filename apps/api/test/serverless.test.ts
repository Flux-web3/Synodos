import { afterAll, describe, expect, it } from 'vitest';
import { dec } from '@synodos/domain';
import { createFetchHandler, serverlessConfigProblems, type FetchHandler } from '../src/serverless';
import { PaperExecutionEngine, type ExecutionPort } from '../src/trading/execution';
import { MemoryMailer } from '../src/mail/mailer';
import { loadConfig } from '../src/config';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL } from './env';
import { probabilityEntry } from './helpers';

const BASE_ENV = {
  APP_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: TEST_DATABASE_URL,
  DATABASE_MIGRATION_URL: TEST_ADMIN_DATABASE_URL,
  WEB_ORIGIN: 'http://localhost:3000',
  PUBLIC_WEB_URL: 'http://localhost:3000',
  MAIL_TRANSPORT: 'memory',
  AUTH_RATE_LIMIT_PER_MINUTE: '1000',
  PROVIDER_TIMEOUT_MS: '500',
  // Through a transaction-mode pooler when the suite runs that way (scripts/db/pooler-transaction-test.sh).
  ...(process.env.DATABASE_POOL_MODE ? { DATABASE_POOL_MODE: process.env.DATABASE_POOL_MODE } : {}),
};
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'a long enough passphrase 1';

const handlers: FetchHandler[] = [];
function make(opts: Parameters<typeof createFetchHandler>[0] = {}): FetchHandler {
  const h = createFetchHandler({
    env: BASE_ENV,
    ...opts,
    deps: { mailer: new MemoryMailer(), ...opts.deps },
  });
  handlers.push(h);
  return h;
}
afterAll(async () => {
  for (const h of handlers) await h.close();
});

const req = (path: string, init: RequestInit = {}) => new Request(`${ORIGIN}${path}`, init);
const json = async (r: Response): Promise<any> => r.json();
const post = (path: string, body: unknown, cookie?: string) =>
  req(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-synodos-csrf': '1',
      origin: ORIGIN,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

describe('serverless request handler (no listen, no timers)', () => {
  it('initialises once per instance even under concurrent first requests', async () => {
    const h = make();
    const responses = await Promise.all(Array.from({ length: 8 }, () => h(req('/health'))));
    expect(responses.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect(await json(responses[0]!)).toEqual({ status: 'ok', mode: 'PAPER', liveTrading: false });
    expect(h.initCount()).toBe(1);
    expect((await h(req('/health/ready'))).status).toBe(200);
    expect(h.initCount()).toBe(1);
  });

  it('preserves the API contract: cookies, CSRF, sessions, security headers and errors', async () => {
    const h = make();
    const email = `sl-${Date.now()}@example.com`;
    const reg = await h(post('/auth/register', { email, password: PASSWORD }));
    expect(reg.status).toBe(201);
    const setCookie = reg.headers.getSetCookie();
    expect(setCookie.length).toBeGreaterThan(0);
    expect(setCookie.join(';')).toMatch(/HttpOnly/);
    const cookie = cookieOf(reg);
    const session = await h(req('/auth/session', { headers: { cookie } }));
    expect(session.status).toBe(200);
    expect((await json(session)).user.email).toBe(email);
    expect(session.headers.get('x-content-type-options')).toBe('nosniff');
    expect(session.headers.get('cache-control')).toBe('no-store');
    // CSRF: a mutation without the custom header is refused exactly as on the server.
    const noCsrf = await h(
      req('/auth/logout', { method: 'POST', headers: { cookie, origin: ORIGIN } }),
    );
    expect(noCsrf.status).toBe(403);
    expect((await json(noCsrf)).error.code).toBe('CSRF_REJECTED');
    // Unknown route and 204 handling.
    expect((await h(req('/nope'))).status).toBe(404);
    const logout = await h(post('/auth/logout', {}, cookie));
    expect(logout.status).toBe(204);
    expect(await logout.text()).toBe('');
    expect((await h(req('/auth/session', { headers: { cookie } }))).status).toBe(401);
  });

  it('a deployed configuration unfit for serverless fails closed with 503 on every request', async () => {
    const staging = loadConfig({
      ...BASE_ENV,
      APP_ENV: 'staging',
      DATABASE_SSL: 'require',
      WEB_ORIGIN: 'https://s.example',
      PUBLIC_WEB_URL: 'https://s.example',
      INTERNAL_PROXY_SECRET: 'x'.repeat(40),
      MAIL_TRANSPORT: 'console',
    });
    expect(serverlessConfigProblems(staging).join(' ')).toMatch(/RATE_LIMIT_STORE=postgres/);
    expect(serverlessConfigProblems(staging).join(' ')).toMatch(/CRON_SECRET/);
    expect(
      serverlessConfigProblems({
        ...staging,
        RATE_LIMIT_STORE: 'postgres',
        CRON_SECRET: 'c'.repeat(40),
      }),
    ).toEqual([]);

    const h = make({
      env: {
        ...BASE_ENV,
        APP_ENV: 'staging',
        DATABASE_SSL: 'require',
        WEB_ORIGIN: 'https://s.example',
        PUBLIC_WEB_URL: 'https://s.example',
        INTERNAL_PROXY_SECRET: 'x'.repeat(40),
        MAIL_TRANSPORT: 'console',
      },
    });
    for (const path of ['/health', '/health/ready', '/auth/session']) {
      const res = await h(req(path));
      expect(res.status).toBe(503);
      const body = await res.text();
      expect(body).toContain('SERVICE_UNAVAILABLE');
      expect(body).not.toMatch(/postgres:\/\/|RATE_LIMIT|CRON/); // nothing about configuration leaks
    }
  });

  it('an invalid configuration also fails closed, and is retried only after the back-off', async () => {
    const h = make({ env: { ...BASE_ENV, WEB_ORIGIN: 'not-a-url' }, retryAfterMs: 60_000 });
    expect((await h(req('/health'))).status).toBe(503);
    expect((await h(req('/health'))).status).toBe(503);
    expect(h.initCount()).toBe(1); // no re-initialisation storm
    const retrying = make({ env: { ...BASE_ENV, WEB_ORIGIN: 'not-a-url' }, retryAfterMs: 0 });
    await retrying(req('/health'));
    await retrying(req('/health'));
    expect(retrying.initCount()).toBe(2);
  });
});

describe('reconciliation without a timer', () => {
  it('a stranded order is resolved by the next request once its TTL and the sweep interval have passed', async () => {
    // Execution that cannot be recorded: the durable job keeps failing, the order stays AUTHORIZED
    // (Build 6; previously UNKNOWN). The reconciler expires it once its TTL has passed.
    const corrupt: ExecutionPort = {
      mode: 'PAPER',
      execute: async (args) => {
        const r = await new PaperExecutionEngine().execute(args);
        return { ...r, fills: r.fills.map((f) => ({ ...f, sequence: 0 })) };
      },
    };
    let now = Date.now();
    const h = make({ deps: { execution: corrupt, reconcileClock: () => new Date(now) } });
    const reg = await h(
      post('/auth/register', { email: `rc-${Date.now()}@example.com`, password: PASSWORD }),
    );
    const cookie = cookieOf(reg);
    const entry = await h(post('/paper/entries', probabilityEntry(), cookie));
    expect(entry.status).toBe(202);
    const reportId = (await json(entry)).reportId as string;
    const status = async () =>
      (await json(await h(req(`/reports/${reportId}`, { headers: { cookie } })))).report.status;
    expect(await status()).toBe('PENDING_EXECUTION');

    now += 20_000; // within the 30 s sweep interval and the 60 s TTL: nothing happens
    expect(await status()).toBe('PENDING_EXECUTION');
    now += 100_000; // TTL (60 s) and interval (30 s) elapsed: the next request sweeps first
    expect(await status()).toBe('CANCELLED');
    const portfolio = await json(await h(req('/portfolio', { headers: { cookie } })));
    expect(dec(portfolio.cash).equals(dec('10000'))).toBe(true); // reservation released, cash untouched
  });

  it('the scheduled trigger exists only with CRON_SECRET and requires the exact bearer secret', async () => {
    const none = make();
    expect((await none(req('/internal/reconcile'))).status).toBe(404);

    const secret = 's'.repeat(48);
    const h = make({ env: { ...BASE_ENV, CRON_SECRET: secret } });
    for (const auth of [
      undefined,
      'Bearer wrong',
      `Bearer ${secret}x`,
      secret,
      `bearer ${secret}`,
    ]) {
      const res = await h(
        req('/internal/reconcile', { headers: auth ? { authorization: auth } : {} }),
      );
      expect(res.status).toBe(401);
    }
    const ok = await h(
      req('/internal/reconcile', { headers: { authorization: `Bearer ${secret}` } }),
    );
    expect(ok.status).toBe(200);
    expect(Object.keys(await json(ok)).sort()).toEqual([
      'expired',
      'failed',
      'leftForManualReview',
    ]);
    const viaPost = await h(
      req('/internal/reconcile', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'x-synodos-csrf': '1' },
      }),
    );
    expect(viaPost.status).toBe(200);
  });
});

describe('database pool resilience', () => {
  it('an idle-client error (pooler or server closed the connection) is handled, not a process crash', async () => {
    const { createPool } = await import('../src/db/pool');
    const pool = createPool(loadConfig(BASE_ENV));
    try {
      expect(pool.listenerCount('error')).toBeGreaterThan(0);
      expect(() =>
        pool.emit('error', new Error('terminating connection due to idle timeout')),
      ).not.toThrow();
      expect((await pool.query('SELECT 1 AS ok')).rows[0].ok).toBe(1);
    } finally {
      await pool.end();
    }
  });
});

describe('transaction-mode pooling safeguards', () => {
  it('transaction mode refuses a runtime role without a role-level statement timeout', async () => {
    const { createPool } = await import('../src/db/pool');
    const { startupProblems } = await import('../src/runtime');
    const { resolveMigrationsDir } = await import('../src/db/migrate');
    // One pinned connection, so a session SET stands in for the role's setting.
    const pool = createPool({ ...loadConfig(BASE_ENV), DATABASE_POOL_MAX: 1 });
    try {
      await pool.query('SET statement_timeout = 0');
      const none = await startupProblems(pool, resolveMigrationsDir(), 'transaction');
      expect(none.join(' ')).toMatch(/role-level statement_timeout/);
      expect(await startupProblems(pool, resolveMigrationsDir(), 'session')).not.toContainEqual(
        expect.stringMatching(/statement_timeout/),
      );
      await pool.query(`SET statement_timeout = '10s'`);
      const ok = await startupProblems(pool, resolveMigrationsDir(), 'transaction');
      expect(ok.join(' ')).not.toMatch(/statement_timeout/);
    } finally {
      await pool.end();
    }
  });
});
