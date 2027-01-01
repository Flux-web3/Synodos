import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * The lists of /signals, /watchlist and /alerts in each of their states, as discover.spec.ts does it for
 * /discover. "Nothing there" may only be said after an answer that was empty. The answers are made here, so
 * every state can be reached and nothing depends on the data of the installation.
 */
const PASSWORD = 'correct horse battery staple';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const at = '2026-12-20T10:00:00.000Z';

interface Kind {
  path: string;
  menu: string;
  /** Is this request the list of the page? (Home and the frame of every page ask for shorter ones by themselves.) */
  list: (url: URL) => boolean;
  what: string;
  region: string;
  empty: string;
  item: string;
  entry: (i: number, name: string) => object;
  extra?: object;
}
const KINDS: Kind[] = [
  {
    path: '/signals',
    menu: 'Signals',
    list: (url) => url.pathname === '/api/signals' && url.searchParams.get('limit') === '20',
    what: 'signals',
    region: 'Results',
    empty: 'No signals match right now.',
    item: '[data-testid="signal-card"]',
    entry: (i, name) => ({
      signalId: `sig-e2e-${name.replace(/\W/g, '-')}-${i}`,
      strategy: 'PRICE_SCALP',
      propositionId: `prop-e2e-${i}`,
      title: `${name} ${i}`,
      outcomeId: 'yes',
      state: 'NO_TRADE',
      version: 1,
      stateChangedAt: at,
      watched: false,
      myReportIds: [],
      withheld: false,
      content: {
        strategy: 'PRICE_SCALP',
        propositionId: `prop-e2e-${i}`,
        outcomeId: 'yes',
        expiresAt: '2027-03-31T00:00:00.000Z',
        provenance: { dataClass: 'SYNTHETIC', sources: [] },
        dataQuality: { state: 'OK', issueCodes: [] },
        reasonCodes: ['NO_MOMENTUM'],
      },
      publication: {},
      actions: [],
    }),
  },
  {
    path: '/watchlist',
    menu: 'Watchlist',
    list: (url) => url.pathname === '/api/propositions' && url.searchParams.get('limit') === '20',
    what: 'watched events',
    region: 'Results',
    empty: 'You are not watching anything yet.',
    item: 'article[data-testid^="proposition-"]',
    entry: (i, name) => ({
      propositionId: `prop-e2e-${name.replace(/\W/g, '-')}-${i}`,
      kind: 'THRESHOLD',
      title: `${name} ${i}`,
      category: 'CRYPTO',
      assetId: null,
      observeAt: '2027-03-31T00:00:00.000Z',
      status: 'ACTIVE',
      watched: true,
      resolution: null,
      liveSignals: 0,
      entryTriggered: 0,
      listings: [],
    }),
  },
  {
    path: '/alerts',
    menu: 'Alerts',
    list: (url) => url.pathname === '/api/alerts' && !url.searchParams.get('unread'),
    what: 'alerts',
    region: 'Alert inbox',
    empty: 'No alerts yet.',
    item: '[data-testid="alert-item"]',
    extra: { unreadCount: 2 },
    entry: (i, name) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      signal_id: 'sig-e2e',
      version: 1,
      kind: 'ENTRY_TRIGGERED',
      title: `${name} ${i}`,
      body: 'Synthetic test alert',
      created_at: at,
      expires_at: at,
      read_at: null,
      status: 'DELIVERED',
      browser_status: 'NOT_ATTEMPTED',
      link_path: '/signals/sig-e2e',
      expired: false,
      superseded: false,
    }),
  },
];
const [SIGNALS, , ALERTS] = KINDS as [Kind, Kind, Kind];

const answer = (
  k: Kind,
  from: number,
  n: number,
  nextCursor: string | null = null,
  name = 'E2E',
) => ({
  json: {
    items: Array.from({ length: n }, (_, i) => k.entry(from + i, name)),
    nextCursor,
    ...k.extra,
  },
});
const fail = (route: Route, status = 503) =>
  route.fulfill({
    status,
    json: {
      error: { code: 'SERVICE_BUSY', message: 'The service is busy', requestId: randomUUID() },
    },
  });
const gate = () => {
  let go = () => {};
  const wait = new Promise<void>((r) => (go = r));
  return { wait, go: () => go() };
};

