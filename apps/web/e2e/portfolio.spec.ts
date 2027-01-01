import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'correct horse battery staple';

async function register(page: Page) {
  await page.goto('/register');
  await page
    .getByLabel('Email')
    .fill(`pf-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

/** A real paper entry through the web proxy, with the signed-in session. */
async function buy(page: Page) {
  const r = await page.evaluate(async () => {
    const res = await fetch('/api/paper/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-synodos-csrf': '1' },
      body: JSON.stringify({
        engine: 'PROBABILITY',
        tradeType: 'PROBABILITY_VALUE',
        marketId: 'mock-arvenia-election-2027',
        outcomeId: 'yes',
        quantity: '100',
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
          assumptions: ['Fictional scenario'],
          uncertainties: ['Timing of any vote'],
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
              stance: 'SUPPORTS',
              note: 'Coalition tension',
            },
          ],
        },
      }),
    });
    return { status: res.status, body: await res.text() };
  });
  expect(r.status, r.body).toBe(201);
}

const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' '))}`)).toEqual([]);
};
const kpi = (page: Page, label: string) =>
  page.locator('.figures > div', { has: page.locator('.kpi-label', { hasText: label }) });

/**
 * Some pages ask the same question twice. The assertions can be satisfied while a handler of page.route() still
 * reads the second answer; closing the page then takes that answer away and fails the test. So a test is over
 * only when its handlers are. An error in one of them still fails the test.
 */
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'wait' }));

test('portfolio: P&L by venue, market, strategy and version agrees with the totals', async ({
  page,
}) => {
  await register(page);
  await buy(page);
  await page.goto('/portfolio');
  const net = await kpi(page, 'Net P&L').locator('.kpi-value').innerText();
  expect(net).toMatch(/^−?\$\d/);
  for (const [button, row] of [
    ['Venue', 'mock'],
    ['Market', /Arvenia.* · mock$/],
    ['Strategy', /./],
  ] as const) {
    await page.getByRole('button', { name: button, exact: true }).click();
    const table = page.getByRole('region', { name: /^Profit and loss by/ });
    const first = table.locator('tbody tr').first();
    await expect(first.locator('td').first()).toContainText(row);
    await expect(first.locator('td').nth(1)).toHaveText(net);
    await expect(table.locator('tfoot td').nth(1)).toHaveText(net);
  }
  await page.getByRole('button', { name: /^Show versions of/ }).click();
  await expect(page.getByRole('cell', { name: /^Version / })).toBeVisible();
  await axe(page);

  // On a phone the group and its net P&L are visible before anybody scrolls the table.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const button of ['Venue', 'Market', 'Strategy', 'Simulator version']) {
    await page.getByRole('button', { name: button, exact: true }).click();
    const table = page.getByRole('region', { name: /^Profit and loss by .* \(table\)$/ });
    const [box, cell] = [
      (await table.boundingBox())!,
      (await table.locator('tbody tr').first().locator('td').nth(1).boundingBox())!,
    ];
    expect(cell.x + cell.width, button).toBeLessThanOrEqual(box.x + box.width);
  }
});

test('the pages around a trade fit the narrowest phone without scrolling sideways', async ({
  page,
}) => {
  await register(page);
  await buy(page);
  await page.goto('/dashboard');
  await expect(
    page.getByRole('region', { name: 'Risk decisions' }).getByRole('link', { name: /^entry, / }),
  ).toBeVisible();
  const report = (await page
    .getByRole('region', { name: 'Recent paper trades' })
    .getByRole('link', { name: /Arvenia/ })
    .getAttribute('href'))!;
  for (const url of ['/dashboard', '/portfolio', '/reports', '/trades?tab=decisions', report]) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url);
    await expect(page.getByRole('main')).toContainText(/Arvenia/i);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        `${url} at ${width}px`,
      ).toBe(0);
    }
  }
});

