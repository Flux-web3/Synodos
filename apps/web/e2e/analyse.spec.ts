import { expect, test, type Page } from '@playwright/test';

/** The Analyse journey: text, manual, screenshot and catalogue entry points, and what must never happen. */

const PASSWORD = 'correct horse battery staple';
async function register(page: Page) {
  await page.goto('/register');
  await page
    .getByLabel('Email')
    .fill(`analyse-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
function watch(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

const TEXT = `Will Party A win the 2027 Freedonia election?
Yes 62¢
No 41¢
Resolves on 14 March 2027
Resolution criteria: Resolves YES if the national commission certifies Party A as the winner.
Source: Freedonia National Election Commission
Volume 12,000`;

test('paste → check → report → save → reopen → delete, with no invented estimate and nothing sent', async ({
  page,
}) => {
  const errors = watch(page);
  await register(page);
  const writes: string[] = [];
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET') writes.push(`${r.method()} ${r.url()}`);
    sent.push(decodeURIComponent(r.url()));
  });

  // From the box on Home.
  await page.getByRole('main').getByLabel('Analyse an event').fill('Will Party A win?');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(/\/analyse$/);
  await expect(page.getByLabel('Event or market text')).toHaveValue('Will Party A win?');

  await page.getByLabel('Event or market text').fill(TEXT);
  await page.getByRole('button', { name: 'Read the text' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(page.getByLabel('Question')).toHaveValue(
    'Will Party A win the 2027 Freedonia election?',
  );
  await expect(page.getByLabel('Deadline')).toHaveValue('2027-03-14');
  const yes = page.getByRole('group', { name: 'Outcome 1' });
  await expect(yes.getByLabel(/^Price/)).toHaveValue('62');
  await page.getByText('1 line(s) not used').click();
  await expect(page.getByText('Volume 12,000')).toBeVisible();

  // Extracted values cannot become a report until the user confirms them.
  await page.getByRole('button', { name: 'Build the report' }).click();
  await expect(page.getByTestId('analysis-review').getByRole('alert')).toContainText(
    'Confirm that you checked',
  );
  await yes.getByLabel('Your estimate, %').fill('155');
  await page.getByLabel(/I checked these values/).check();
  await page.getByRole('button', { name: 'Build the report' }).click();
  await expect(page.getByTestId('analysis-review').getByRole('alert')).toContainText(
    'numbers from 0 to 100',
  );
  await yes.getByLabel('Your estimate, %').fill('55');
  await yes.getByLabel('Low, %').fill('48');
  await yes.getByLabel('High, %').fill('61');
  await page.getByRole('button', { name: 'Add evidence' }).click();
  await page.getByLabel('What it says').fill('Two polls show a narrow lead');
  await page.getByRole('button', { name: 'Build the report' }).click();

  const report = page.getByTestId('analysis-report');
  await expect(report).toContainText('Supplied by you, not verified.');
  const row = report.getByRole('row', { name: /^Yes/ });
  await expect(row).toContainText('62.0%');
  await expect(row).toContainText('60.2%'); // 0.62 / 1.03
  await expect(row).toContainText('−7.0 pts');
  await expect(report).toContainText('Evidence points one way only');
  // SYNODOS must not present an estimate for an event its engine has not analysed.
  await expect(page.getByTestId('synodos-estimate')).toContainText('Not available for this event.');
  await expect(page.getByTestId('synodos-estimate')).not.toContainText('%');

  await report.getByRole('button', { name: 'Save on this device' }).click();
  await expect(report.getByRole('button', { name: 'Saved on this device' })).toBeDisabled();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    report.getByRole('button', { name: 'Export report' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^synodos-analysis-\d{4}-\d\d-\d\d\.md$/);

  await page.reload();
  const saved = page.getByTestId('saved-analyses');
  await saved
    .getByRole('button', { name: 'Will Party A win the 2027 Freedonia election?', exact: true })
    .click();
  await expect(
    page.getByTestId('analysis-report').getByRole('row', { name: /^Yes/ }),
  ).toContainText('55.0%');
  await page.getByRole('button', { name: 'New analysis' }).click();
  await saved.getByRole('button', { name: /^Delete analysis/ }).click();
  await expect(saved).toContainText('Nothing saved yet.');

  expect(writes, 'an analysis is never sent to the server').toEqual([]);
  // Only single search words leave the page, never the evidence or the full question.
  expect(sent.filter((u) => /narrow lead|Party A win/.test(u))).toEqual([]);
  expect(errors).toEqual([]);
});

test('a saved analysis is removed at sign-out', async ({ page }) => {
  await register(page);
  await page.goto('/analyse');
  await page.getByLabel('Event or market text').fill('Will it rain in Exampleville?');
  await page.getByRole('button', { name: 'Fill in by hand' }).click();
  await page.getByRole('button', { name: 'Build the report' }).click();
  await page.getByRole('button', { name: 'Save on this device' }).click();
  await expect(page.getByRole('button', { name: 'Saved on this device' })).toBeVisible();
  const stored = () =>
    page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('synodos.analyses.')));
  expect(await stored()).toHaveLength(1);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await stored()).toEqual([]);
});

test('a screenshot is shown locally, never uploaded, and wrong files are refused', async ({
  page,
}) => {
  const errors = watch(page);
  await register(page);
  await page.goto('/analyse');
  const writes: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && writes.push(r.url()));
  const input = page.getByLabel('Add an image to copy from');
  await input.setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(page.getByText('Use a PNG, JPEG or WebP image.')).toBeVisible();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  await input.setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
  const shot = page.getByRole('img', { name: /Your screenshot/ });
  await expect(shot).toBeVisible();
  await expect(page.getByText('SYNODOS cannot read images yet')).toBeVisible();
  await page.getByRole('button', { name: 'Fill in by hand' }).click();
  await expect(shot).toBeVisible(); // stays beside the form
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(shot).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('from a catalogue event: prefilled, marked simulated, compared with the engine estimate', async ({
  page,
}) => {
  await register(page);
  const id = await page.evaluate(async () => {
    const r = await fetch('/api/signals?strategy=PROBABILITY_VALUE&live=true&limit=1');
    return (await r.json()).items[0]?.propositionId as string;
  });
  await page.goto(`/discover/${encodeURIComponent(id)}`);
  await expect(page.getByTestId('event-estimate')).toContainText('Experimental and uncalibrated');
  await page.getByRole('main').getByRole('link', { name: 'Analyse', exact: true }).click();
  await expect(page.getByTestId('analysis-review')).toBeVisible();
  await expect(page.getByLabel('Question')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Build the report' }).click();
  await expect(page.getByTestId('analysis-report')).toContainText('Simulated market data.');
  await expect(page.getByTestId('synodos-estimate')).toContainText(/\d+\.\d% that it resolves YES/);
  await page.getByRole('button', { name: 'Remove link' }).click();
  await expect(page.getByTestId('synodos-estimate')).toContainText('Not available for this event.');
});
