import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { E2E_CRON_SECRET, E2E_STAGING_ACCESS_SECRET as SECRET } from '../playwright.config';
import { explicitDatabase } from '../../../scripts/db/explicit-database.mjs';

// Runs against the staging-mode web tier (APP_ENV=staging on the web only; see playwright.config.ts).
const GATED = 'http://localhost:3101';
const OPEN = 'http://localhost:3100';
const COOKIE = '__Host-synodos_staging_access';
const ADMIN_DB = explicitDatabase('E2E_ADMIN_DATABASE_URL', '_e2e');

test.use({ baseURL: GATED });

/** Same token format the server issues (apps/web/src/lib/stagingGate.ts), signed with `key`. */
function token(key: string, exp: number): string {
  const nonce = randomBytes(16).toString('base64url');
  const mac = createHmac('sha256', key)
    .update(`synodos-staging-access|v1|${exp}|${nonce}`)
    .digest('base64url');
  return `v1.${exp}.${nonce}.${mac}`;
}
const now = () => Math.floor(Date.now() / 1000);

async function grantedCookie(request: APIRequestContext, ip: string): Promise<string> {
  const res = await request.post('/staging-access/session', {
    form: { secret: SECRET },
    headers: { origin: GATED, 'x-forwarded-for': ip },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(303);
  expect(res.headers()['location']).toBe('/login');
  const setCookie = res.headers()['set-cookie'] ?? '';
  return setCookie.split(';')[0]!;
}

test('without access, every page — including sign-in, registration and reset — redirects to the access page', async ({
  request,
}) => {
  for (const path of [
    '/',
    '/dashboard',
    '/markets',
    '/login',
    '/register',
    '/forgot-password',
    '/reset-password',
    '/does-not-exist',
  ]) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(303);
    expect(new URL(res.headers()['location']!, GATED).pathname, path).toBe('/staging-access');
    expect(new URL(res.headers()['location']!, GATED).search, path).toBe(''); // no route or config detail
  }
  // Router prefetches are gated too (they used to bypass the middleware entirely).
  const prefetch = await request.get('/dashboard', {
    maxRedirects: 0,
    headers: { 'next-router-prefetch': '1', rsc: '1' },
  });
  expect(prefetch.status()).toBe(303);
});

test('without access, the API is closed: same generic 401 for every route, and registration creates nothing', async ({
  request,
}) => {
  const email = `blocked-${Date.now()}@example.com`;
  const attempts = [
    request.get('/api/auth/session'),
    request.get('/api/health'),
    request.get('/api/does-not-exist'),
    request.post('/api/auth/register', {
      headers: { 'x-synodos-csrf': '1', origin: GATED },
      data: { email, password: 'a long enough passphrase 1' },
    }),
  ];
  for (const res of await Promise.all(attempts)) {
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: 'ACCESS_REQUIRED', message: 'Access required' },
    });
  }
  const users = execFileSync('psql', [
    ADMIN_DB,
    '-XAtc',
    `SELECT count(*) FROM users WHERE email_normalized = '${email.toLowerCase()}'`,
  ])
    .toString()
    .trim();
  expect(users).toBe('0');
});

test('the readiness probe is the only open endpoint and reveals nothing but up/down', async ({
  request,
}) => {
  const res = await request.get('/api/health/ready');
  expect(res.status()).toBe(200);
  expect(await res.text()).toBe('{"status":"ready"}');
});

