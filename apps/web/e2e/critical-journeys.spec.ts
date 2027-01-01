import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'correct horse battery staple';
const email = () => `e2e-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;

async function register(page: Page): Promise<string> {
  const e = email();
  await page.goto('/register');
  await page.getByLabel('Email').fill(e);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return e;
}

/**
 * Fail the test on browser console errors, including CSP violations ("Refused to …") and uncaught
 * exceptions. Chrome's network log for an expected 4xx (e.g. a deliberately wrong password) is ignored;
 * those responses are asserted explicitly in the tests.
 */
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

test('auth screens collect only SYNODOS credentials — never venue logins or keys', async ({
  page,
}) => {
  for (const path of ['/login', '/register']) {
    await page.goto(path);
    await expect(page.getByText(/not a (login to any )?prediction-market venue/)).toBeVisible();
    const fields = await page
      .locator('input:not([type=hidden])')
      .evaluateAll((els) =>
        els.map((e) => `${(e as HTMLInputElement).name} ${(e as HTMLInputElement).type}`),
      );
    for (const f of fields)
      expect(f).toMatch(/^(email email|password password|confirm password|displayName text)$/);
    const html = (await page.content()).toLowerCase();
    expect(html).not.toMatch(
      /seed phrase\W*<\/label|private key\W*<\/label|venue password\W*<\/label|connect wallet/,
    );
  }
});

test('protected pages redirect to sign-in when unauthenticated', async ({ page }) => {
  for (const path of ['/dashboard', '/portfolio', '/reports', '/settings']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login/);
  }
});

test('registration, dashboard labelling, sign-out and sign-in', async ({ page }) => {
  const errors = watchConsole(page);
  const e = await register(page);
  await expect(page.getByText('PAPER / SIMULATED').first()).toBeVisible();
  await expect(page.getByText('Simulated market data.')).toBeVisible();
  await expect(page.getByText('$10,000.00', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Email').fill(e);
  await page.getByLabel('Password').fill('wrong password here');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('form').getByRole('alert')).toContainText('Invalid email or password');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(errors).toEqual([]);
});

test('responses carry a strict nonce-based CSP', async ({ page }) => {
  const res = await page.goto('/login');
  const csp = res!.headers()['content-security-policy']!;
  expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  expect(csp).not.toContain('unsafe-inline');
  expect(csp).toContain("frame-ancestors 'none'");
  // Behind an HTTPS edge (Vercel sets x-forwarded-proto) mixed content is upgraded as well.
  const https = await page.request.get('/login', { headers: { 'x-forwarded-proto': 'https' } });
  expect(https.headers()['content-security-policy']).toContain('upgrade-insecure-requests');
});

test('probability trade: preview → frozen report → paper fill → exit → closed report', async ({
  page,
}) => {
  const errors = watchConsole(page);
  await register(page);

  await page.getByRole('link', { name: 'Discover', exact: true }).click();
  await page.getByRole('link', { name: 'Markets', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Markets' })).toContainText('fictional');
  await page.getByRole('link', { name: /\(fictional\) Republic of Arvenia/ }).click();
  await expect(page.getByRole('heading', { name: /Republic of Arvenia/ })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Probability workspace' }).click();
  await expect(page.getByLabel('Market')).not.toHaveValue('');

  await expect(page.getByLabel('Limit price')).not.toHaveValue('');
  // The synthetic price changes every minute. A limit above it keeps the trade possible if that happens here.
  await page.getByLabel('Limit price').fill('0.50');
  await page.getByLabel(/Your probability/).fill('0.62');
  await page.getByLabel('Quantity (contracts)').fill('100');
  await page
    .getByLabel(/Exit \/ invalidation conditions/)
    .fill('Exit if the coalition agreement is reaffirmed');
  await page.getByRole('button', { name: /^Preview/ }).click();
  await expect(page.getByRole('heading', { name: 'Risk decision' })).toBeVisible();
  await expect(page.getByText('Net EV', { exact: true })).toBeVisible();
  const shared = page.getByText(
    /^All paper portfolios of all users share these offers, first come, first served\./,
  );
  await expect(shared).toContainText('Another entry can still come before yours');
  const submit = page.getByRole('button', { name: 'Submit paper trade' });
  await expect(submit).toBeDisabled(); // rationale incomplete

  await page.getByLabel(/Thesis summary/).fill('Coalition instability raises snap-election odds.');
  await page.getByLabel(/Reasons for/).fill('Coalition partner threatened to leave');
  await page.getByLabel(/Reasons against/).fill('Government still leads polls');
  await page.getByLabel(/Entry conditions/).fill('Net edge ≥ 0.01 after fees');
  await page.getByLabel(/Stop conditions/).fill('Exit below 0.30');
  await page.getByRole('button', { name: 'Add evidence' }).click();
  await page.getByLabel('Title').fill('Fictional gazette report');
  await page.getByLabel('URL').fill('https://example.com/gazette');
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Snapshot integrity: VERIFIED')).toBeVisible();
  await expect(page.getByText('OPEN', { exact: true })).toBeVisible();
  await expect(page.getByText('USER_ESTIMATE')).toBeVisible();
  await expect(shared).toBeVisible();
  await expect(page.getByRole('cell', { name: 'TradeReportEntrySnapshotFrozen' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'TradeReportFirstFill' })).toBeVisible();
  await expect(page.getByText('Fictional gazette report')).toBeVisible();

  // Exit the full position from the report page.
  await page.getByLabel('Minimum price').fill('0.01');
  await page.getByRole('button', { name: /Submit paper exit/ }).click();
  await expect(page.getByText('CLOSED', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('cell', { name: /^Position closed TradeReportClosed$/ }),
  ).toBeVisible();
  await expect(page.getByText('Snapshot integrity: VERIFIED')).toBeVisible();

  // History, decision log and portfolio reflect the lifecycle.
  await page.getByRole('link', { name: 'Portfolio', exact: true }).click();
  await page.getByRole('link', { name: 'Trade history' }).click();
  await expect(page.getByRole('table', { name: 'Trade reports' })).toContainText('CLOSED');
  await page.getByRole('tab', { name: 'Decision log' }).click();
  await expect(page.getByRole('table', { name: 'Decision log' })).toContainText('AUTHORIZED EXIT');
  await page.getByRole('link', { name: 'Portfolio' }).click();
  await expect(page.getByText('No open positions.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('scalp entries are blocked by default and the reason is explained', async ({ page }) => {
  await register(page);
  await page.goto('/scalp?marketId=mock-mockcoin-100k-2027');
  await expect(page.getByRole('table', { name: 'Executable book order book' })).toBeVisible();
  await page.getByLabel('Take-profit exit price').fill('0.09');
  await page.getByLabel(/Stop exit price/).fill('0.02');
  await page.getByLabel('Entry limit price').fill('0.10');
  await page.getByRole('button', { name: /Preview round trip/ }).click();
  await expect(page.getByText('Round-trip economics (pre-trade estimate)')).toBeVisible();
  await expect(
    page.getByText(/All paper portfolios of all users share these offers/),
  ).toBeVisible();
  await expect(page.getByText('REJECT', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Scalp entries are off by default. Enable them in Settings → Risk policy.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit paper trade' })).toBeDisabled();
});

test('settings: risk policy versioning and venue permissions', async ({ page }) => {
  await register(page);
  await page.goto('/settings');
  await expect(page.getByText('version 1')).toBeVisible();
  await page.getByLabel(/Max spread/).fill('0.04');
  await page.getByRole('button', { name: 'Save new policy version' }).click();
  await expect(page.getByText('version 2')).toBeVisible();
  // Preferences have a real effect: the time zone drives every displayed timestamp.
  await page.getByLabel(/Time zone/).fill('Asia/Tokyo');
  // Wait for the preferences save itself: the risk-policy section's "Saved" is already visible, so
  // waiting on the text alone raced the navigation below against the PUT.
  const prefsSaved = page.waitForResponse(
    (r) => r.url().endsWith('/api/settings/preferences') && r.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'Save preferences' }).click();
  expect((await prefsSaved).ok()).toBe(true);
  await page.goto('/markets');
  await expect(page.getByRole('table', { name: 'Markets' })).toContainText('GMT+9');
  await page.goto('/settings');
  const venues = page.locator('#venues');
  await expect(venues).toContainText('Polymarket');
  await expect(venues).toContainText('Kalshi');
  await expect(venues).toContainText('Research monitoring only');
  await expect(venues).toContainText('REVIEW REQUIRED');
});

test('the API refuses direct calls that bypass the web proxy', async ({ request }) => {
  test.skip(process.env.E2E_API_MODE === 'embedded', 'embedded mode has no API listener at all');
  const direct = await request.get('http://127.0.0.1:4100/auth/session');
  expect(direct.status()).toBe(403);
  const health = await request.get('http://127.0.0.1:4100/health/ready');
  expect(await health.json()).toEqual({ status: 'ready' });
});

test('the web proxy asserts the trusted client IP, so auth rate limits are per end user', async ({
  request,
}) => {
  const attempt = (ip: string) =>
    request.post('/api/auth/login', {
      headers: { 'x-synodos-csrf': '1', origin: 'http://localhost:3100', 'x-forwarded-for': ip },
      data: { email: 'nobody@example.com', password: 'not the right password' },
    });
  const first = await attempt('203.0.113.77');
  const second = await attempt('203.0.113.77');
  expect(first.status()).toBe(401);
  const r1 = Number(first.headers()['x-ratelimit-remaining']);
  const r2 = Number(second.headers()['x-ratelimit-remaining']);
  expect(r2).toBe(r1 - 1); // same end user → same bucket
  const other = await attempt('203.0.113.78');
  expect(Number(other.headers()['x-ratelimit-remaining'])).toBe(r1); // different user → fresh bucket
});

test('password reset never claims an email was sent when no mail provider exists', async ({
  page,
}) => {
  // Local/test API: console delivery exists, so the form is offered.
  await page.goto('/forgot-password');
  await expect(page.getByRole('button', { name: 'Send reset link' })).toBeEnabled();
  await expect(page.getByTestId('reset-email-unavailable')).toHaveCount(0);

  // Deployed zero-cost staging: the API reports no delivery. Emulate that response at the browser.
  await page.route('**/api/auth/capabilities', (route) =>
    route.fulfill({ status: 200, json: { passwordResetEmail: false } }),
  );
  await page.goto('/forgot-password');
  await expect(page.getByTestId('reset-email-unavailable')).toContainText(
    'not available in this environment',
  );
  await expect(page.getByRole('button', { name: 'Send reset link' })).toHaveCount(0);
  await expect(page.getByText('a reset link has been sent')).toHaveCount(0);

  // A capability lookup failure is treated as "no delivery" (fail closed).
  await page.route('**/api/auth/capabilities', (route) => route.abort());
  await page.goto('/forgot-password');
  await expect(page.getByTestId('reset-email-unavailable')).toBeVisible();
});
