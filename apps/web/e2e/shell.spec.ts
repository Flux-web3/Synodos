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