const ui = (page: Page, k: Kind) => {
  const region = page.getByRole('region', { name: k.region, exact: true });
  return {
    region,
    items: region.locator(k.item),
    alert: region.getByRole('alert'),
    skeleton: region.getByRole('status', { name: `Loading ${k.what}` }),
    empty: region.getByText(k.empty),
    none: region.getByText(
      `The ${k.what} could not be loaded. This does not mean that there are none.`,
    ),
    stale: region.getByText(`The ${k.what} could not be refreshed.`),
    again: region.getByRole('button', { name: 'Try again' }),
    more: region.getByTestId('load-more'),
  };
};

/** `respond` decides about every request of the list; the page is reached through the menu, as by a user. */
async function open(page: Page, k: Kind, respond: (route: Route, url: URL) => unknown) {
  await page.route(
    (url) => k.list(url),
    (route) => respond(route, new URL(route.request().url())),
  );
  await register(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: k.menu, exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`${k.path}$`));
  return ui(page, k);
}
async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(`ls-${randomUUID()}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function healthy(page: Page, where: string) {
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${where} scrolls sideways at ${width}`,
    ).toBeLessThanOrEqual(0);
    if (width === 320) continue;
    const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    expect(
      r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
      `${where} at ${width}`,
    ).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 844 });
}

for (const k of KINDS)
  test.describe(k.path, () => {
    test('loading, then the entries: one state at a time', async ({ page }) => {
      const g = gate();
      const u = await open(page, k, async (route) => {
        await g.wait;
        await route.fulfill(answer(k, 1, 3));
      });
      await expect(u.skeleton).toBeVisible();
      await expect(u.region).toHaveAttribute('aria-busy', 'true');
      for (const other of [u.empty, u.alert, u.again]) await expect(other).toHaveCount(0);
      await healthy(page, 'loading');
      g.go();
      await expect(u.items).toHaveCount(3);
      await expect(u.more).toContainText('3 shown · end of list');
      await expect(u.region).toHaveAttribute('aria-busy', 'false');
      for (const other of [u.skeleton, u.empty, u.alert, u.again])
        await expect(other).toHaveCount(0);
      await healthy(page, 'filled');
    });

    test('an empty answer is the only thing that is called empty', async ({ page }) => {
      const u = await open(page, k, (route) => route.fulfill(answer(k, 1, 0)));
      await expect(u.empty).toBeVisible();
      await expect(u.region.getByRole('status').filter({ hasText: k.empty })).toHaveCount(1); // announced
      for (const other of [u.skeleton, u.alert, u.again, u.items, u.more])
        await expect(other).toHaveCount(0);
      await healthy(page, 'empty');
    });

    test('a first request that fails is not an empty list, in whatever way it fails', async ({
      page,
    }) => {
      const ways: [(r: Route) => unknown, RegExp][] = [
        [(r) => fail(r), /The service is busy/],
        [(r) => r.abort('connectionrefused'), /could not be reached/],
        [(r) => r.fulfill({ status: 502, body: '<html>Bad gateway' }), /502/],
        [(r) => r.fulfill({ body: '<html>Login' }), /answer could not be read/],
        [(r) => r.fulfill({ json: { ok: true } }), /answer could not be read/],
      ];
      let way = 0;
      const u = await open(page, k, (route) => ways[way]![0](route));
      for (; way < ways.length; way += 1) {
        if (way > 0) await u.again.click();
        await expect(u.alert).toContainText(ways[way]![1]);
        await expect(u.none).toBeVisible();
        await expect(u.again).toBeVisible();
        for (const other of [u.skeleton, u.empty, u.items, u.more])
          await expect(other).toHaveCount(0);
        if (way === 0) await healthy(page, 'failed');
      }
    });

    test('trying again with the keyboard: one request each, then the list; the focus stays', async ({
      page,
    }) => {
      let down = true;
      let asked = 0;
      const u = await open(page, k, async (route) => {
        asked += 1;
        await new Promise((r) => setTimeout(r, 200));
        await (down ? fail(route) : route.fulfill(answer(k, 1, 2)));
      });
      await expect(u.again).toBeVisible();
      const before = asked;
      await u.again.focus();
      await page.keyboard.press('Enter');
      await expect(u.region.getByRole('button', { name: 'Trying again…' })).toBeFocused();
      await page.keyboard.press('Enter'); // while it is asking: no second request
      await expect(u.empty).toHaveCount(0);
      await expect(u.again).toBeFocused();
      expect(asked).toBe(before + 1);
      down = false;
      await page.keyboard.press('Enter');
      await expect(u.items).toHaveCount(2);
      await expect(u.alert).toHaveCount(0);
      await expect(u.region).toBeFocused();
    });

    test('partly loaded: what is there stays, it says that more is missing, and continues', async ({
      page,
    }) => {
      let down = true;
      let first = 0;
      let further = 0;
      const u = await open(page, k, (route, url) => {
        if (!url.searchParams.get('cursor')) {
          first += 1;
          return route.fulfill(answer(k, 1, 20, 'next-page'));
        }
        further += 1;
        return down ? fail(route) : route.fulfill(answer(k, 20, 5)); // no. 20 once more
      });
      await expect(u.items).toHaveCount(20);
      await u.items.last().scrollIntoViewIfNeeded(); // asks for the next page by itself
      await expect(
        u.region.getByText(
          `Only the first 20 ${k.what} are shown. The next ones could not be loaded.`,
        ),
      ).toBeVisible();
      await expect(u.alert).toContainText('The service is busy');
      await expect(u.items).toHaveCount(20);
      for (const other of [u.none, u.stale, u.empty, u.skeleton, u.more])
        await expect(other).toHaveCount(0);
      expect(further).toBe(1); // it does not ask again and again by itself
      await healthy(page, 'partly loaded');
      down = false;
      const loaded = first;
      await u.again.click();
      await expect(u.items).toHaveCount(24);
      expect([first - loaded, further]).toEqual([0, 2]); // only the missing page is asked for again
      await expect(u.more).toContainText('24 shown · end of list');
      await expect(u.alert).toHaveCount(0);
    });

    test('on a phone: the failure and its button can be read and touched', async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      let down = true;
      await page.route(
        (url) => k.list(url),
        (route) => (down ? fail(route) : route.fulfill(answer(k, 1, 2))),
      );
      await register(page);
      await page.goto(k.path);
      const u = ui(page, k);
      await expect(u.none).toBeVisible();
      const box = (await u.again.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(24); // WCAG 2.2 target size
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      down = false;
      await u.again.tap();
      await expect(u.items).toHaveCount(2);
      await context.close();
    });
  });