test('a valid access session lets normal SYNODOS registration, sign-in and the app work', async ({
  page,
  context,
}) => {
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': '203.0.113.150' });
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/staging-access$/);
  await page.getByLabel('Staging access key').fill('definitely not the key');
  await page.getByRole('button', { name: 'Continue' }).click();
  // Next.js adds an empty alert of its own to every page.
  await expect(page.getByRole('alert').filter({ hasText: 'Access was not granted' })).toBeVisible();
  await page.getByLabel('Staging access key').fill(SECRET);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/login$/);

  const access = (await context.cookies()).find((c) => c.name === COOKIE)!;
  expect(access).toBeDefined();
  expect(access.httpOnly).toBe(true);
  expect(access.secure).toBe(true);
  expect(access.sameSite).toBe('Strict');
  expect(access.path).toBe('/');
  expect(access.expires).toBeGreaterThan(now() + 11 * 3600);
  expect(access.expires).toBeLessThanOrEqual(now() + 12 * 3600 + 5);

  // Normal SYNODOS authentication behind the gate (the gate is not an identity).
  const email = `gated-${Date.now()}@example.com`;
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel(/^Password/).fill('gated staging passphrase 42');
  await page.getByLabel('Confirm password').fill('gated staging passphrase 42');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await page.goto('/markets');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('invalid, expired, tampered and foreign access cookies are rejected', async ({ request }) => {
  const valid = await grantedCookie(request, '203.0.113.151');
  const ok = await request.get('/api/auth/session', { headers: { cookie: valid } });
  expect(ok.status()).toBe(401);
  expect((await ok.json()).error.code).toBe('UNAUTHENTICATED'); // past the gate, no SYNODOS session yet

  const value = valid.split('=')[1]!;
  const [v, exp, nonce, mac] = value.split('.');
  const bad = [
    'garbage',
    // Tampered MAC: always changes the first character (replacing the tail with a constant was a
    // no-op whenever the MAC already ended in that constant, which made this case flaky).
    `${v}.${exp}.${nonce}.${mac![0] === 'A' ? 'B' : 'A'}${mac!.slice(1)}`,
    `${v}.${Number(exp) + 3600}.${nonce}.${mac}`, // extended expiry without re-signing
    token(SECRET, now() - 1), // expired, correctly signed
    token(SECRET, now() + 30 * 24 * 3600), // longer-lived than the server ever issues
    token('a-different-key-entirely-0123456789abcdefghijkl', now() + 3600), // wrong key
  ];
  for (const b of bad) {
    const res = await request.get('/api/auth/session', { headers: { cookie: `${COOKIE}=${b}` } });
    expect(res.status(), b).toBe(401);
    expect((await res.json()).error.code, b).toBe('ACCESS_REQUIRED');
    const page = await request.get('/dashboard', {
      headers: { cookie: `${COOKIE}=${b}` },
      maxRedirects: 0,
    });
    expect(page.status()).toBe(303);
    expect(page.headers()['set-cookie'] ?? '').toContain(`${COOKIE}=;`); // the bad cookie is cleared
  }
});

test('access attempts are rate limited and cross-site posts are refused', async ({ request }) => {
  const ip = '203.0.113.152';
  const attempt = (secret: string, origin = GATED) =>
    request.post('/staging-access/session', {
      form: { secret },
      headers: { origin, 'x-forwarded-for': ip },
      maxRedirects: 0,
    });
  for (let i = 0; i < 5; i += 1) {
    const res = await attempt(`wrong-${i}`);
    expect(res.status()).toBe(303);
    expect(res.headers()['location']).toBe('/staging-access?e=denied');
  }
  const limited = await attempt(SECRET); // even the right key is refused once limited
  expect(limited.headers()['location']).toBe('/staging-access?e=limited');
  expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);
  expect(limited.headers()['set-cookie']).toBeUndefined();

  const crossSite = await attempt(SECRET, 'https://evil.example');
  expect(crossSite.status()).toBe(403);
  expect(crossSite.headers()['set-cookie']).toBeUndefined();
  // A null Origin is accepted only with the browser's same-origin Fetch Metadata.
  for (const site of ['cross-site', 'same-site', 'none']) {
    const res = await request.post('/staging-access/session', {
      form: { secret: SECRET },
      headers: { origin: 'null', 'sec-fetch-site': site, 'x-forwarded-for': '203.0.113.154' },
      maxRedirects: 0,
    });
    expect(res.status(), site).toBe(403);
  }
});

