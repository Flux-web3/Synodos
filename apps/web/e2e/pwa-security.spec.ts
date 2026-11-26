import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { sql } from './fixtures';

/**
 * Build 4 Workstream F — PWA/offline security regression. Runs against the PWA-ACTIVATED test server
 * (PWA_ENABLED=true; production default is off, see docs/pwa.md). Complements build3.spec.ts journeys
 * 10–16 (static-only cache, offline page, sign-out clearing, two accounts) with: sign-in clearing, several
 * tabs, Back after sign-out, worker upgrade and retirement of the old cache, an interrupted update, client-
 * state manipulation while offline, and proof that nothing is queued or replayed.
 */

const PASSWORD = 'correct horse battery staple';
const email = () => `e2e-pwa-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;

async function register(page: Page, address = email()): Promise<string> {
  await page.goto('/register');
  await page.getByLabel('Email').fill(address);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return address;
}
async function fresh(browser: Browser): Promise<{ c: BrowserContext; page: Page }> {
  const c = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  return { c, page: await c.newPage() };
}
async function swControlled(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(async () => {
    await page.reload();
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  }).toPass({ timeout: 20_000 });
}
const cacheNames = (page: Page) => page.evaluate(() => caches.keys());
const cachedPaths = (page: Page) =>
  page.evaluate(async () => {
    const out: string[] = [];
    for (const k of await caches.keys())
      for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
async function openMckSignal(page: Page) {
  await expect(async () => {
    await page.goto('/signals');
    await page.getByRole('tab', { name: 'Entry triggered' }).click();
    await page.getByRole('searchbox', { name: 'Search' }).fill('MCK');
    await expect(
      page
        .getByTestId('signal-card')
        .filter({ hasText: /MCK index ≥ 1,550\.00/ })
        .filter({ hasText: 'Probability / value' })
        .first(),
    ).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 45_000 });
  await page
    .getByTestId('signal-card')
    .filter({ hasText: /MCK index ≥ 1,550\.00/ })
    .filter({ hasText: 'Probability / value' })
    .first()
    .getByRole('link', { name: /MCK index/ })
    .click();
  await expect(page).toHaveURL(/\/signals\/[0-9a-f-]{36}$/);
}
const paperReports = async (address: string) =>
  Number(
    (
      await sql<{ n: string }>(
        `SELECT count(*) AS n FROM trade_reports r JOIN users u ON u.id = r.user_id WHERE u.email_normalized = lower($1)`,
        [address],
      )
    )[0]!.n,
  );

test('signing IN also clears client caches left on the device', async ({ browser }) => {
  const { c, page } = await fresh(browser);
  const a = await register(page);
  await swControlled(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.evaluate(async () => {
    await (await caches.open('left-behind')).put('/private-looking', new Response('x'));
  });
  await page.getByLabel('Email').fill(a);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(await cacheNames(page)).not.toContain('left-behind');
  await c.close();
});

test('several tabs: signing out in one ends the session in all, and no tab keeps account data', async ({
  browser,
}) => {
  const { c, page: a } = await fresh(browser);
  const address = await register(a);
  await swControlled(a);
  const b = await c.newPage();
  await b.goto('/portfolio');
  await expect(b.getByTestId('current-user')).toContainText(address);
  await a.getByRole('button', { name: 'Sign out' }).click();
  await expect(a).toHaveURL(/\/login/);
  // Tab B's session is gone server-side: any navigation or reload lands on sign-in.
  await b.reload();
  await expect(b).toHaveURL(/\/login/);
  await expect(b.getByTestId('current-user')).toHaveCount(0);
  // And offline, tab B gets the static offline page — never a cached account page.
  await c.setOffline(true);
  await b.goto('/portfolio').catch(() => undefined);
  await expect(b.getByTestId('offline-page')).toBeVisible();
  await expect(b.getByText(address)).toHaveCount(0);
  await c.setOffline(false);
  for (const p of await cachedPaths(b)) expect(p).not.toMatch(/^\/(api|portfolio|dashboard)/);
  await c.close();
});

test('Back after sign-out does not show the previous account (back/forward cache)', async ({
  browser,
}) => {
  const { c, page } = await fresh(browser);
  const address = await register(page);
  await page.goto('/portfolio');
  await expect(page.getByTestId('current-user')).toContainText(address);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goBack();
  // Whatever the browser restores, the signed-out user must end on sign-in with no account details shown.
  await expect(page).toHaveURL(/\/login/, { timeout: 10_000 });
  await expect(page.getByText(address)).toHaveCount(0);
  await c.close();
});

test('upgrade: a new worker version takes over and deletes the old cache; still static-only', async ({
  browser,
}) => {
  const { c, page } = await fresh(browser);
  await register(page);
  await swControlled(page);
  expect(await cacheNames(page)).toContain('synodos-static-v1');
  const original = await (await page.request.get('/sw.js')).text();
  const v2 = original.replace(
    "const VERSION = 'synodos-static-v1';",
    "const VERSION = 'synodos-static-v2';",
  );
  expect(v2).not.toBe(original);
  await c.route('**/sw.js', (r) =>
    r.fulfill({ status: 200, contentType: 'text/javascript', body: v2 }),
  );
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());
  await expect(async () => {
    const names = await cacheNames(page);
    expect(names).toContain('synodos-static-v2');
    expect(names).not.toContain('synodos-static-v1');
  }).toPass({ timeout: 20_000 });
  await page.goto('/signals');
  await page.waitForLoadState('networkidle');
  for (const p of await cachedPaths(page))
    expect(p).toMatch(/^\/(_next\/static\/|icons\/|offline\.(html|css)$|manifest\.webmanifest$)/);
  await c.unroute('**/sw.js');
  await c.close();
});

test('interrupted update (server error, then a dropped connection) keeps the working worker and its cache', async ({
  browser,
}) => {
  const { c, page } = await fresh(browser);
  await register(page);
  await swControlled(page);
  const before = await page.evaluate(
    async () => (await navigator.serviceWorker.getRegistration())!.active!.scriptURL,
  );
  for (const fail of ['500', 'abort'] as const) {
    await c.route('**/sw.js', (r) =>
      fail === '500' ? r.fulfill({ status: 500, body: 'boom' }) : r.abort('connectionreset'),
    );
    const outcome = await page.evaluate(async () => {
      try {
        await (await navigator.serviceWorker.getRegistration())!.update();
        return 'updated';
      } catch {
        return 'rejected';
      }
    });
    expect(outcome).toBe('rejected');
    await c.unroute('**/sw.js');
  }
  const after = await page.evaluate(async () => {
    const r = (await navigator.serviceWorker.getRegistration())!;
    return {
      active: r.active?.scriptURL,
      waiting: Boolean(r.waiting),
      installing: Boolean(r.installing),
    };
  });
  expect(after).toEqual({ active: before, waiting: false, installing: false });
  expect(await cacheNames(page)).toContain('synodos-static-v1');
  // The app still works and offline navigation still has its page.
  await c.setOffline(true);
  await page.goto('/dashboard').catch(() => undefined);
  await expect(page.getByTestId('offline-page')).toBeVisible();
  await c.setOffline(false);
  await c.close();
});

test('client-state manipulation offline cannot create, queue or replay a paper action', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { c, page } = await fresh(browser);
  const address = await register(page);
  await swControlled(page);
  await openMckSignal(page);
  const entry = page.getByTestId('paper-entry-mock');
  await entry.getByRole('checkbox').check();
  const posts: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && posts.push(`${r.method()} ${r.url()}`));

  // 1. Offline, the button is disabled; force it enabled in the DOM and click: the api() guard refuses
  //    before any request exists.
  await c.setOffline(true);
  const open = entry.getByRole('button', { name: 'Open paper position' });
  await expect(open).toBeDisabled();
  await open.evaluate((b) => b.removeAttribute('disabled'));
  await open.click({ force: true });
  await page.waitForTimeout(500);
  expect(posts.filter((p) => /paper/.test(p))).toEqual([]);

  // 2. Lie about connectivity (navigator.onLine = true) while the network is down: the request fails at
  //    the network, an error is shown, and nothing is stored for later.
  await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { get: () => true }));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(open).toBeEnabled();
  await open.click();
  await expect(entry.getByRole('alert')).toBeVisible();

  // 3. Back online: nothing replays, nothing was queued, and the server has no paper position.
  await c.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(1500);
  const paperPosts = posts.filter((p) => /paper/.test(p));
  expect(paperPosts.length).toBeLessThanOrEqual(1); // the single failed attempt from step 2, never repeated
  expect(await paperReports(address)).toBe(0);
  const queued = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sync = (reg as unknown as { sync?: { getTags(): Promise<string[]> } })?.sync;
    const periodic = (reg as unknown as { periodicSync?: { getTags(): Promise<string[]> } })
      ?.periodicSync;
    return {
      sync: sync ? await sync.getTags() : [],
      periodic: periodic ? await periodic.getTags().catch(() => []) : [],
      idb: (await indexedDB.databases?.())?.map((d) => d.name) ?? [],
      storage: Object.keys(localStorage).filter((k) => /paper|order|queue/i.test(k)),
    };
  });
  expect(queued).toEqual({ sync: [], periodic: [], idb: [], storage: [] });
  await c.close();
});
