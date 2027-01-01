import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { showTriggeredSignal, signalLink } from './fixtures';

const PASSWORD = 'correct horse battery staple';

async function register(page: Page) {
  await page.goto('/register');
  await page
    .getByLabel('Email')
    .fill(`rd-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

/** A paper entry through the web proxy, with the signed-in session. */
async function enter(page: Page, quantity: string) {
  return page.evaluate(async (qty) => {
    const res = await fetch('/api/paper/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-synodos-csrf': '1' },
      body: JSON.stringify({
        engine: 'PROBABILITY',
        tradeType: 'PROBABILITY_VALUE',
        marketId: 'mock-arvenia-election-2027',
        outcomeId: 'yes',
        quantity: qty,
        limitPrice: '0.50',
        timeInForce: 'IOC',
        idempotencyKey: crypto.randomUUID(),
        probability: {
          value: '0.62',
          source: 'USER_ESTIMATE',
          uncertaintyLow: '0.50',
          uncertaintyHigh: '0.70',
        },
        scalp: null,
        rationale: {
          summary: 'Coalition instability raises snap-election odds.',
          reasonsFor: ['Coalition partner threatened exit'],
          reasonsAgainst: ['Government retains majority'],
          assumptions: [],
          uncertainties: [],
          confidence: 'MEDIUM',
          entryConditions: 'Net edge after fees',
          exitConditions: 'Exit if the agreement is reaffirmed',
          stopConditions: 'Exit below 0.30',
          evidence: [
            {
              title: 'Fictional gazette report',
              url: 'https://example.com/gazette',
              publisher: 'Gazette',
              publishedAt: null,
              retrievedAt: new Date().toISOString(),
              stance: 'CONTRADICTS',
              note: 'Coalition tension',
            },
          ],
        },
      }),
    });
    return { status: res.status, body: await res.json() };
  }, quantity);
}
const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' '))}`)).toEqual([]);
};
const noSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

