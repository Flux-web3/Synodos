import { expect, test, type Page } from '@playwright/test';
import { enterableNow, showTriggeredSignal, signalCard, signalLink } from './fixtures';

const PASSWORD = 'correct horse battery staple';
const email = () => `e2e-sig-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;

async function register(page: Page): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Email').fill(email());
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text()))
      return;
    errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Signals are produced by the pipeline at startup (server) or on first request (serverless). */
async function openSignalsUntil(page: Page, filter: string, title: RegExp, search: string) {
  await expect(async () => {
    await page.goto('/signals');
    await page.getByRole('tab', { name: filter }).click();
    // The feed is paged and the universe is larger than one page: narrow it like a user would.
    await page.getByRole('searchbox', { name: 'Search' }).fill(search);
    await expect(page.getByTestId('signal-card').filter({ hasText: title }).first()).toBeVisible({
      timeout: 3_000,
    });
  }).toPass({ timeout: 45_000 });
}

test('signal → per-venue comparison → paper entry → Trade Decision Report with the frozen signal', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors = watchConsole(page);
  await register(page);
  const signal = await showTriggeredSignal(page, 'EQUIVALENT', enterableNow(page));
  await expect(page.getByText('Experimental, synthetic, paper only.')).toBeVisible();
  await expect(signalCard(page, signal)).toContainText('Probability / value');
  await expect(signalLink(page, signal)).toHaveText(signal.title);
  await signalLink(page, signal).click();
  await expect(page).toHaveURL(/\/signals\/[0-9a-f-]{36}$/);

  // Two venues, each from its own book: different best asks, labelled match grades.
  const mockRow = page.getByTestId('action-mock');
  const altRow = page.getByTestId('action-mock_alt');
  await expect(mockRow).toContainText('EXACT');
  await expect(altRow).toContainText('EQUIVALENT');
  await expect(page.getByText('Your venue eligibility')).toBeVisible();
  await expect(page.getByText('No venue order routing exists in this release')).toBeVisible();

  const entry = page.getByTestId('paper-entry-mock');
  await expect(entry.getByRole('button', { name: 'Open paper position' })).toBeDisabled();
  await entry.getByRole('checkbox').check();
  await entry.getByRole('button', { name: 'Open paper position' }).click();
  const result = page.getByTestId('paper-entry-result');
  await expect(result).toContainText('(simulated)');
  await result.getByRole('link', { name: 'Open the Trade Decision Report' }).click();
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}$/);
  const frozen = page.getByTestId('report-signal');
  await expect(frozen).toContainText('PROBABILITY_VALUE');
  await expect(frozen).toContainText(signal.listingId);
  await expect(page.getByText('SIGNAL_MODEL_EXPERIMENTAL').first()).toBeVisible();
  // What came from the signal is not presented as the reader's own opinion.
  await expect(page.getByRole('heading', { name: 'Assumptions of the signal' })).toBeVisible();
  await expect(page.getByText('from the signal.')).toBeVisible();
  await expect(page.getByText(/Your assumptions|user-stated|as you stated it/)).toHaveCount(0);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const over = await page.evaluate(() => ({
      px: document.documentElement.scrollWidth - window.innerWidth,
      by: [...document.querySelectorAll('main *')]
        .filter(
          (e) =>
            e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest('.table-wrap'),
        )
        .map((e) => `${e.tagName}: ${e.textContent?.slice(0, 40)}`)
        .slice(0, 5),
    }));
    expect(over, `${width}px`).toEqual({ px: 0, by: [] });
  }
  expect(errors).toEqual([]);
});

test('restricted and stale sources are NO TRADE with reasons; withheld details offer no entry', async ({
  page,
}) => {
  await register(page);
  await openSignalsUntil(page, 'No trade', /SYN on Exchange Z/, 'SYN');
  const z = page
    .getByTestId('signal-card')
    .filter({ hasText: /SYN on Exchange Z/ })
    .filter({ hasText: 'Probability / value' })
    .first();
  await expect(z).toContainText('Withheld (display rights)');
  await expect(z).toContainText('Rights to compute on this data source are unknown');
  const stale = page
    .getByTestId('signal-card')
    .filter({ hasText: /SYN index ≥ 40\.00/ })
    .filter({ hasText: 'Probability / value' })
    .first();
  await expect(stale).toContainText('stale');
  await z.getByRole('link').first().click();
  await expect(page.getByText('Details are withheld because display rights')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open paper position' })).toHaveCount(0);
  await expect(
    page.getByText(/Paper entry is only available while the signal is ENTRY TRIGGERED/),
  ).toBeVisible();
});

test('watchlist, venue match grades and opt-in alert preferences persist', async ({ page }) => {
  await register(page);
  // Build 3: the full catalogue lives in Discover; the watchlist shows only what the user watches.
  await expect(async () => {
    await page.goto('/discover');
    await page.getByTestId('discover-search').fill('MCK');
    await expect(page.getByTestId('proposition-prop-mck-lt-1300-2027-03-31')).toBeVisible({
      timeout: 3_000,
    });
  }).toPass({ timeout: 45_000 });
  const prop = page.getByTestId('proposition-prop-mck-lt-1300-2027-03-31');
  await expect(prop).toContainText('RELATED');
  await expect(prop).toContainText('EXACT');
  await prop.getByRole('button', { name: '☆ Watch' }).click();
  await expect(prop.getByRole('button', { name: '★ Watching' })).toBeVisible();
  await page.goto('/alerts');
  await expect(page.getByTestId('alerts-enabled')).not.toBeChecked(); // off by default
  await page.getByTestId('alerts-enabled').check();
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('alerts-enabled')).toBeChecked();
  await page.goto('/watchlist');
  await expect(
    page
      .getByTestId('proposition-prop-mck-lt-1300-2027-03-31')
      .getByRole('button', { name: '★ Watching' }),
  ).toBeVisible();
});

test('performance page labels synthetic, uncalibrated results', async ({ page }) => {
  await register(page);
  await page.goto('/performance');
  await expect(page.getByText('SYNTHETIC / PAPER.')).toBeVisible();
  await expect(page.getByText(/has not been calibrated/)).toBeVisible();
  await expect(page.getByTestId('perf-REPLAY')).toBeVisible();
});

test('mobile: signal feed and detail fit a phone screen; another user sees none of my paper positions', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  await register(page);
  await showTriggeredSignal(page);
  const overflow = async () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBeLessThanOrEqual(1);
  await page.getByTestId('signal-card').first().getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'Venues' })).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(1);
  await expect(page.getByText(/Your paper position/)).toHaveCount(0);
  await ctx.close();
});
