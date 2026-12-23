import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
} from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { CONFIG, INSTANCES, LOG_DIR, stagingEnv } from './settings';

const API_DIR = fileURLToPath(new URL('../../api', import.meta.url));
/** The operator CLI runs with the same staging configuration as the instances (TLS, proxy secret …). */
const stagingCliEnv = () => stagingEnv(INSTANCES.A.origin, `${API_DIR}/dist/serverless.js`);

// EMBEDDED-STAGING mode (playwright.embedded-staging.config.ts): APP_ENV=staging in ONE environment, API
// in-process, TLS verify-full to PostgreSQL, two independent instances on one database.
const A = INSTANCES.A.origin;
const B = INSTANCES.B.origin;
const KEY = CONFIG.stagingAccessSecret;
const COOKIE = '__Host-synodos_staging_access';

/** Owner-side SQL for fixtures (fault injection and restore). Never part of the application. */
function adminSql(sql: string): string {
  return execFileSync('psql', [CONFIG.adminDbUrl, '-v', 'ON_ERROR_STOP=1', '-tA', '-c', sql], {
    encoding: 'utf8',
  }).trim();
}

/** One form submission to an instance's session route, as a given client (the edge sets X-Forwarded-For). */
async function submit(ctx: APIRequestContext, origin: string, secret: string, clientIp: string) {
  return ctx.post(`${origin}/staging-access/session`, {
    form: { secret },
    headers: { origin, 'x-e2e-client-ip': clientIp },
    maxRedirects: 0,
  });
}

let api: APIRequestContext;
test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
});
test.afterAll(async () => {
  await api.dispose();
});

test('the instances really run in staging configuration (TLS to PostgreSQL, shared store, embedded API)', async () => {
  // Readiness through the embedded API: it passed the staging startup checks (verify-full TLS,
  // migrations, least-privilege role, PostgreSQL rate-limit store, CRON_SECRET).
  for (const origin of [A, B]) {
    const res = await api.get(`${origin}/api/health/ready`);
    expect(res.status(), origin).toBe(200);
    expect(await res.text()).toBe('{"status":"ready"}');
  }
  // Every runtime-role connection is encrypted. (Reading other roles' pg_stat_ssl rows needs a
  // superuser, as in CI, or pg_read_all_stats for the E2E admin role on a local cluster.)
  const plain = adminSql(
    `SELECT count(*) FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid)
      WHERE a.usename = 'synodos_app' AND NOT s.ssl`,
  );
  const tls = adminSql(
    `SELECT count(*) FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid)
      WHERE a.usename = 'synodos_app' AND s.ssl`,
  );
  expect(Number(plain)).toBe(0);
  expect(Number(tls)).toBeGreaterThan(0);
});

