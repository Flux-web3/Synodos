import AxeBuilder from '@axe-core/playwright';
import { createHash, randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { sql } from './fixtures';

/**
 * The page /fundamentals as a user meets it: loading, empty, filled and failed states, its filters, the check of
 * a past move, the keyboard, and axe-core on every state at desktop and phone width. The events are synthetic and
 * belong to two invented coins of this file, so other tests can neither add to them nor lose them.
 */
const PASSWORD = 'correct horse battery staple';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const run = randomUUID().slice(0, 8);
const COIN = { id: `e2e-coin-${run}`, name: `Synthetic Coin ${run}` };
const QUIET = { id: `e2e-quiet-${run}`, name: `Quiet Coin ${run}` }; // verified, but no event
const EVENTS = 30;
const title = (i: number) => `Synthetic upgrade ${run} no. ${i}`;
const LISTING = title(EVENTS); // the newest one: a listing, confirmed, known before 1 hour ago
const hash = (s: string) =>
  createHash('sha256')
    .update(run + s)
    .digest('hex');

test.use({ timezoneId: 'America/New_York' });

test.beforeAll(async () => {
  const source = `e2e-source-${run}`;
  await sql(
    `INSERT INTO intel_content_sources (source_id, display_name, source_class, homepage_url, enabled)
     VALUES ($1, $2, 'OFFICIAL_PRIMARY', 'https://example.org', true)`,
    [source, `Synthetic Foundation ${run}`],
  );
  await sql(
    `INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, can_ingest,
       can_store_metadata, can_store_headline, can_derive, can_display_title, can_display_derived,
       can_retain_history, attribution_text, terms_reference, terms_evidence_sha256)
     VALUES ($1, 1, 'APPROVED', '2026-01-01', '2099-01-01', true, true, true, true, true, true, true,
       'Synthetic attribution text', 'https://example.org/terms', $2)`,
    [source, hash('terms')],
  );
  for (const [coin, symbol] of [
    [COIN, 'E2C'],
    [QUIET, 'E2Q'],
  ] as const)
    await sql(
      `INSERT INTO intel_assets (asset_id, symbol, name, chain_id, contract_address, identity_status, identity_evidence)
       VALUES ($1, $2, $3, 'eip155:1', $4, 'VERIFIED', 'Synthetic fixture')`,
      [coin.id, symbol, coin.name, `0x${hash(coin.id).slice(0, 40)}`],
    );
  for (let i = 1; i <= EVENTS; i += 1) {
    const [event, observation, link] = [randomUUID(), randomUUID(), randomUUID()];
    const listing = i === EVENTS;
    const at = `now() - interval '3 hours' + ${i} * interval '1 second'`;
    const category = listing ? 'CEX_LISTING' : 'PROTOCOL_UPGRADE';
    await sql(
      `INSERT INTO intel_source_observations (observation_id, source_id, rights_version, source_event_id, publisher,
         headline, content_sha256, observed_category, published_at, first_seen_at, ingested_at, recorded_at, data_class)
       VALUES ($1, $2, 1, $3, 'Synthetic', $4, $5, $6, ${at}, ${at}, ${at}, ${at}, 'SYNTHETIC')`,
      [observation, source, `n-${i}`, title(i), hash(`o${i}`), category],
    );
    await sql(
      `INSERT INTO intel_events (event_id, canonical_key, canonical_key_version) VALUES ($1, $2, 'event-key-v1')`,
      [event, hash(`e${i}`)],
    );
    await sql(
      `INSERT INTO intel_event_versions (event_id, version, category, status, severity, source_confidence, title,
         time_precision, content_sha256, recorded_at)
       VALUES ($1, 1, $2, $3, 'MEDIUM', 'PRIMARY_CONFIRMED', $4, 'UNKNOWN', $5, ${at})`,
      [event, category, listing ? 'CORROBORATED' : 'REPORTED_UNCONFIRMED', title(i), hash(`v${i}`)],
    );
    await sql(
      `INSERT INTO intel_event_observations (event_id, event_version, observation_id, lineage_type)
       VALUES ($1, 1, $2, 'ORIGINATES')`,
      [event, observation],
    );
    await sql(
      `INSERT INTO intel_event_asset_links (link_id, link_fingerprint, event_id, event_version, asset_id, relationship,
         mechanism, confidence, recorded_at)
       VALUES ($1, $2, $3, 1, $4, 'DIRECT', 'The synthetic change affects the coin', 'HIGH', ${at})`,
      [link, hash(`l${i}`), event, COIN.id],
    );
    await sql(
      `INSERT INTO intel_event_asset_link_evidence (link_id, observation_id) VALUES ($1, $2)`,
      [link, observation],
    );
  }
});

const ui = (page: Page) => ({
  search: page.getByRole('textbox', { name: 'Search verified coins' }),
  searchButton: page.getByRole('button', { name: 'Search coins' }),
  coin: page.getByRole('combobox', { name: 'Coin filter' }),
  category: page.getByRole('combobox', { name: 'Event category' }),
  status: page.getByRole('combobox', { name: 'Event status' }),
  move: page.getByLabel('Move started at (your local time)'),
  investigate: page.getByRole('button', { name: 'Investigate move' }),
  events: page.getByRole('list', { name: 'Fundamental events' }),
  candidates: page.getByRole('list', { name: 'Move attribution candidates' }),
  alert: page.getByRole('main').getByRole('alert'),
  skeleton: page.getByRole('status', { name: 'Loading fundamental events' }),
  empty: page.getByText('No rights-approved events are available yet.'),
});

async function open(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(`fu-${randomUUID()}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Discover', exact: true })
    .click();
  await page
    .getByRole('navigation', { name: 'Discover' })
    .getByRole('link', { name: 'Fundamentals', exact: true })
    .click();
  await expect(page).toHaveURL(/\/fundamentals$/);
  return ui(page);
}
/** Find a coin by its name and choose it, as a user does. */
async function choose(page: Page, coin: { id: string; name: string }) {
  const u = ui(page);
  await u.search.fill(coin.name);
  await u.searchButton.click();
  await expect(u.coin.locator('option', { hasText: coin.name })).toHaveCount(1);
  await u.coin.selectOption(coin.id);
}
const items = (list: Locator) => list.locator(':scope > li');
/** A time in the form the field wants, in the time zone of the browser of these tests. */
const local = (msAgo: number) =>
  new Date(Date.now() - msAgo)
    .toLocaleString('sv', { timeZone: 'America/New_York' })
    .slice(0, 16)
    .replace(' ', 'T');
const HOUR = 3_600_000;

const fail =
  (code: string, message: string, status = 503) =>
  (route: Route) =>
    route.fulfill({ status, json: { error: { code, message, requestId: 'e2e-reference' } } });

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

test('opens from the menu and shows each event with its source, its coins and no trade', async ({
  page,
}) => {
  const u = await open(page);
  await expect(page).toHaveTitle('Fundamentals · SYNODOS');
  await expect(page.getByRole('heading', { level: 1, name: 'Fundamentals' })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Fundamentals', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(
    page.getByText('not proof of a price driver and not a trade recommendation'),
  ).toBeVisible();
  await choose(page, COIN);
  const first = items(u.events).first();
  await expect(first.getByRole('heading', { level: 2, name: LISTING })).toBeVisible();
  for (const text of [
    'Centralized exchange listing',
    'Event time unknown',
    'CORROBORATED',
    'PRIMARY CONFIRMED',
    `E2C · ${COIN.name} · direct (high)`,
    'The synthetic change affects the coin',
    `Synthetic Foundation ${run} · retrieved`,
    'Synthetic attribution text',
  ])
    await expect(first).toContainText(text);
  await expect(
    page.getByRole('main').getByRole('button', { name: /buy|sell|open|trade/i }),
  ).toHaveCount(0);
  await healthy(page, 'events');
});

test('shows that it is loading, then the events; pages follow without a gap or a double', async ({
  page,
}) => {
  let go = () => {};
  const wait = new Promise<void>((r) => (go = r));
  await page.route(/\/api\/fundamental\/events/, async (route) => {
    await wait;
    await route.continue();
  });
  const u = await open(page);
  await expect(u.skeleton).toBeVisible();
  await expect(u.empty).toHaveCount(0);
  await healthy(page, 'loading');
  go();
  await expect(u.skeleton).toHaveCount(0);

  await choose(page, COIN);
  await expect(items(u.events).first()).toContainText(LISTING);
  const more = page.getByRole('button', { name: 'Load more' });
  await more.click();
  await expect(page.getByText(`${EVENTS} shown · end of list`)).toBeVisible();
  const titles = await u.events.getByRole('heading', { level: 2 }).allTextContents();
  expect(titles).toEqual(Array.from({ length: EVENTS }, (_, i) => title(EVENTS - i)));
});

test('filters by coin, category and status, and says when nothing matches', async ({ page }) => {
  const u = await open(page);
  await choose(page, QUIET); // a coin without events, while others have some
  await expect(u.empty).toBeVisible();
  await expect(u.events).toHaveCount(0);
  await choose(page, COIN);
  await u.category.selectOption('CEX_LISTING');
  await expect(items(u.events)).toHaveCount(1);
  await expect(items(u.events)).toContainText(LISTING);
  await u.status.selectOption('RETRACTED');
  await expect(u.empty).toBeVisible();
  await expect(u.events).toHaveCount(0);
  await healthy(page, 'empty');
  await u.status.selectOption('CORROBORATED');
  await expect(items(u.events)).toHaveCount(1);
  await u.category.selectOption('');
  await u.status.selectOption('');
  await expect.poll(() => items(u.events).count()).toBeGreaterThan(20);
});

test('coin search: finds a name with spaces around it, says nothing false when there is none', async ({
  page,
}) => {
  const u = await open(page);
  await u.search.fill(`   ${COIN.name.toUpperCase()}   `);
  await u.searchButton.click();
  await expect(u.coin.locator('option')).toHaveText(['All verified coins', `E2C · ${COIN.name}`]);
  await u.search.fill('x'.repeat(150));
  await expect(u.search).toHaveValue('x'.repeat(100));
  await u.search.fill(`<b>${run}</b> %_'`);
  await u.searchButton.click();
  await expect(u.coin.locator('option')).toHaveText(['All verified coins']);
  await expect(u.alert).toHaveCount(0);
});

test('a chosen coin stays visible as the filter while another one is searched', async ({
  page,
}) => {
  const u = await open(page);
  await choose(page, COIN);
  await u.search.fill(QUIET.name);
  await u.searchButton.click();
  await expect(u.coin.locator('option', { hasText: QUIET.name })).toHaveCount(1);
  // Whatever the field says must be what the list below it follows.
  await expect(u.coin.locator('option:checked')).toContainText(COIN.name);
  await expect(items(u.events).first()).toContainText(LISTING);
});

test('checks a past move: what is missing, what the server refuses, and the result', async ({
  page,
}) => {
  const u = await open(page);
  const asked: URL[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/fundamental/attribution')) asked.push(new URL(r.url()));
  });
  await u.investigate.click();
  await expect(u.alert).toHaveText('Select a verified coin before investigating a move.');
  await choose(page, COIN);
  await expect(u.alert).toHaveCount(0);
  await u.investigate.click();
  await expect(u.alert).toHaveText('Enter the move start time in your local timezone.');
  await healthy(page, 'missing time');
  expect(asked).toEqual([]);

  await u.move.fill(local(-48 * HOUR)); // the day after tomorrow
  await u.investigate.click();
  await expect(u.alert).toContainText(/future/i);
  await expect(u.candidates).toHaveCount(0);

  const value = local(HOUR);
  await u.move.fill(value);
  await u.investigate.click();
  await expect(items(u.candidates).first()).toBeVisible();
  await expect(u.alert).toHaveCount(0);
  const sent = asked.at(-1)!.searchParams;
  expect(sent.get('assetId')).toBe(COIN.id);
  // The field is in the time zone of the browser; the request is in UTC.
  expect(sent.get('moveStartedAt')).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/);
  expect(
    new Date(sent.get('moveStartedAt')!)
      .toLocaleString('sv', { timeZone: 'America/New_York' })
      .slice(0, 16),
  ).toBe(value.replace('T', ' '));
  await expect(page.getByText('causality not established · direction not inferred')).toBeVisible();
  const candidate = items(u.candidates).filter({ hasText: LISTING });
  await expect(candidate).toContainText('POTENTIAL CATALYST');
  await expect(candidate).toContainText('scanner known before move');
  await expect(candidate).toContainText(`Synthetic Foundation ${run} · published`);
  await healthy(page, 'result');

  // Before anybody could know: the same events are no longer candidates for a cause.
  await u.move.fill(local(5 * HOUR));
  await expect(u.candidates).toHaveCount(0); // the old answer does not stay under a new question
  await u.investigate.click();
  await expect(items(u.candidates).first()).toContainText('PUBLISHED AFTER MOVE');
  await expect(u.candidates).not.toContainText('POTENTIAL CATALYST');

  await choose(page, QUIET);
  await expect(u.candidates).toHaveCount(0);
  await u.investigate.click();
  await expect(
    page.getByText('No currently rights-visible event links were found for this coin.'),
  ).toBeVisible();
});

