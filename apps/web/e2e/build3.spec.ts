import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { showTriggeredSignal, signalLink } from './fixtures';

// Build 3 journeys: discovery, cursor paging, deep links, alerts, evaluation workspace and the
// installable PWA (manifest, conservative service worker, offline behaviour, cache hygiene), at phone,
// tablet and desktop sizes. All data is SYNTHETIC; all trading is PAPER.

const PASSWORD = 'correct horse battery staple';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const TABLET = { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const email = () => `e2e-b3-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;

async function register(page: Page, address = email()): Promise<string> {
  await page.goto('/register');
  await page.getByLabel('Email').fill(address);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return address;
}
async function login(page: Page, address: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(address);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
async function ctx(browser: Browser, opts: object): Promise<{ c: BrowserContext; page: Page }> {
  const c = await browser.newContext(opts);
  return { c, page: await c.newPage() };
}
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Wait until the service worker controls the page (registration happens on first load). */
async function swControlled(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(async () => {
    await page.reload();
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  }).toPass({ timeout: 20_000 });
}
const cachedUrls = (page: Page) =>
  page.evaluate(async () => {
    const out: string[] = [];
    for (const k of await caches.keys())
      for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
async function catalogUntilLoaded(page: Page, path = '/discover', search?: string) {
  await expect(async () => {
    await page.goto(path);
    if (search) await page.getByTestId('discover-search').fill(search);
    await expect(page.locator('.catalog-item').first()).toBeVisible({ timeout: 3_000 });
    if (search)
      await expect(page.locator('.catalog-item').filter({ hasText: search }).first()).toBeVisible({
        timeout: 3_000,
      });
  }).toPass({ timeout: 45_000 });
}

test.describe('discovery', () => {
  test('1 catalogue filters by category and debounced search (desktop)', async ({ browser }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await catalogUntilLoaded(page);
    await page.getByLabel('Category').selectOption('Sports');
    await expect(async () => {
      const cats = await page.locator('.catalog-item .small.muted').allTextContents();
      expect(cats.length).toBeGreaterThan(0);
      for (const t of cats.filter((x) => /·/.test(x))) expect(t).toMatch(/^Sports/);
    }).toPass({ timeout: 10_000 });
    await page.getByLabel('Category').selectOption('');
    const requests: string[] = [];
    page.on('request', (r) => r.url().includes('/api/propositions?') && requests.push(r.url()));
    await page.getByTestId('discover-search').pressSequentially('MCK', { delay: 30 });
    await expect(page.locator('.catalog-item').filter({ hasText: /MCK/ }).first()).toBeVisible();
    // One request for the pause in typing, not one per keystroke.
    expect(requests.filter((u) => u.includes('q=')).length).toBeLessThanOrEqual(2);
    await c.close();
  });

  test('2 infinite scroll appends pages without duplicates (desktop)', async ({ browser }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await catalogUntilLoaded(page);
    await page.getByLabel('Status').selectOption('ALL');
    await expect(page.locator('.catalog-item')).toHaveCount(20);
    await page.getByTestId('load-more').scrollIntoViewIfNeeded();
    await expect(async () =>
      expect(await page.locator('.catalog-item').count()).toBeGreaterThan(20),
    ).toPass({ timeout: 10_000 });
    const ids = await page
      .locator('.catalog-item')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(new Set(ids).size).toBe(ids.length);
    await c.close();
  });

  test('3 proposition detail: venue comparison, expiry and underlying context (tablet)', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, TABLET);
    await register(page);
    await catalogUntilLoaded(page, '/discover?x=1');
    await page.goto('/discover/prop-mck-gte-1550-2027-03-31');
    await expect(page.getByRole('heading', { name: 'Venue comparison' })).toBeVisible();
    await expect(page.getByTestId('listing-mock')).toContainText('EXACT');
    await expect(page.getByTestId('listing-mock_alt')).toContainText('EQUIVALENT');
    await expect(page.getByRole('heading', { name: 'Expiry and resolution' })).toBeVisible();
    await expect(page.getByText('Not resolved')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Underlying market context' })).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    await c.close();
  });

  test('4 watch from discovery, see it on the watchlist, unwatch (desktop)', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await page.goto('/watchlist');
    await expect(page.getByText('You are not watching anything yet.')).toBeVisible();
    await catalogUntilLoaded(page, '/discover', 'MCK');
    const item = page.getByTestId('proposition-prop-mck-lt-1300-2027-03-31');
    // A change that was not saved is said, and the button keeps showing what is stored.
    await page.route('**/api/watchlist/**', (route) => route.abort());
    await item.getByRole('button', { name: '☆ Watch' }).click();
    await expect(item.getByRole('alert')).toContainText('The watchlist was not changed');
    await expect(item.getByRole('button', { name: '☆ Watch' })).toBeEnabled();
    await page.unroute('**/api/watchlist/**');
    await item.getByRole('button', { name: '☆ Watch' }).click();
    await expect(item.getByRole('button', { name: '★ Watching' })).toBeVisible();
    await expect(item.getByRole('alert')).toHaveCount(0);
    await page.goto('/watchlist');
    const w = page.getByTestId('proposition-prop-mck-lt-1300-2027-03-31');
    await expect(w).toContainText('RELATED');
    await expect(w).toContainText('EXACT');
    await w.getByRole('button', { name: '★ Watching' }).click();
    await page.reload();
    await expect(page.getByText('You are not watching anything yet.')).toBeVisible();
    await c.close();
  });
});

test.describe('signals and alerts', () => {
  test('5 signal history pages with load more and no duplicates (desktop)', async ({ browser }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await expect(async () => {
      await page.goto('/signals');
      await page.getByRole('tab', { name: 'History' }).click();
      await expect(page.getByTestId('signal-card').first()).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 45_000 });
    const before = await page.getByTestId('signal-card').count();
    const more = page.getByTestId('load-more').getByRole('button', { name: 'Load more' });
    if (await more.isVisible()) {
      await more.click();
      await expect(async () =>
        expect(await page.getByTestId('signal-card').count()).toBeGreaterThan(before),
      ).toPass();
    }
    const hrefs = await page
      .getByTestId('signal-card')
      .evaluateAll((els) => els.map((e) => e.querySelector('a')?.getAttribute('href')));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    await c.close();
  });

  test('6 deep link to an older version explains that the signal changed (desktop)', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await expect(async () => {
      await page.goto('/signals');
      await page.getByRole('tab', { name: 'All current' }).click();
      await expect(page.getByTestId('signal-card').first()).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 45_000 });
    const href = (await page
      .getByTestId('signal-card')
      .first()
      .locator('a')
      .first()
      .getAttribute('href'))!;
    const id = href.split('/')[2]!.split('?')[0]!;
    // Stub a newer current version so the old-version link path is exercised deterministically.
    await page.route(`**/api/signals/${id}`, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.signal.current_version = body.signal.current_version + 1;
      body.versions = [
        { ...body.versions[0], version: body.signal.current_version },
        ...body.versions,
      ];
      await route.fulfill({ response: res, json: body });
    });
    await page.goto(`/signals/${id}?v=1`);
    await expect(page.getByTestId('version-banner')).toContainText('This signal has changed since');
    await page.unroute(`**/api/signals/${id}`);
    await page.goto(`/signals/${id}`);
    await expect(page.getByTestId('version-banner')).toHaveCount(0);
    await c.close();
  });

  test('7 quiet hours and browser permission state persist (phone)', async ({ browser }) => {
    const { c, page } = await ctx(browser, PHONE);
    await register(page);
    await page.goto('/alerts');
    await page.getByTestId('alerts-enabled').check();
    await page.getByTestId('quiet-enabled').check();
    await page.getByTestId('quiet-start').fill('21:30');
    await page.getByTestId('quiet-end').fill('06:45');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('quiet-start')).toHaveValue('21:30');
    await expect(page.getByTestId('quiet-end')).toHaveValue('06:45');
    await expect(page.getByTestId('browser-permission')).toContainText(
      /blocked|not allowed yet|not supported|allowed/,
    );
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    await c.close();
  });

  test('8 inbox flags expired and superseded alerts and only follows safe links (desktop)', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    const sid = '00000000-0000-4000-8000-000000000001';
    const base = {
      signal_id: sid,
      kind: 'ENTRY_TRIGGERED',
      body: 'Synthetic test alert',
      created_at: new Date().toISOString(),
      expires_at: new Date().toISOString(),
      read_at: null,
      status: 'DELIVERED',
      browser_status: 'NOT_ATTEMPTED',
    };
    await page.route('**/api/alerts?limit=20', (route) =>
      route.fulfill({
        json: {
          unreadCount: 2,
          nextCursor: null,
          items: [
            {
              ...base,
              id: '00000000-0000-4000-8000-0000000000a1',
              version: 1,
              title: 'Old alert',
              link_path: `/signals/${sid}?v=1`,
              expired: true,
              superseded: true,
            },
            {
              ...base,
              id: '00000000-0000-4000-8000-0000000000a2',
              version: 2,
              title: 'Tampered alert',
              link_path: 'https://evil.example/phish',
              expired: false,
              superseded: false,
              status: 'QUIET',
            },
          ],
        },
      }),
    );
    await page.goto('/alerts');
    const items = page.getByTestId('alert-item');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0).getByTestId('alert-expired')).toBeVisible();
    await expect(items.nth(0).getByTestId('alert-superseded')).toBeVisible();
    await expect(items.nth(0).getByRole('link')).toHaveAttribute('href', `/signals/${sid}?v=1`);
    await expect(items.nth(1)).toContainText('Quiet hours');
    await expect(items.nth(1).getByRole('link')).toHaveAttribute('href', '/alerts');
    await c.close();
  });

  test('9 evaluation workspace switches segments and labels datasets (desktop)', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await page.goto('/performance');
    await expect(page.getByTestId('evaluation')).toBeVisible();
    await expect(page.getByTestId('evaluation')).toContainText('never combined');
    const req = page.waitForRequest((r) => r.url().includes('/api/performance?segment=category'));
    await page.getByTestId('segment-select').selectOption('category');
    await req;
    await expect(page.getByTestId('paper-execution')).toBeVisible();
    await expect(page.getByTestId('perf-REPLAY')).toBeVisible();
    await c.close();
  });
});

test.describe('installable app (PWA)', () => {
  test('10 manifest, icons and service-worker headers are valid', async ({ page, request }) => {
    const m = await request.get('/manifest.webmanifest');
    expect(m.status()).toBe(200);
    expect(m.headers()['content-type']).toContain('application/manifest+json');
    const manifest = await m.json();
    expect(manifest).toMatchObject({
      short_name: 'SYNODOS',
      display: 'standalone',
      start_url: '/dashboard',
      scope: '/',
    });
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
    for (const i of manifest.icons) {
      const r = await request.get(i.src);
      expect(r.status()).toBe(200);
      expect(r.headers()['content-type']).toBe('image/png');
    }
    const sw = await request.get('/sw.js');
    expect(sw.status()).toBe(200);
    expect(sw.headers()['cache-control']).toContain('no-cache');
    await page.goto('/login');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
      'href',
      '/manifest.webmanifest',
    );
    const csp = (await request.get('/login')).headers()['content-security-policy'];
    expect(csp).toContain("worker-src 'self'");
  });

  test('11 the service worker caches static assets only — never API, pages or private data', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await swControlled(page);
    for (const p of [
      '/signals',
      '/alerts',
      '/watchlist',
      '/performance',
      '/portfolio',
      '/settings',
    ])
      await page.goto(p);
    await page.waitForLoadState('networkidle');
    const urls = await cachedUrls(page);
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls)
      expect(u).toMatch(/^\/(_next\/static\/|icons\/|offline\.(html|css)$|manifest\.webmanifest$)/);
    expect(urls.some((u) => u.startsWith('/api'))).toBe(false);
    await c.close();
  });

  test('12 offline: banner, signals marked not current, paper entry disabled and never sent (desktop)', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    const signal = await showTriggeredSignal(page);
    const posts: string[] = [];
    page.on('request', (r) => r.method() !== 'GET' && posts.push(r.url()));
    await c.setOffline(true);
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    const more = page.getByTestId('load-more').getByRole('button', { name: 'Load more' });
    if (await more.count()) await expect(more).toBeDisabled(); // no paging requests while offline
    await expect(page.getByTestId('signals-not-current')).toBeVisible();
    await c.setOffline(false);
    await signalLink(page, signal).click();
    await expect(page.getByRole('heading', { name: 'Venues' })).toBeVisible();
    const entry = page.getByTestId('paper-entry-mock');
    const open = entry.getByRole('button', { name: 'Open paper position' });
    await entry.getByRole('checkbox').check(); // ready to submit while online…
    await expect(open).toBeEnabled();
    await c.setOffline(true); // …then the connection drops
    await expect(page.getByTestId('detail-not-current')).toBeVisible();
    await expect(open).toBeDisabled();
    await expect(page.getByTestId('paper-entry-offline')).toBeVisible();
    // The api() layer refuses paper mutations offline as well (unit-tested in test/offlineGuard.test.mjs).
    await c.setOffline(false);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(posts.filter((u) => /paper/.test(u))).toEqual([]);
    await c.close();
  });

  test('13 offline navigation shows the static offline page, not a cached account page', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await swControlled(page);
    await c.setOffline(true);
    await page.goto('/portfolio').catch(() => undefined);
    await expect(page.getByTestId('offline-page')).toBeVisible();
    await expect(page.getByText('no paper action was saved, queued')).toBeVisible();
    await expect(page.getByTestId('current-user')).toHaveCount(0);
    await c.setOffline(false);
    await c.close();
  });

  test('14 signing out clears every client cache on the device', async ({ browser }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    await register(page);
    await swControlled(page);
    await page.evaluate(async () => {
      await (await caches.open('sentinel-account-a')).put('/sentinel', new Response('x'));
    });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    const keys = await page.evaluate(() => caches.keys());
    expect(keys).not.toContain('sentinel-account-a');
    // The user-independent offline page is restored, so offline navigation still works after sign-out.
    await expect(async () => expect(await cachedUrls(page)).toContain('/offline.html')).toPass({
      timeout: 10_000,
    });
    await c.close();
  });

  test('15 two accounts on one device: the second sees nothing of the first', async ({
    browser,
  }) => {
    const { c, page } = await ctx(browser, DESKTOP);
    const a = await register(page);
    await catalogUntilLoaded(page, '/discover', 'MCK');
    await page
      .getByTestId('proposition-prop-mck-lt-1300-2027-03-31')
      .getByRole('button', { name: '☆ Watch' })
      .click();
    await expect(
      page
        .getByTestId('proposition-prop-mck-lt-1300-2027-03-31')
        .getByRole('button', { name: '★ Watching' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    const b = await register(page);
    expect(b).not.toBe(a);
    await page.goto('/watchlist');
    await expect(page.getByText('You are not watching anything yet.')).toBeVisible();
    await expect(page.getByTestId('current-user')).toContainText(b);
    expect((await cachedUrls(page)).some((u) => u.startsWith('/api'))).toBe(false);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    await login(page, a);
    await page.goto('/watchlist');
    await expect(page.getByTestId('proposition-prop-mck-lt-1300-2027-03-31')).toBeVisible();
    await c.close();
  });

  test('16 new screens fit phone and tablet without horizontal scrolling', async ({ browser }) => {
    for (const size of [PHONE, TABLET]) {
      const { c, page } = await ctx(browser, size);
      await register(page);
      await catalogUntilLoaded(page);
      expect(await overflow(page)).toBeLessThanOrEqual(1);
      await page.locator('.catalog-item h2 a').first().click();
      await expect(page.getByRole('heading', { name: 'Venue comparison' })).toBeVisible();
      expect(await overflow(page)).toBeLessThanOrEqual(1);
      for (const p of ['/signals', '/alerts', '/watchlist', '/performance', '/settings']) {
        await page.goto(p);
        await page.waitForLoadState('networkidle');
        expect(await overflow(page), `${p} at ${size.viewport.width}px`).toBeLessThanOrEqual(1);
      }
      await expect(page.getByRole('link', { name: 'Discover', exact: true })).toBeVisible();
      await c.close();
    }
  });
});
