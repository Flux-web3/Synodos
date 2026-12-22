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
  page.locator('.card', { has: page.locator('.kpi-label', { hasText: label }) });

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
    ['Market', /Arvenia/],
    ['Strategy', /./],
  ] as const) {
    await page.getByRole('button', { name: button, exact: true }).click();
    const table = page.getByRole('region', { name: /^Profit and loss by/ });
    const first = table.locator('tbody tr').first();
    await expect(first).toContainText(row);
    await expect(first.locator('td').nth(5)).toHaveText(net);
    await expect(table.locator('tfoot td').nth(4)).toHaveText(net);
  }
  await page.getByRole('button', { name: /^Show versions of/ }).click();
  await expect(page.getByRole('cell', { name: /^Version / })).toBeVisible();
  await axe(page);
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