test('a rejected candidate opens from the decision log with its checks and inputs', async ({
  page,
}) => {
  await register(page);
  // More than any book holds: how much is left of it depends on the other tests, which share it.
  expect((await enter(page, '50000')).status).toBe(422);
  await page.goto('/trades?tab=decisions');
  const row = page.getByRole('table', { name: 'Decision log' }).locator('tbody tr').first();
  await expect(row).toContainText('REJECTED CANDIDATE');
  await row.getByRole('link').first().click();
  await expect(page).toHaveURL(/\/decisions\/[0-9a-f-]{36}$/);
  await expect(page).toHaveTitle('Risk decision · SYNODOS');
  await expect(page.getByText('Rejected; no order was created.')).toBeVisible();
  const checks = page.getByRole('region', { name: 'Risk checks (table)' });
  await expect(checks.locator('tr', { hasText: 'DEPTH_SUFFICIENT' })).toContainText('FAIL');
  await expect(checks.locator('tr', { hasText: 'MODE_PAPER_ONLY' })).toContainText('PASS');
  await expect(page.getByRole('heading', { name: 'What was asked for' })).toBeVisible();
  await expect(page.getByText('Coalition instability raises')).toBeVisible();
  await expect(page.getByText('$10,000.00')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the Trade Decision Report' })).toHaveCount(0);
  await axe(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await noSidewaysScroll(page);

  await page.goto('/decisions/00000000-0000-4000-8000-000000000000');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Risk decision not found' }),
  ).toBeVisible();
  await expect(page.getByRole('alert').first()).toContainText('not available to you');
});

test('a refused trade links straight to its decision', async ({ page }) => {
  await register(page);
  await signalLink(page, await showTriggeredSignal(page)).click();
  const entry = page.getByTestId('paper-entry-mock');
  await entry.getByLabel('Quantity (contracts)').fill('90000');
  await entry.getByRole('checkbox').check();
  await entry.getByRole('button', { name: 'Open paper position' }).click();
  await page.getByRole('link', { name: 'See every check and input of this decision' }).click();
  await expect(page).toHaveURL(/\/decisions\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Rejected; no order was created.')).toBeVisible();
});

test('the timeline leads to each part of the report, its decision and back', async ({ page }) => {
  await register(page);
  const r = await enter(page, '100');
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await page.goto(`/reports/${r.body.reportId}`);
  const timeline = page.getByRole('region', { name: 'Report timeline (table)' });
  await expect(timeline).toBeVisible();
  await expect(timeline).not.toContainText('user:');
  for (const [name, id] of [
    ['Snapshot', 'snapshot'],
    ['Evidence', 'evidence'],
    ['Estimate', 'estimate'],
    ['Order intent', 'intent'],
    ['Risk checks', 'risk'],
  ] as const) {
    await timeline.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`#${id}$`));
    await expect(page.locator(`#${id}`)).toBeInViewport();
  }
  await expect(page.locator('#evidence')).toContainText('Contradicts');
  for (const [name, prefix] of [
    ['Order', 'order'],
    ['Fill', 'fill'],
  ] as const) {
    await timeline.getByRole('link', { name, exact: true }).first().click();
    await expect(page.locator(`#${new URL(page.url()).hash.slice(1)}`)).toBeInViewport();
    expect(new URL(page.url()).hash).toMatch(new RegExp(`^#${prefix}-[0-9a-f-]{36}$`));
  }
  await timeline.getByRole('link', { name: 'Decision', exact: true }).first().click();
  await expect(page).toHaveURL(/\/decisions\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Every check passed.')).toBeVisible();
  await page.getByRole('link', { name: 'Open the Trade Decision Report' }).click();
  await expect(page).toHaveURL(/\/reports\/.+#order-/);
  await expect(page.locator(`#${new URL(page.url()).hash.slice(1)}`)).toBeInViewport();
});

test('the report says what the other outcome and not trading would have meant', async ({
  page,
}) => {
  await register(page);
  const r = await enter(page, '100');
  await page.goto(`/reports/${r.body.reportId}`);
  const s = page.getByTestId('alternatives');
  await expect(s).toContainText('38.0% (1 − your estimate)');
  await expect(s).toContainText(/per contract/);
  const limits = s.getByRole('region', { name: 'Limits the trade had to pass (table)' });
  await expect(limits.locator('tr', { hasText: 'NET_EDGE_ABOVE_FLOOR' })).toContainText('at least');
  await expect(limits.locator('tr', { hasText: 'MARKET_NOT_PAST_CLOSE' })).toContainText(/\d days/);
  await expect(s).toContainText('Unavailable: Applies to scalp trades only');
  await expect(s).toContainText('Unavailable: Recorded for signal scalps only.');
  await expect(s).not.toContainText('Not recorded in this report version');
  await axe(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await noSidewaysScroll(page);
});

test('an older report opens and says which parts it never recorded', async ({ page }) => {
  await register(page);
  const r = await enter(page, '100');
  await page.route(/\/api\/reports\/[0-9a-f-]{36}$/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const k of ['exitBuffer', 'marketSignals', 'alternativeSide', 'noTrade'])
      delete body.preTrade[k];
    body.preTrade.schemaVersion = 'tdr-snapshot-v1';
    body.preTrade.unavailable = [];
    await route.fulfill({ response: res, json: body });
  });
  await page.goto(`/reports/${r.body.reportId}`);
  const s = page.getByTestId('alternatives');
  await expect(s.getByText('Not recorded in this report version.')).toHaveCount(5);
  await expect(s).not.toContainText('Unavailable:');
  await expect(page.getByRole('heading', { name: 'Risk controls at entry' })).toBeVisible();
});

test('withheld inputs are named as withheld, never shown as zero', async ({ page }) => {
  await register(page);
  const r = await enter(page, '5000');
  await page.route(/\/api\/decisions\/[0-9a-f-]{36}$/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    Object.assign(body.inputs, { probability: null, scalp: null, rationale: null, note: null });
    for (const k of ['book', 'probability', 'scalp', 'sizing']) body.evaluation[k] = null;
    body.priceDisplay = { allowed: false };
    body.signalRights = { allowed: false };
    await route.fulfill({ response: res, json: body });
  });
  await page.goto(`/decisions/${r.body.error.details.decisionId}`);
  await expect(page.getByTestId('decision-withheld')).toBeVisible();
  await expect(page.getByText('Net EV')).toHaveCount(0);
  await expect(page.getByText('Rejected; no order was created.')).toBeVisible();
});

for (const [width, theme] of [
  [390, 'dark'],
  [320, 'light'],
  [1280, 'dark'],
] as const)
  test(`records at ${width}px, ${theme}: axe passes and every column can be read without scrolling`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await register(page);
    const traded = await enter(page, '100');
    expect(traded.status, JSON.stringify(traded.body)).toBe(201);
    const refused = await enter(page, '50000');
    expect(refused.status).toBe(422);
    await page.setViewportSize({ width, height: 900 });
    await context.addCookies([
      { name: 'synodos_theme', value: theme, url: new URL(page.url()).origin },
    ]);
    for (const [path, records] of [
      ['/portfolio', 'Profit and loss by venue (table)'],
      ['/trades', 'Trade reports (table)'],
      ['/trades?tab=decisions', 'Decision log (table)'],
      [`/reports/${traded.body.reportId}`, 'Report timeline (table)'],
      [`/decisions/${refused.body.error.details.decisionId}`, 'Risk checks (table)'],
    ] as const) {
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const wrap = page.getByRole('region', { name: records });
      await expect(
        page.getByRole('navigation', { name: 'Main' }).locator('[aria-current]').first(),
      ).toBeVisible();
      await expect(wrap.getByRole('cell').first(), path).toBeVisible();
      if (width <= 390) {
        const r = await page.locator('.records').evaluateAll((all) =>
          all.map((el) => ({
            overflow: el.scrollWidth - el.clientWidth,
            unlabelled: [...el.querySelectorAll('td')].filter(
              (c) => !c.dataset.label && !c.hasAttribute('colspan'),
            ).length,
          })),
        );
        expect(r.length, path).toBeGreaterThan(0);
        expect(r, path).toEqual(r.map(() => ({ overflow: 0, unlabelled: 0 })));
      }
      await axe(page);
      await noSidewaysScroll(page);
    }
  });
