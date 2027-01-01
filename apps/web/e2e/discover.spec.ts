import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * The page /discover in each of its states. A request that failed must never look like "nothing found". The
 * answers are made here, so every state can be reached and nothing depends on the catalog of the installation.
 */
const PASSWORD = 'correct horse battery staple';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const LIST = /\/api\/propositions\?/;

const proposition = (i: number, name = 'Synthetic proposition') => ({
  propositionId: `prop-e2e-${name.replace(/\W/g, '-')}-${i}`,
  kind: 'THRESHOLD',
  title: `${name} ${i}`,
  category: 'CRYPTO',
  assetId: null,
  observeAt: '2027-03-31T00:00:00.000Z',
  status: 'ACTIVE',
  watched: false,
  resolution: null,
  liveSignals: 0,
  entryTriggered: 0,
  listings: [],
});
const some = (from: number, n: number, name?: string) =>
  Array.from({ length: n }, (_, i) => proposition(from + i, name));
const page_ = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor });
const fail = (route: Route, status = 503) =>
  route.fulfill({
    status,
    json: {
      error: { code: 'SERVICE_BUSY', message: 'The service is busy', requestId: 'e2e-reference' },
    },
  });

const ui = (page: Page) => ({
  search: page.getByTestId('discover-search'),
  category: page.getByRole('combobox', { name: 'Category' }),
  results: page.getByRole('region', { name: 'Results' }),
  items: page.getByRole('list', { name: 'Events' }).locator(':scope > li'),
  alert: page.getByRole('main').getByRole('alert'),
  skeleton: page.getByRole('status', { name: 'Loading events' }),
  empty: page.getByText('No events match.'),
  none: page.getByText('This does not mean that there are none.'),
  again: page.getByRole('button', { name: 'Try again' }),
  more: page.getByTestId('load-more'),
});