test('the access secret never reaches the browser bundle, pages, redirects, errors or audit data', async ({
  request,
}) => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(fileURLToPath(new URL('../.next/static', import.meta.url)));
  expect(files.length).toBeGreaterThan(0);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    expect(text.includes(SECRET), f).toBe(false);
    expect(text.includes('STAGING_ACCESS_SECRET'), f).toBe(false);
  }
  const bodies = await Promise.all([
    request.get('/staging-access').then((r) => r.text()),
    request.get('/staging-access?e=denied').then((r) => r.text()),
    request.get('/api/auth/session').then((r) => r.text()),
    request
      .post('/staging-access/session', {
        form: { secret: 'wrong' },
        headers: { origin: GATED, 'x-forwarded-for': '203.0.113.153' },
        maxRedirects: 0,
      })
      .then((r) => JSON.stringify(r.headers()) + r.status()),
  ]);
  for (const b of bodies) expect(b.includes(SECRET)).toBe(false);
  const audit = execFileSync('psql', [
    ADMIN_DB,
    '-XAtc',
    `SELECT count(*) FROM audit_events WHERE coalesce(metadata::text, '') LIKE '%${SECRET}%'`,
  ])
    .toString()
    .trim();
  expect(audit).toBe('0');
});

test('local development and CI are unaffected: no gate and no access page outside staging', async ({
  request,
}) => {
  const login = await request.get(`${OPEN}/login`);
  expect(login.status()).toBe(200);
  const accessPage = await request.get(`${OPEN}/staging-access`);
  expect(accessPage.status()).toBe(404);
  const post = await request.post(`${OPEN}/staging-access/session`, {
    form: { secret: SECRET },
    headers: { origin: OPEN },
    maxRedirects: 0,
  });
  expect(post.status()).toBe(404);
});

test('the scheduled reconciliation trigger passes the gate only with the API bearer secret', async ({
  request,
}) => {
  const call = (auth?: string) =>
    request.get('/api/internal/reconcile', { headers: auth ? { authorization: auth } : {} });
  for (const auth of [undefined, 'Bearer wrong', `Bearer ${SECRET}`]) {
    const res = await call(auth);
    expect(res.status()).toBe(401);
    expect((await res.json()).error.code).toBe('UNAUTHENTICATED'); // refused by the API, not leaked through
  }
  const ok = await call(`Bearer ${E2E_CRON_SECRET}`);
  expect(ok.status()).toBe(200);
  expect(Object.keys(await ok.json()).sort()).toEqual(['expired', 'failed', 'leftForManualReview']);
  // Without CRON_SECRET configured (the open stack) the route does not exist at all.
  expect((await request.get(`${OPEN}/api/internal/reconcile`)).status()).toBe(404);
});

test('internal API routes are not reachable from a browser, even with access', async ({
  request,
}) => {
  const cookie = await grantedCookie(request, '203.0.113.153');
  for (const path of ['/api/internal/staging-gate/attempt', '/api/Internal/staging-gate/attempt']) {
    const res = await request.post(path, {
      headers: { cookie, 'x-synodos-csrf': '1', origin: GATED },
      data: {},
    });
    expect(res.status(), path).toBe(404);
  }
});

test('the installable app is not activated by default: no manifest link, PWA files are absent', async ({
  request,
}) => {
  const cookie = await grantedCookie(request, '203.0.113.77');
  for (const path of ['/sw.js', '/manifest.webmanifest', '/offline.html'])
    expect((await request.get(path, { headers: { cookie } })).status(), path).toBe(404);
  const html = await (await request.get('/login', { headers: { cookie } })).text();
  expect(html).not.toContain('rel="manifest"');
  expect(html).toContain('data-pwa="off"');
});

test('kill switch: with the PWA not activated, a worker left by an earlier activated build is retired', async ({
  page,
  context,
}) => {
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': '203.0.113.151' });
  await page.goto('/dashboard');
  await page.getByLabel('Staging access key').fill(SECRET);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/login$/);
  // Simulate a previously activated deployment: serve an old worker script and register it by hand.
  await context.route('**/sw.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: "self.addEventListener('install', () => caches.open('synodos-static-v0'));",
    }),
  );
  const registered = await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await (await caches.open('synodos-static-v0')).put('/x', new Response('old'));
    return (await navigator.serviceWorker.getRegistrations()).length;
  });
  expect(registered).toBe(1);
  await page.reload(); // the layout (PWA off) retires it
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
    )
    .toBe(0);
  // Retirement unregisters the worker first and deletes its caches afterwards (retireServiceWorkers).
  await expect.poll(() => page.evaluate(() => caches.keys())).not.toContain('synodos-static-v0');
});