test('without access every page redirects to the access page, which loads and explains itself', async ({
  page,
}) => {
  for (const path of ['/', '/login', '/register', '/dashboard']) {
    const res = await api.get(`${A}${path}`, { maxRedirects: 0 });
    expect(res.status(), path).toBe(303);
    const target = new URL(res.headers()['location']!, A);
    expect(target.href, path).toBe(`${A}/staging-access`); // same https origin, no detail in the URL
  }
  const closed = await api.get(`${A}/api/auth/session`);
  expect(closed.status()).toBe(401);
  expect((await closed.json()).error.code).toBe('ACCESS_REQUIRED');

  await page.goto('/dashboard');
  await expect(page).toHaveURL(`${A}/staging-access`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Staging access');
  const card = page.locator('form.card');
  await expect(card).toContainText(
    'access-restricted SYNODOS staging environment for invited testers',
  );
  await expect(card).toContainText('not the public SYNODOS service');
  await expect(card).toContainText('not your SYNODOS password');
  await expect(card).toContainText('does not create a SYNODOS account');
  await expect(card).toContainText('synthetic');
  await expect(card).toContainText('paper only');
  await expect(card).not.toContainText('founder');
});

test('wrong key → denied; right key → embedded counter consulted, Secure __Host- cookie, then normal SYNODOS sign-up and API use', async ({
  page,
  context,
}) => {
  const responses: { url: string; headers: string; body: string }[] = [];
  page.on('response', async (r) => {
    let body = '';
    try {
      body = (await r.body()).toString('utf8');
    } catch {
      body = '';
    }
    responses.push({ url: r.url(), headers: JSON.stringify(r.headers()), body });
  });
  await context.setExtraHTTPHeaders({ 'x-e2e-client-ip': '198.51.100.21' });

  await page.goto('/staging-access');
  await page.getByLabel('Staging access key').fill('not-the-staging-key');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(`${A}/staging-access?e=denied`);
  await expect(page.locator('.notice-error')).toHaveText('Access was not granted.');
  expect((await context.cookies()).find((c) => c.name === COOKIE)).toBeUndefined();

  await page.getByLabel('Staging access key').fill(KEY);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(`${A}/login`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to SYNODOS');

  const access = (await context.cookies()).find((c) => c.name === COOKIE);
  expect(access).toBeDefined();
  expect(access!.httpOnly).toBe(true);
  expect(access!.secure).toBe(true);
  expect(access!.sameSite).toBe('Strict');
  expect(access!.path).toBe('/');
  expect(access!.domain).toBe('localhost'); // host-only (__Host-: no Domain attribute)
  const now = Math.floor(Date.now() / 1000);
  expect(access!.expires).toBeGreaterThan(now + 11 * 3600);
  expect(access!.expires).toBeLessThanOrEqual(now + 12 * 3600 + 5);
  expect(access!.value).not.toContain(KEY);

  // The gate is not an identity: a SYNODOS account is still required, and it works normally.
  const email = `embedded-staging-${Date.now()}@example.com`;
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel(/^Password/).fill('embedded staging passphrase 42');
  await page.getByLabel('Confirm password').fill('embedded staging passphrase 42');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await page.goto('/markets');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // Application API calls (through the same-origin proxy into the in-process API) after the gate.
  const session = await page.request.get('/api/auth/session');
  expect(session.status()).toBe(200);
  expect((await session.json()).user.email).toBe(email);
  const markets = await page.request.get('/api/markets');
  expect(markets.status()).toBe(200);
  // Session cookie in staging: Secure __Host- prefix (COOKIE_SECURE defaults to true when deployed).
  const sessionCookie = (await context.cookies()).find((c) => c.name === '__Host-synodos_session');
  expect(sessionCookie?.secure).toBe(true);
  expect(sessionCookie?.httpOnly).toBe(true);

  // The key never appears in any URL, browser storage, response header or response body.
  for (const r of responses) {
    expect(r.url, r.url).not.toContain(KEY);
    expect(r.headers, r.url).not.toContain(KEY);
    expect(r.body, r.url).not.toContain(KEY);
  }
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(storage).not.toContain(KEY);
  expect(await page.content()).not.toContain(KEY);
});

test('the browser cannot reach the internal counter route, even with access', async ({
  context,
}) => {
  await context.setExtraHTTPHeaders({ 'x-e2e-client-ip': '198.51.100.22' });
  const granted = await submit(context.request, A, KEY, '198.51.100.22');
  expect(granted.headers()['location']).toBe('/login');
  for (const path of ['/api/internal/staging-gate/attempt', '/api/Internal/staging-gate/attempt']) {
    const res = await context.request.post(path, {
      headers: { 'x-synodos-csrf': '1', origin: A },
      data: {},
    });
    expect(res.status(), path).toBe(404);
  }
});

test('the shared counter is authoritative across two independent embedded instances', async () => {
  // Alternate A/B for one client. Each instance's in-memory layer sees at most 4 attempts (it would
  // allow 5), so only the shared PostgreSQL counter can stop the 6th.
  const ip = '198.51.100.23';
  const locations: string[] = [];
  for (const origin of [A, B, A, B, A, B, A]) {
    const res = await submit(api, origin, `wrong-${locations.length}`, ip);
    expect(res.status()).toBe(303);
    locations.push(res.headers()['location']!);
  }
  expect(locations).toEqual([
    ...Array(5).fill('/staging-access?e=denied'),
    '/staging-access?e=limited',
    '/staging-access?e=limited',
  ]);
  // Once limited, even the correct key is refused, on either instance, and no cookie is issued.
  for (const origin of [B, A]) {
    const res = await submit(api, origin, KEY, ip);
    expect(res.headers()['location']).toBe('/staging-access?e=limited');
    expect(Number(res.headers()['retry-after'])).toBeGreaterThan(0);
    expect(res.headers()['set-cookie']).toBeUndefined();
  }
  // A different client is unaffected (per-client bucket), on the other instance.
  const other = await submit(api, B, KEY, '198.51.100.24');
  expect(other.headers()['location']).toBe('/login');
  expect(other.headers()['set-cookie']).toContain(`${COOKIE}=`);
});

test('fail closed: when the counter cannot be written, the correct key is refused and no cookie is issued', async () => {
  // Real database failure for the runtime role: it loses its privileges on the counter table.
  adminSql('REVOKE ALL ON rate_limit_slots FROM synodos_app');
  try {
    for (const origin of [A, B]) {
      const res = await submit(api, origin, KEY, '198.51.100.25');
      expect(res.status()).toBe(303);
      expect(res.headers()['location']).toBe('/staging-access?e=unavailable');
      expect(res.headers()['set-cookie']).toBeUndefined();
    }
  } finally {
    // Restore exactly the migrated grants (the same function the restore procedure uses).
    adminSql('SELECT apply_app_grants()');
  }
  const recovered = await submit(api, A, KEY, '198.51.100.25');
  expect(recovered.headers()['location']).toBe('/login');
  expect(recovered.headers()['set-cookie']).toContain(`${COOKIE}=`);
});

test('global lockout: the cap holds for new clients, alerts once, and only an audited operator reset lifts it', async () => {
  // Earlier tests used part of the 20-per-window global budget. Spend the rest from fresh clients.
  let n = 0;
  let location = '';
  while (n < 25) {
    n += 1;
    const res = await submit(api, n % 2 ? A : B, `wrong-global-${n}`, `198.51.101.${n}`);
    location = res.headers()['location']!;
    if (location === '/staging-access?e=limited') break;
  }
  expect(location).toBe('/staging-access?e=limited');
  // A brand-new client with the correct key is refused too: that is the operational cost of the cap.
  const blocked = await submit(api, A, KEY, '198.51.101.200');
  expect(blocked.headers()['location']).toBe('/staging-access?e=limited');
  expect(blocked.headers()['set-cookie']).toBeUndefined();

  // Operator reset: the real CLI, run with the staging configuration and the RUNTIME role (no HTTP route).
  const out = execFileSync('node', [`${API_DIR}/dist/admin/stagingGateResetCli.js`], {
    encoding: 'utf8',
    env: { ...stagingCliEnv(), PATH: process.env.PATH ?? '', NODE_ENV: 'production' },
  });
  expect(out).toMatch(/staging gate counters reset \(\d+ live window\(s\) ended\)/);
  const correlation = /audit correlation id: ([0-9a-f-]{36})/.exec(out)?.[1];
  expect(correlation).toBeDefined();
  // Exactly one audit event, committed with the reset, system-recorded and operator-initiated.
  const audited = adminSql(
    `SELECT actor_type || '|' || coalesce(actor_id::text, 'null') || '|' ||
            (metadata->>'attribution') || '|' || (metadata->>'databaseRole')
       FROM audit_events WHERE correlation_id = '${correlation}'`,
  );
  expect(audited).toBe(
    'SYSTEM|null|operator-initiated; not individually authenticated|synodos_app',
  );
  expect(
    adminSql(
      "SELECT count(*) FROM audit_events WHERE action = 'staging_gate.attempts_reset_by_operator'",
    ),
  ).toBe('1');

  // The same CLI refuses a non-staging environment before touching the database.
  const refused = spawnSync('node', [`${API_DIR}/dist/admin/stagingGateResetCli.js`], {
    encoding: 'utf8',
    env: {
      ...stagingCliEnv(),
      APP_ENV: 'production',
      PATH: process.env.PATH ?? '',
      NODE_ENV: 'production',
    },
  });
  expect(refused.status).toBe(3);
  expect(refused.stderr).toContain('staging-only');

  const after = await submit(api, B, KEY, '198.51.101.201');
  expect(after.headers()['location']).toBe('/login');
  expect(after.headers()['set-cookie']).toContain(`${COOKIE}=`);

  // The alert is logged exactly once for the window, by whichever instance saw the 21st attempt.
  const alerts = readdirSync(LOG_DIR)
    .filter((f) => f.endsWith('.log'))
    .map(
      (f) =>
        readFileSync(`${LOG_DIR}/${f}`, 'utf8').split('staging_gate.global_limit_reached').length -
        1,
    )
    .reduce((a, b) => a + b, 0);
  expect(alerts).toBe(1);
});

test('the access key never appears in either instance’s server output', async () => {
  const logs = readdirSync(LOG_DIR).filter((f) => f.endsWith('.log'));
  expect(logs.sort()).toEqual(['instance-A.log', 'instance-B.log']);
  let total = 0;
  for (const f of logs) {
    const text = readFileSync(`${LOG_DIR}/${f}`, 'utf8');
    total += text.length;
    expect(text, f).not.toContain(KEY);
    expect(text, f).not.toContain(CONFIG.proxySecret);
    expect(text, f).not.toContain(CONFIG.cronSecret);
  }
  // The logs are not empty: the embedded API logged the counter route at info level.
  expect(total).toBeGreaterThan(0);
  const a = readFileSync(`${LOG_DIR}/instance-A.log`, 'utf8');
  expect(a).toContain('/internal/staging-gate/attempt');
});