test('results of an older simulator version are shown apart and said not to be comparable', async ({
  page,
}) => {
  await register(page);
  await buy(page);
  const notices = page.getByTestId('execution-models');
  await page.goto('/portfolio');
  await page.getByRole('button', { name: 'Simulator version' }).click();
  const table = page.getByRole('region', { name: /^Profit and loss by simulator version/ });
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tbody tr')).toContainText('paper-book-walk-v3');
  await expect(table.locator('tbody tr')).toContainText('Used for new trades');
  await expect(notices).toHaveCount(0);
  const [id] = await page.evaluate(async () =>
    (await (await fetch('/api/reports')).json()).items.map((r: { reportId: string }) => r.reportId),
  );
  await page.goto(`/reports/${id}`);
  await expect(page.getByRole('region', { name: 'Orders' })).toContainText('paper-book-walk-v3');
  await expect(notices).toHaveCount(0);

  // Answers as they are with trades from before the correction (tested against the database in the API suite).
  const old = {
    current: 'paper-book-walk-v3',
    models: ['paper-book-walk-v1', 'paper-book-walk-v3'],
    comparable: false,
    note: 'These results are not directly comparable: older versions could sell the same bid twice.',
  };
  const change = (url: RegExp, edit: (b: Record<string, never>) => void) =>
    page.route(url, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      edit(body);
      await route.fulfill({ response: res, json: body });
    });
  type Any = Record<string, any>;
  await change(/\/api\/portfolio(\?|$)/, (p: Any) => {
    p.executionModels = old;
    if (!p.breakdown) return;
    p.breakdown.venue[0].executionModels = old.models;
    p.breakdown.executionModel.unshift({
      ...p.breakdown.executionModel[0],
      key: old.models[0],
      label: old.models[0],
      executionModels: [old.models[0]],
    });
  });
  await change(/\/api\/reports(\?|$)/, (r: Any) => {
    r.executionModels = old;
    r.items[0].executionModelIsCurrent = false;
  });
  await change(/\/api\/reports\/[^/]+$/, (r: Any) => (r.execution.models = old));
  for (const path of ['/portfolio', '/dashboard', '/trades', `/reports/${id}`]) {
    await page.goto(path);
    await expect(notices.first(), path).toContainText('Not directly comparable.');
    await expect(notices.first(), path).toContainText('the same bid twice');
    await axe(page);
  }
  await page.goto('/portfolio');
  await expect(
    page.getByRole('region', { name: 'Profit and loss by venue (table)' }),
  ).toContainText('2 simulator versions');
  await page.getByRole('button', { name: 'Simulator version' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await page.goto('/trades');
  await expect(page.getByRole('table', { name: 'Trade reports' })).toContainText('older simulator');
});

test('a missing price is shown as unavailable, never as a number; a thin book as partial', async ({
  page,
}) => {
  await register(page);
  await buy(page);
  let mode: 'MISSING' | 'PARTIAL' = 'MISSING';
  await page.route(/\/api\/portfolio(\?|$)/, async (route) => {
    const res = await route.fetch();
    const p = await res.json();
    const missing = mode === 'MISSING';
    const change = (g: Record<string, unknown>) =>
      Object.assign(
        g,
        missing
          ? { unrealizedPnl: null, netPnl: null, unpricedPositions: 1 }
          : { partiallyPricedPositions: 1 },
      );
    for (const g of [
      ...(p.breakdown?.venue ?? []),
      ...(p.breakdown?.market ?? []),
      ...(p.breakdown?.strategy ?? []),
      ...(p.breakdown?.executionModel ?? []),
    ])
      change(g);
    if (missing) {
      p.netPnl = null;
      Object.assign(p.unrealizedPnl, { value: null, complete: false, unpricedPositions: 1 });
      p.positions[0].mark = { kind: 'UNAVAILABLE', reason: 'NO_BIDS' };
    } else {
      p.unrealizedPnl.partiallyPricedPositions = 1;
      p.positions[0].mark.fullyLiquidatable = false;
    }
    await route.fulfill({ response: res, json: p });
  });

  await page.goto('/portfolio');
  await expect(kpi(page, 'Net P&L').locator('.kpi-value')).toHaveText('Unavailable');
  await expect(kpi(page, 'Unrealized P&L')).toContainText('1 of 1 open positions have no price');
  await expect(kpi(page, 'Realized P&L').first().locator('.kpi-value')).toContainText('$');
  const positions = page.getByRole('region', { name: 'Open positions (table)' });
  await expect(positions).toContainText('no buyers');
  await axe(page);
  await page.goto('/dashboard');
  await expect(kpi(page, 'Unrealized P&L').locator('.kpi-value')).toHaveText('Unavailable');

  mode = 'PARTIAL';
  await page.goto('/portfolio');
  await expect(kpi(page, 'Unrealized P&L')).toContainText('Partial valuation');
  await expect(kpi(page, 'Unrealized P&L').locator('.kpi-value')).toContainText('$');
  await expect(positions).toContainText('Partial valuation');
});

test('history: filters, totals, paging and export show the same trades', async ({ page }) => {
  await register(page);
  await buy(page);
  await buy(page);
  // One trade per page, so that the real cursor is used.
  await page.route(/\/api\/reports\?(?!.*limit=)/, (route) =>
    route.continue({ url: `${route.request().url()}&limit=1` }),
  );
  await page.goto('/trades');
  const rows = page.getByRole('table', { name: 'Trade reports' }).locator('tbody tr');
  const totals = page.getByLabel('Totals of the matching trades');
  await expect(page.getByTestId('load-more')).toHaveText('2 shown · end of list');
  await expect(rows).toHaveCount(2);
  await expect(totals).toContainText('Matching trades2');

  const form = page.getByRole('form', { name: 'Filter trades' });
  const apply = form.getByRole('button', { name: 'Apply' });
  const strategy = form.getByLabel('Strategy', { exact: true });
  await expect(form.getByLabel('Strategy version')).toBeDisabled();
  await form.getByLabel('Result').selectOption('Open');
  await form.getByLabel('Venue').selectOption('mock');
  await form.getByLabel('Category at entry').selectOption({ index: 1 });
  await strategy.selectOption({ index: 1 });
  await form.getByLabel('Simulator version').selectOption('paper-book-walk-v3');
  await form.getByLabel('Strategy version').selectOption({ index: 1 });
  const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
  await form.getByLabel('Opened from').fill(today);
  await form.getByLabel('Opened up to').fill(today);
  await apply.click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Open');
  const link = form.getByRole('link', { name: 'Export matching trades (CSV)' });
  await expect(link).toHaveAttribute('href', /result=OPEN.*strategyVersion=/);
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const csv = readFileSync(await download.path(), 'utf8')
    .trim()
    .split('\n');
  expect(csv).toHaveLength(3);
  expect(csv[0]).toContain('strategy_version,result,corrections_included_in_realized');
  await axe(page);

  await form.getByLabel('Result').selectOption('Win');
  await apply.click();
  await expect(page.getByText('No trades match these filters.')).toBeVisible();
  await expect(totals).toContainText('Matching trades0');
});