test.describe('filters of /signals', () => {
  const strategy = (page: Page) => page.getByRole('combobox', { name: 'Strategy' });
  const chosen = (url: URL) => url.searchParams.get('strategy');

  test('a filter that fails clears the old entries; the old filter still works', async ({
    page,
  }) => {
    let down = true;
    const u = await open(page, SIGNALS, (route, url) => {
      if (!chosen(url)) return route.fulfill(answer(SIGNALS, 1, 2, null, 'Any'));
      return down ? fail(route) : route.fulfill(answer(SIGNALS, 1, 1, null, 'Chosen'));
    });
    await expect(u.items).toHaveCount(2);
    await strategy(page).selectOption('PRICE_SCALP');
    await expect(u.none).toBeVisible();
    for (const other of [u.items, u.empty, u.more]) await expect(other).toHaveCount(0);
    down = false;
    await u.again.click();
    await expect(u.items).toHaveCount(1);
    await expect(u.items).toContainText('Chosen 1');
    await strategy(page).selectOption('');
    await expect(u.items).toHaveCount(2);
    await expect(u.alert).toHaveCount(0);
  });

  test('a new filter starts afresh: neither old entries nor an old failure while it loads', async ({
    page,
  }) => {
    const g = gate();
    const u = await open(page, SIGNALS, async (route, url) => {
      if (url.searchParams.get('cursor')) return fail(route);
      if (!chosen(url)) return route.fulfill(answer(SIGNALS, 1, 20, 'next-page', 'Any'));
      await g.wait;
      return route.fulfill(answer(SIGNALS, 1, 0));
    });
    await expect(u.items).toHaveCount(20);
    await u.items.last().scrollIntoViewIfNeeded();
    await expect(u.again).toBeVisible();
    // Everything the list shows from here on, also for a moment between two states.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      const main = document.querySelector('main')!;
      new MutationObserver(() => seen.push(main.innerText)).observe(main, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    await strategy(page).selectOption('PRICE_SCALP');
    await expect(u.skeleton).toBeVisible();
    for (const other of [u.items, u.alert, u.empty, u.again]) await expect(other).toHaveCount(0);
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((t) => /could not be loaded|No signals match/.test(t))).toEqual([]);
    g.go();
    await expect(u.empty).toBeVisible(); // this answer is empty, although the one before was not
    await expect(u.items).toHaveCount(0);
  });

  test('from a filter that failed to one that is still loading: no failure is shown', async ({
    page,
  }) => {
    const g = gate();
    const u = await open(page, SIGNALS, async (route, url) => {
      if (chosen(url) !== 'PROBABILITY_VALUE') return fail(route);
      await g.wait;
      return route.fulfill(answer(SIGNALS, 1, 1));
    });
    await expect(u.none).toBeVisible();
    await strategy(page).selectOption('PROBABILITY_VALUE');
    await expect(u.skeleton).toBeVisible();
    for (const other of [u.none, u.alert, u.again, u.empty]) await expect(other).toHaveCount(0);
    g.go();
    await expect(u.items).toHaveCount(1);
  });

  test('answers in the wrong order: the list is that of the filter that is chosen', async ({
    page,
  }) => {
    const slow = gate();
    let late = 0;
    const u = await open(page, SIGNALS, async (route, url) => {
      if (chosen(url) !== 'PROBABILITY_VALUE')
        return route.fulfill(answer(SIGNALS, 1, 2, null, chosen(url) ? 'Second' : 'Any'));
      await slow.wait;
      await route.fulfill(answer(SIGNALS, 1, 5, null, 'Late'));
      late += 1;
    });
    await expect(u.items).toHaveCount(2);
    await strategy(page).selectOption('PROBABILITY_VALUE');
    await expect(u.skeleton).toBeVisible();
    await strategy(page).selectOption('PRICE_SCALP');
    await expect(u.items.first()).toContainText('Second 1');
    slow.go();
    await expect.poll(() => late).toBe(1);
    await page.waitForTimeout(300);
    await expect(u.items).toHaveCount(2);
    await expect(u.region).not.toContainText('Late');
  });

  test('back to a filter that was loaded and now fails: kept, and marked as not current', async ({
    page,
  }) => {
    let down = false;
    const u = await open(page, SIGNALS, (route, url) => {
      if (chosen(url)) return fail(route); // so the entries of the first filter are still held
      return down ? fail(route) : route.fulfill(answer(SIGNALS, 1, 2, null, 'Any'));
    });
    await expect(u.items).toHaveCount(2);
    down = true;
    await strategy(page).selectOption('PRICE_SCALP');
    await expect(u.none).toBeVisible();
    await expect(u.items).toHaveCount(0);
    await strategy(page).selectOption('');
    await expect(u.stale).toContainText('Those shown were loaded at');
    await expect(u.items).toHaveCount(2);
    await expect(u.region.locator('.signal-list')).toHaveClass(/not-current/);
    await expect(u.none).toHaveCount(0);
    down = false;
    await u.again.click();
    await expect(u.alert).toHaveCount(0);
    await expect(u.region.locator('.signal-list')).not.toHaveClass(/not-current/);
  });
});

