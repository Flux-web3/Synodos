import { expect, test, type Page } from '@playwright/test';
import { resolveMarketCli, runWorkerOnce, sql, unresolvedMarket } from './fixtures';

/**
 * Build 6 — the closed paper loop, end to end, with database verification at every step:
 * forecast → paper trade → durable intent (queued) → worker → fill + ledger → SYNTHETIC resolution
 * (operator CLI) → settlement (worker, re-delivered) → report SETTLED → scored → analytics API → UI.
 */
const PASSWORD = 'correct horse battery staple';

async function register(page: Page): Promise<string> {
  const e = `e2e-loop-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  await page.goto('/register');
  await page.getByLabel('Email').fill(e);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return e;
}

test('closed paper loop: forecast → durable execution → synthetic resolution → settlement → scoring', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const email = await register(page);
  const [user] = await sql<{ id: string }>(
    `SELECT id FROM users WHERE email_normalized = lower($1)`,
    [email],
  );
  const market = await unresolvedMarket();

  // 1. Forecast at the explicit boundary: recorded once, however often the button is pressed.
  await page.goto(`/probability?marketId=${market}`);
  await expect(page.getByLabel('Limit price')).not.toHaveValue('');
  // The synthetic price changes every minute. A limit above it keeps the trade possible if that happens here.
  const ask = Number(await page.getByLabel('Limit price').inputValue());
  await page.getByLabel('Limit price').fill((ask + 0.05).toFixed(2));
  await page.getByLabel(/Your probability/).fill('0.62');
  await page.getByRole('button', { name: 'Record forecast' }).click();
  await expect(page.getByTestId('forecast-recorded')).toContainText('0.62');
  await page.getByRole('button', { name: 'Forecast recorded' }).click(); // a re-submit with the same inputs
  const forecasts = await sql<{ id: string; source: string; probability_yes: string }>(
    `SELECT id, source, probability_yes::text FROM user_forecasts WHERE user_id = $1`,
    [user!.id],
  );
  expect(forecasts).toHaveLength(1);
  expect(forecasts[0]).toMatchObject({
    source: 'PROBABILITY_WORKSPACE',
    probability_yes: '0.62000000',
  });

  // 2. Paper trade whose execution must wait for the worker: the queue has no capacity right now.
  await sql(
    `INSERT INTO queue_limits (queue, max_running) VALUES ('paper:exec', 0)
     ON CONFLICT (queue) DO UPDATE SET max_running = 0`,
  );
  try {
    await page.getByLabel('Quantity (contracts)').fill('20');
    await page.getByLabel(/Exit \/ invalidation conditions/).fill('Exit if the thesis breaks');
    await page.getByRole('button', { name: /^Preview/ }).click();
    await expect(page.getByRole('heading', { name: 'Risk decision' })).toBeVisible();
    await page.getByLabel(/Thesis summary/).fill('Synthetic fixture thesis for the paper loop.');
    await page.getByLabel(/Reasons for/).fill('Synthetic reason for');
    await page.getByLabel(/Reasons against/).fill('Synthetic reason against');
    await page.getByLabel(/Entry conditions/).fill('Net edge after fees');
    await page.getByLabel(/Stop conditions/).fill('Exit below 0.05');
    await page.getByRole('button', { name: 'Submit paper trade' }).click();
    await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('execution-pending')).toBeVisible();
    await expect(page.getByText('PENDING EXECUTION', { exact: true })).toBeVisible();
  } finally {
    await sql(`DELETE FROM queue_limits WHERE queue = 'paper:exec'`);
  }
  const reportId = page.url().split('/').pop()!;
  const [order] = await sql<{ id: string; status: string }>(
    `SELECT o.id, o.status FROM orders o WHERE o.report_id = $1`,
    [reportId],
  );
  expect(order!.status).toBe('AUTHORIZED'); // durable intent recorded, nothing executed
  const [job] = await sql<{ status: string; queue: string }>(
    `SELECT status, queue FROM jobs WHERE dedupe_key = $1`,
    [`paper-exec:${order!.id}`],
  );
  expect(job).toEqual({ status: 'QUEUED', queue: 'paper:exec' });
  const [link] = await sql<{ forecast_id: string }>(
    `SELECT forecast_id FROM trade_reports WHERE id = $1`,
    [reportId],
  );
  expect(link!.forecast_id).toBe(forecasts[0]!.id); // authorized by the recorded forecast

  // 3. The worker executes it; the report page (polling) shows the fill without a reload.
  runWorkerOnce('EXECUTE_PAPER_ORDER');
  await expect(page.getByText('OPEN', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('cell', { name: 'TradeReportFirstFill' })).toBeVisible();
  const [exec] = await sql<{ status: string; attempts: number; fills: number; ledger: number }>(
    `SELECT j.status, j.attempts,
            (SELECT count(*)::int FROM fills WHERE order_id = $1) AS fills,
            (SELECT count(*)::int FROM ledger_entries WHERE order_id = $1) AS ledger
       FROM jobs j WHERE j.dedupe_key = $2`,
    [order!.id, `paper-exec:${order!.id}`],
  );
  expect(exec!.status).toBe('SUCCEEDED');
  expect(exec!.fills).toBeGreaterThan(0);
  expect(exec!.ledger).toBeGreaterThan(0);

  // 4. SYNTHETIC resolution through the operator CLI (event + settlement job in one transaction).
  const out = resolveMarketCli([
    '--market',
    market,
    '--status',
    'RESOLVED',
    '--outcome',
    'yes',
    '--evidence',
    'e2e synthetic fixture',
  ]);
  expect(out).toContain('recorded SYNTHETIC resolution event');

  // 5. Settlement by the worker, then a re-delivery of the same job: exactly one payout.
  // The API's own pipeline (every 60 s) may claim the job first, so check the result, not who did it.
  runWorkerOnce('SETTLE_MARKET');
  await expect
    .poll(() =>
      sql(
        `SELECT j.status, (SELECT count(*)::int FROM market_settlements WHERE report_id = $2) AS settlements
           FROM jobs j WHERE j.kind = 'SETTLE_MARKET' AND j.payload->>'marketId' = $1`,
        [market, reportId],
      ),
    )
    .toEqual([{ status: 'SUCCEEDED', settlements: 1 }]);
  await sql(
    `UPDATE jobs SET status = 'QUEUED', attempts = 0, lease_token = NULL, run_after = now()
      WHERE kind = 'SETTLE_MARKET' AND payload->>'marketId' = $1`,
    [market],
  );
  runWorkerOnce('SETTLE_MARKET');
  const [settled] = await sql<{
    status: string;
    settlements: number;
    ledger_settlements: number;
    ledger_sum: string;
    realized: string;
  }>(
    `SELECT r.status,
            (SELECT count(*)::int FROM market_settlements WHERE report_id = r.id) AS settlements,
            (SELECT count(*)::int FROM ledger_entries WHERE report_id = r.id AND entry_type = 'SETTLEMENT') AS ledger_settlements,
            (SELECT sum(amount)::text FROM ledger_entries WHERE report_id = r.id) AS ledger_sum,
            (SELECT realized_pnl::text FROM positions WHERE report_id = r.id) AS realized
       FROM trade_reports r WHERE r.id = $1`,
    [reportId],
  );
  expect(settled).toMatchObject({ status: 'SETTLED', settlements: 1, ledger_settlements: 1 });
  expect(Number(settled!.ledger_sum)).toBeCloseTo(Number(settled!.realized), 10); // Σ ledger = realized

  // 6. The report shows the settlement, labelled as simulated.
  await page.reload();
  await expect(page.getByText('SETTLED', { exact: true })).toBeVisible();
  await expect(page.getByTestId('settlement')).toContainText('SIMULATED OUTCOMES');
  await expect(page.getByTestId('settlement')).toContainText('RESOLVED');

  // 7. Scoring through the API: one scored forecast, Brier = (1 − 0.62)² = 0.1444.
  const api = await page.request.get('/api/analytics/forecasts', {
    headers: { 'x-synodos-csrf': '1' },
  });
  expect(api.status()).toBe(200);
  const a = await api.json();
  expect(a.label).toBe('SIMULATED OUTCOMES');
  expect(a.counts).toMatchObject({ total: 1, scored: 1, traded: 1 });
  expect(a.summary.brier).toBe('0.144400');

  // 8. And in the analytics UI.
  await page.getByRole('link', { name: 'Performance', exact: true }).click();
  await expect(page.getByTestId('simulated-outcomes')).toContainText('SIMULATED OUTCOMES');
  await expect(
    page.getByTestId('analytics-kpis').getByText('0.1444', { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('reliability-chart')).toBeVisible();
  await expect(page.getByTestId('reliability-table')).toContainText('60%–70%');
  await expect(page.getByTestId('analytics-warnings')).toContainText('Small sample');
  await expect(page.getByTestId('forecast-items')).toContainText(market);
  expect(errors).toEqual([]);
});

test('analytics: empty state for a new user, and another user’s forecasts are never shown', async ({
  page,
}) => {
  await register(page);
  await page.goto('/analytics');
  await expect(page.getByTestId('simulated-outcomes')).toBeVisible();
  await expect(page.getByText('No forecasts yet.')).toBeVisible();
  const r = await page.request.get('/api/analytics/forecasts', {
    headers: { 'x-synodos-csrf': '1' },
  });
  expect((await r.json()).counts.total).toBe(0);
});
