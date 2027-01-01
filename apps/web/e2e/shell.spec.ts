import { expect, test, type Page } from '@playwright/test';

/** Theme, global search, phone menu and first-run guidance. */

const PASSWORD = 'correct horse battery staple';
async function register(page: Page) {
  await page.goto('/register');
  await page
    .getByLabel('Email')
    .fill(`shell-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);

test('theme: follows the device, can be fixed, and survives a reload', async ({ page }) => {
  await register(page);
  await page.goto('/settings');
  await page.emulateMedia({ colorScheme: 'light' });
  const light = await background(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  const dark = await background(page);
  expect(dark).not.toBe(light);
  await page.locator('#display').getByRole('radio', { name: 'Light' }).check();
  expect(await background(page)).toBe(light);
  await page.reload();
  expect(await background(page)).toBe(light);
  await expect(page.locator('#display').getByRole('radio', { name: 'Light' })).toBeChecked();
  await page.locator('#display').getByRole('radio', { name: 'System' }).check();
  expect(await background(page)).toBe(dark);
});

test('header search opens matching events, and works again from the results', async ({ page }) => {
  await register(page);
  const box = page.getByRole('banner').getByLabel('Find an event');
  await box.fill('election');
  await box.press('Enter');
  await expect(page).toHaveURL(/\/discover\?q=election$/);
  await expect(page.getByTestId('discover-search')).toHaveValue('election');
  await expect(page.locator('.catalog-item').first()).toContainText(/election/i);
  await box.fill('QX001');
  await box.press('Enter');
  await expect(page.getByTestId('discover-search')).toHaveValue('QX001');
  await expect(page.locator('.catalog-item').first()).toContainText('QX001');
});

test('phone: the More menu reaches every destination, traps focus and can sign out', async ({
  page,
}) => {
  await register(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const more = page.getByRole('button', { name: 'More' });
  await more.click();
  const menu = page.getByRole('dialog');
  for (const name of ['Watchlist', 'Alerts', 'Portfolio', 'Performance', 'Settings'])
    await expect(menu.getByRole('link', { name, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await more.click();
  await menu.getByRole('link', { name: 'Portfolio', exact: true }).click();
  await expect(page).toHaveURL(/\/portfolio$/);
  await expect(menu).toBeHidden();
  await more.click();
  await menu.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
});

test('getting started reflects real state and stays hidden once dismissed', async ({ page }) => {
  await register(page);
  const start = page.getByTestId('getting-started');
  await expect(start).toContainText('0 of 5 done');
  await page.goto('/discover');
  await page.locator('.catalog-item').first().getByRole('button', { name: /Watch/ }).click();
  await expect(page.locator('.catalog-item').first()).toContainText('★ Watching');
  await page.goto('/dashboard');
  await expect(start).toContainText('1 of 5 done');
  await start.getByRole('button', { name: 'Hide' }).click();
  await page.reload();
  await expect(page.getByTestId('home-estimates')).toContainText('%');
  await expect(start).toHaveCount(0);
});

test('markets can be sorted by price, with missing values last', async ({ page }) => {
  await register(page);
  await page.goto('/markets');
  const table = page.getByRole('table', { name: 'Markets' });
  await table.getByRole('button', { name: 'YES ask' }).click();
  await expect(table.getByRole('columnheader', { name: 'YES ask' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  const asks = (await table.locator('tbody tr td:nth-child(3)').allTextContents()).map((t) =>
    t === '—' ? Infinity : Number(t),
  );
  expect(asks.length).toBeGreaterThan(2);
  expect(asks).toEqual([...asks].sort((a, b) => a - b));
});

test('phone: the current section tab is scrolled into view', async ({ page }) => {
  await register(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/reports');
  await expect(
    page
      .getByRole('navigation', { name: 'Portfolio' })
      .getByRole('link', { name: 'Trade reports' }),
  ).toBeInViewport({ ratio: 0.95 }); // sub-pixel rounding at the edge
});

/** Console errors include every inline style or script the content security policy blocks. */
function consoleErrors(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => {
    // The browser itself logs the 404 status these pages are meant to have.
    if (m.type() === 'error' && !/status of 404/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

test('an unknown address gets a page with a way back, and nothing is blocked by the CSP', async ({
  page,
}) => {
  await register(page); // signed out, every address leads to sign-in
  const errors = consoleErrors(page);
  const res = await page.goto('/no-such-page');
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to Home' })).toHaveAttribute(
    'href',
    '/dashboard',
  );
  expect(errors).toEqual([]);
});

test('a missing record says what is missing and links to its list', async ({ page }) => {
  await register(page);
  const errors = consoleErrors(page);
  const id = '00000000-0000-4000-8000-000000000000';
  for (const [path, heading, back] of [
    ['/markets/no-such-market', 'Market not found', '/markets'],
    [`/signals/${id}`, 'Signal not found', '/signals'],
    [`/reports/${id}`, 'Trade report not found', '/reports'],
    [`/decisions/${id}`, 'Risk decision not found', '/trades?tab=decisions'],
    ['/discover/no-such-event', 'Event not found', '/discover'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page.getByRole('main').locator(`a[href="${back}"]`)).toBeVisible();
  }
  expect(errors).toEqual([]);
});

for (const width of [390, 320]) {
  test(`phone (${width}px): every column of a table is readable without sideways scrolling`, async ({
    page,
  }) => {
    await register(page);
    await page.setViewportSize({ width, height: 844 });
    for (const path of ['/markets', '/settings']) {
      await page.goto(path);
      const wrap = page.locator('.records').first();
      await expect(wrap.locator('td').first()).toBeVisible();
      const r = await wrap.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const cells = [...el.querySelectorAll('td')];
        return {
          overflow: el.scrollWidth - el.clientWidth,
          outside: cells.filter((c) => c.getBoundingClientRect().right > box.right + 1).length,
          unlabelled: cells.filter((c) => !c.dataset.label && !c.hasAttribute('colspan')).length,
          page: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(r, path).toEqual({ overflow: 0, outside: 0, unlabelled: 0, page: 0 });
      // Laid out as blocks, it is still a table to assistive technology.
      await expect(wrap.getByRole('table')).toBeVisible();
      expect(await wrap.getByRole('columnheader').count()).toBeGreaterThan(2);
      expect(await wrap.getByRole('cell').count()).toBeGreaterThan(2);
    }
  });
}

test('watchlist shows each event’s estimate beside the ask for the same side', async ({ page }) => {
  await register(page);
  await page.goto('/signals');
  await page.getByRole('tab', { name: 'All current' }).click();
  await page.getByLabel('Strategy').selectOption('PROBABILITY_VALUE');
  const signal = page
    .getByTestId('signal-card')
    .filter({ hasText: /Estimate, (YES|NO)/ })
    .first();
  await signal.locator('[data-testid^="watch-"]').click();
  await expect(signal.locator('[data-testid^="watch-"]')).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/watchlist');
  const card = page.locator('[data-testid^="proposition-"]').first();
  const side = (await card.locator('dt', { hasText: /Estimate, (YES|NO)/ }).textContent())!.split(
    ', ',
  )[1];
  await expect(card.getByText(`Market ask, ${side}`)).toBeVisible();
});

test('a list that fails to load says so, never that it is empty, and can be retried', async ({
  page,
}) => {
  await register(page);
  for (const [path, request, empty] of [
    ['/discover', '**/api/propositions*', /No events match/],
    ['/signals', '**/api/signals*', /No signals/],
    ['/markets', '**/api/markets*', /No markets match/],
    ['/reports', '**/api/reports*', /No (trade )?reports/],
    ['/alerts', '**/api/alerts?*', /No alerts yet/],
  ] as const) {
    await page.route(request, (r) => r.fulfill({ status: 500, body: '{}' }));
    await page.goto(path);
    const main = page.getByRole('main');
    await expect(main.getByRole('alert').first(), path).toBeVisible();
    await expect(main.getByText(empty), path).toHaveCount(0);
    await page.unroute(request);
    await main.getByRole('button', { name: 'Try again' }).first().click();
    await expect(main.getByRole('alert'), path).toHaveCount(0);
  }
});