test('a failed list is an error and not an empty list; the next request brings the events', async ({
  page,
}) => {
  await page.route(/\/api\/fundamental\/events/, fail('SERVICE_BUSY', 'The service is busy'));
  const u = await open(page);
  await expect(u.alert).toContainText('The service is busy');
  await expect(u.alert).toContainText('Reference: e2e-reference');
  await expect(u.skeleton).toHaveCount(0);
  await expect(u.empty).toHaveCount(0);
  await healthy(page, 'failed list');
  await page.unroute(/\/api\/fundamental\/events/);
  await choose(page, COIN);
  await expect(items(u.events).first()).toContainText(LISTING);
  await expect(u.alert).toHaveCount(0);
});

test('a failed coin search or check says so, and the same button tries again', async ({ page }) => {
  const u = await open(page);
  await page.route(/\/api\/fundamental\/assets/, (route) => route.abort());
  await u.search.fill(COIN.name);
  await u.searchButton.click();
  await expect(u.alert).toBeVisible();
  await page.unroute(/\/api\/fundamental\/assets/);
  await u.searchButton.click();
  await expect(u.coin.locator('option')).toHaveCount(2);
  await expect(u.alert).toHaveCount(0);
  await u.coin.selectOption(COIN.id);

  let go = () => {};
  const wait = new Promise<void>((r) => (go = r));
  await page.route(/\/api\/fundamental\/attribution/, async (route) => {
    await wait;
    await fail('SERVICE_BUSY', 'The check is not available now')(route);
  });
  await u.move.fill(local(HOUR));
  await u.investigate.click();
  await expect(page.getByRole('button', { name: 'Investigating…' })).toBeDisabled();
  go();
  await expect(u.alert).toContainText('The check is not available now');
  await expect(u.candidates).toHaveCount(0);
  await page.unroute(/\/api\/fundamental\/attribution/);
  await u.investigate.click();
  await expect(items(u.candidates).first()).toBeVisible();
  await expect(u.alert).toHaveCount(0);
});