/** `answer` decides about every request of the list; the page is reached through the menu, as by a user. */
async function open(page: Page, answer: (route: Route, url: URL) => unknown) {
  await page.route(LIST, (route) => answer(route, new URL(route.request().url())));
  await page.goto('/register');
  await page.getByLabel('Email').fill(`di-${randomUUID()}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Discover', exact: true })
    .click();
  await expect(page).toHaveURL(/\/discover$/);
  return ui(page);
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

test('loading, then the propositions: one state at a time', async ({ page }) => {
  let go = () => {};
  const wait = new Promise<void>((r) => (go = r));
  const u = await open(page, async (route) => {
    await wait;
    await route.fulfill({ json: page_(some(1, 3)) });
  });
  await expect(u.skeleton).toBeVisible();
  await expect(u.results).toHaveAttribute('aria-busy', 'true');
  for (const other of [u.empty, u.alert, u.again]) await expect(other).toHaveCount(0);
  await healthy(page, 'loading');
  go();
  await expect(u.items).toHaveCount(3);
  await expect(u.more).toContainText('3 shown · end of list');
  await expect(u.results).toHaveAttribute('aria-busy', 'false');
  for (const other of [u.skeleton, u.empty, u.alert, u.again]) await expect(other).toHaveCount(0);
  await healthy(page, 'filled');
});

test('an empty answer is the only thing that is called empty', async ({ page }) => {
  const u = await open(page, (route) => route.fulfill({ json: page_([]) }));
  await expect(u.empty).toBeVisible();
  await expect(page.getByRole('status').filter({ has: u.empty })).toHaveCount(1); // announced
  for (const other of [u.skeleton, u.alert, u.again, u.items, u.more])
    await expect(other).toHaveCount(0);
  await healthy(page, 'empty');
});

const FAILURES: [string, (route: Route) => unknown, RegExp][] = [
  ['the service is unavailable', (r) => fail(r), /The service is busy/],
  ['too many requests', (r) => fail(r, 429), /The service is busy/],
  ['no connection', (r) => r.abort('connectionrefused'), /could not be reached/],
  ['an error page', (r) => r.fulfill({ status: 502, body: '<html>Bad gateway' }), /502/],
  [
    'a page that is no answer',
    (r) => r.fulfill({ body: '<html>Login' }),
    /answer could not be read/,
  ],
  [
    'an answer without a list',
    (r) => r.fulfill({ json: { ok: true } }),
    /answer could not be read/,
  ],
];
for (const [name, answer, message] of FAILURES)
  test(`failure is not an empty list: ${name}`, async ({ page }) => {
    const u = await open(page, answer);
    await expect(u.alert).toContainText(message);
    await expect(u.none).toBeVisible();
    await expect(u.again).toBeVisible();
    for (const other of [u.skeleton, u.empty, u.items, u.more]) await expect(other).toHaveCount(0);
    if (name === FAILURES[0]![0]) await healthy(page, 'failed');
  });

test('trying again with the keyboard: still failing, then the list; the focus stays in the page', async ({
  page,
}) => {
  let down = true;
  let asked = 0;
  const u = await open(page, async (route) => {
    asked += 1;
    await new Promise((r) => setTimeout(r, 200));
    await (down ? fail(route) : route.fulfill({ json: page_(some(1, 2)) }));
  });
  await expect(u.again).toBeVisible();
  const before = asked;
  await u.again.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Trying again…' })).toBeFocused();
  await page.keyboard.press('Enter'); // while it is asking: no second request
  await expect(u.empty).toHaveCount(0);
  await expect(u.again).toBeFocused();
  expect(asked).toBe(before + 1);
  down = false;
  await page.keyboard.press('Enter');
  await expect(u.items).toHaveCount(2);
  await expect(u.alert).toHaveCount(0);
  await expect(u.results).toBeFocused();
});

test('partly loaded: what is there stays, it says that more is missing, and continues', async ({
  page,
}) => {
  let down = true;
  let first = 0;
  let further = 0;
  const u = await open(page, (route, url) => {
    if (!url.searchParams.get('cursor')) {
      first += 1;
      return route.fulfill({ json: page_(some(1, 20), 'next-page') });
    }
    further += 1;
    return down ? fail(route) : route.fulfill({ json: page_(some(20, 5)) }); // no. 20 once more
  });
  await expect(u.items).toHaveCount(20);
  await u.items.last().scrollIntoViewIfNeeded(); // asks for the next page by itself
  await expect(
    page.getByText('Only the first 20 events are shown. The next ones could not be loaded.'),
  ).toBeVisible();
  await expect(u.alert).toContainText('The service is busy');
  await expect(u.items).toHaveCount(20);
  await expect(u.none).toHaveCount(0);
  await expect(page.getByText('end of list')).toHaveCount(0);
  await healthy(page, 'partly loaded');
  expect(further).toBe(1); // it does not ask again and again by itself
  down = false;
  const loaded = first;
  await u.again.click();
  await expect(u.items).toHaveCount(24);
  expect([first - loaded, further]).toEqual([0, 2]); // only the missing page is asked for again
  await expect(u.more).toContainText('24 shown · end of list');
  await expect(u.alert).toHaveCount(0);
});

test('a filter that fails does not leave the old propositions below it', async ({ page }) => {
  let down = true;
  const u = await open(page, (route, url) => {
    if (!url.searchParams.get('category')) return route.fulfill({ json: page_(some(1, 2, 'Any')) });
    return down ? fail(route) : route.fulfill({ json: page_(some(1, 1, 'Chosen')) });
  });
  await expect(u.items).toHaveCount(2);
  await u.category.selectOption({ index: 1 });
  await expect(u.none).toBeVisible();
  await expect(u.items).toHaveCount(0);
  await expect(u.empty).toHaveCount(0);
  down = false;
  await u.again.click();
  await expect(u.items).toHaveCount(1);
  await expect(u.items).toContainText('Chosen 1');
  await u.category.selectOption(''); // back to a filter that works
  await expect(u.items).toHaveCount(2);
  await expect(u.alert).toHaveCount(0);
});

test('a new filter starts afresh: neither the old propositions nor the old failure while it loads', async ({
  page,
}) => {
  let go = () => {};
  const wait = new Promise<void>((r) => (go = r));
  const u = await open(page, async (route, url) => {
    if (url.searchParams.get('cursor')) return fail(route);
    if (!url.searchParams.get('category'))
      return route.fulfill({ json: page_(some(1, 20, 'Any'), 'next-page') });
    await wait;
    return route.fulfill({ json: page_(some(1, 1, 'Chosen')) });
  });
  await expect(u.items).toHaveCount(20);
  await u.items.last().scrollIntoViewIfNeeded();
  await expect(u.again).toBeVisible();
  // Everything the page shows from here on, also for a moment between two states.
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
  await u.category.selectOption({ index: 1 });
  await expect(u.skeleton).toBeVisible();
  for (const other of [u.items, u.alert, u.empty, u.again]) await expect(other).toHaveCount(0);
  go();
  await expect(u.items).toHaveCount(1);
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((t) => /could not be loaded|No events match/.test(t))).toEqual([]);
});

test('on a phone: the failure and its button can be read and touched', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  let down = true;
  await page.route(LIST, (route) =>
    down ? fail(route) : route.fulfill({ json: page_(some(1, 2)) }),
  );
  await page.goto('/register');
  await page.getByLabel('Email').fill(`dm-${randomUUID()}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).tap();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/discover');
  const u = ui(page);
  await expect(u.none).toBeVisible();
  const box = (await u.again.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(24); // WCAG 2.2 target size
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  down = false;
  await u.again.tap();
  await expect(u.items).toHaveCount(2);
  await context.close();
});