test.describe('the inbox refreshes by itself', () => {
  /** What the notifier of the application sends when it has seen a new alert. */
  const refresh = (page: Page) =>
    page.evaluate(() => window.dispatchEvent(new Event('synodos:alerts-updated')));

  test('a refresh that fails keeps the alerts and says that they may be out of date', async ({
    page,
  }) => {
    let down = false;
    let asked = 0;
    const u = await open(page, ALERTS, (route) => {
      asked += 1;
      return down ? fail(route) : route.fulfill(answer(ALERTS, 1, 3));
    });
    await expect(u.items).toHaveCount(3);
    down = true;
    await refresh(page);
    await expect(u.stale).toContainText('Those shown were loaded at');
    await expect(u.items).toHaveCount(3);
    await expect(u.region.getByRole('list')).toHaveClass(/not-current/);
    for (const other of [u.none, u.empty, u.skeleton]) await expect(other).toHaveCount(0);
    await healthy(page, 'not refreshed');
    // The same failure once more is no news: a screen reader must not hear it at every poll.
    const text = await u.alert.innerText();
    const before = asked;
    await refresh(page);
    await expect.poll(() => asked).toBeGreaterThan(before);
    await expect(u.region).toHaveAttribute('aria-busy', 'false');
    expect(await u.alert.innerText()).toBe(text);
    down = false;
    await refresh(page);
    await expect(u.alert).toHaveCount(0);
    await expect(u.region.getByRole('list')).not.toHaveClass(/not-current/);
  });

  test('an empty inbox that cannot be refreshed is no longer called empty', async ({ page }) => {
    let down = false;
    const u = await open(page, ALERTS, (route) =>
      down ? fail(route) : route.fulfill(answer(ALERTS, 1, 0)),
    );
    await expect(u.empty).toBeVisible();
    down = true;
    await refresh(page);
    await expect(u.stale).toContainText('There were none at');
    await expect(u.empty).toHaveCount(0);
    down = false;
    await u.again.click();
    await expect(u.empty).toBeVisible();
    await expect(u.alert).toHaveCount(0);
  });

  test('a further page says nothing about the pages before it: the warning stays', async ({
    page,
  }) => {
    let down = false;
    const u = await open(page, ALERTS, (route, url) => {
      if (url.searchParams.get('cursor')) return route.fulfill(answer(ALERTS, 21, 4));
      return down ? fail(route) : route.fulfill(answer(ALERTS, 1, 20, 'next-page'));
    });
    await expect(u.items).toHaveCount(20);
    down = true;
    await refresh(page);
    await expect(u.stale).toBeVisible();
    await u.items.last().scrollIntoViewIfNeeded();
    await expect(u.items).toHaveCount(24);
    await expect(u.stale).toBeVisible();
  });

  test('an old refresh that answers late does not replace the newer one', async ({ page }) => {
    const slow = gate();
    let asked = 0;
    let late = 0;
    let hold = false;
    const u = await open(page, ALERTS, async (route) => {
      asked += 1;
      if (!hold) return route.fulfill(answer(ALERTS, 1, asked > 1 ? 3 : 2, null, 'Newer'));
      hold = false;
      await slow.wait;
      await route.fulfill(answer(ALERTS, 1, 1, null, 'Late'));
      late += 1;
    });
    await expect(u.items.first()).toContainText('Newer');
    hold = true;
    const before = asked;
    await refresh(page);
    await expect.poll(() => asked).toBe(before + 1);
    await refresh(page);
    await expect(u.items).toHaveCount(3);
    slow.go();
    await expect.poll(() => late).toBe(1);
    await page.waitForTimeout(300);
    await expect(u.items).toHaveCount(3);
    await expect(u.region).not.toContainText('Late');
  });

  test('marking as read that fails says so and changes nothing', async ({ page }) => {
    let down = true;
    let read = false;
    await page.route('**/api/alerts/*/read', (route) => {
      if (down) return fail(route);
      read = true;
      return route.fulfill({ json: { ok: true } });
    });
    const u = await open(page, ALERTS, (route) =>
      route.fulfill({
        json: {
          items: [{ ...ALERTS.entry(1, 'E2E'), read_at: read ? at : null }],
          nextCursor: null,
          unreadCount: read ? 0 : 1,
        },
      }),
    );
    const button = u.region.getByRole('button', { name: 'Mark read' });
    const message = page.getByText('The alert could not be marked as read.');
    await button.click();
    await expect(message).toBeVisible();
    await expect(button).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Inbox (1 unread)' })).toBeVisible();
    down = false;
    await button.click();
    await expect(button).toHaveCount(0);
    await expect(message).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Inbox (0 unread)' })).toBeVisible();
  });

  test('preferences that cannot be loaded are not shown as loading for ever', async ({ page }) => {
    let down = true;
    await page.route('**/api/alerts/preferences', (route) =>
      down ? fail(route) : route.continue(),
    );
    const u = await open(page, ALERTS, (route) => route.fulfill(answer(ALERTS, 1, 1)));
    await expect(u.items).toHaveCount(1); // the inbox does not depend on them
    const prefs = page.getByRole('region', { name: 'Preferences' });
    await expect(prefs).toContainText('Your alert preferences could not be loaded.');
    await expect(prefs.getByText(/^Loading/)).toHaveCount(0);
    await expect(page.getByTestId('alerts-enabled')).toHaveCount(0);
    down = false;
    await prefs.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('alerts-enabled')).not.toBeChecked();
    await expect(prefs.getByRole('alert')).toHaveCount(0);
  });
});