test('an ended session leads to the sign-in page and back', async ({ page }) => {
  const u = await open(page);
  await choose(page, COIN);
  await expect(items(u.events).first()).toContainText(LISTING);
  await page.context().clearCookies();
  await u.category.selectOption('OUTAGE');
  await expect(page).toHaveURL(/\/login\?next=%2Ffundamentals$/);
});

test('works with the keyboard alone, with visible focus, in the order of the page', async ({
  page,
}) => {
  const u = await open(page);
  await expect(items(u.events).first()).toBeVisible();
  const focus = async (l: Locator, name: string) => {
    await expect(l, name).toBeFocused();
    const o = await l.evaluate((e) => {
      const s = getComputedStyle(e);
      return { style: s.outlineStyle, width: Number(s.outlineWidth.replace('px', '')) };
    });
    expect(o.style, `focus ring of ${name}`).toBe('solid');
    expect(o.width, `focus ring of ${name}`).toBeGreaterThanOrEqual(2);
  };
  // The control before the first one of the page is the last tab of its section.
  await page.getByRole('link', { name: 'Fundamentals', exact: true }).focus();
  await page.keyboard.press('Tab');
  await focus(u.search, 'search');
  await page.keyboard.type(COIN.name);
  await page.keyboard.press('Tab');
  await focus(u.searchButton, 'search button');
  await page.keyboard.press('Enter');
  await expect(u.coin.locator('option')).toHaveCount(2);
  await page.keyboard.press('Tab');
  await focus(u.coin, 'coin');
  await page.keyboard.press('ArrowDown');
  await expect(u.coin).toHaveValue(COIN.id);
  await page.keyboard.press('Tab');
  await focus(u.category, 'category');
  await page.keyboard.press('Tab');
  await focus(u.status, 'status');
  await page.keyboard.press('Tab');
  await focus(u.move, 'move start');
  const [date, time] = local(HOUR).split('T') as [string, string];
  const [y, m, d] = date.split('-') as [string, string, string];
  const h = Number(time.slice(0, 2));
  await page.keyboard.type(m + d);
  await page.keyboard.type(y);
  await page.keyboard.press('Tab');
  await page.keyboard.type(
    String(h % 12 || 12).padStart(2, '0') + time.slice(3) + (h < 12 ? 'A' : 'P'),
  );
  await expect(u.move).toHaveValue(`${date}T${time}`);
  for (
    let i = 0;
    i < 6 && !(await u.investigate.evaluate((e) => e === document.activeElement));
    i += 1
  )
    await page.keyboard.press('Tab');
  await focus(u.investigate, 'investigate');
  await page.keyboard.press('Space');
  await expect(items(u.candidates).first()).toContainText(run);
});

test('every control has the name that is written next to it, and headings and lists have an order', async ({
  page,
}) => {
  const u = await open(page);
  await choose(page, COIN);
  await expect(items(u.events).first()).toContainText(LISTING);
  // WCAG 2.5.3: who speaks the visible label must reach the control.
  for (const [control, label] of [
    [u.search, 'Search verified coins'],
    [u.coin, 'Coin filter'],
    [u.category, 'Category'],
    [u.status, 'Status'],
    [u.move, 'Move started at'],
  ] as const)
    await expect(control).toHaveAccessibleName(new RegExp(label, 'i'));
  const levels = await page
    .getByRole('main')
    .getByRole('heading')
    .evaluateAll((all) => all.map((h) => Number(h.tagName[1])));
  expect(levels[0]).toBe(1);
  expect(levels.slice(1).every((l, i) => l >= 2 && l - (i ? levels[i]! : 1) <= 1)).toBe(true);
  expect(await items(u.events).count()).toBeGreaterThan(1);
});
