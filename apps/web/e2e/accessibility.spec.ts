import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  enterableNow,
  insertAlert,
  showTriggeredSignal,
  signalLink,
  triggeredSignal,
} from './fixtures';

/**
 * Build 4 Workstream D — automated accessibility regression. axe-core (WCAG 2.0/2.1/2.2 A+AA rules plus
 * best practices) on every route and on the states users meet (loading/error, offline, alerts present,
 * validation errors, phone width), plus keyboard-only, landmark, title, reflow and reduced-motion checks.
 * Automated checks find a subset of WCAG failures; the manual screen-reader matrix is in
 * docs/accessibility.md and remains outstanding.
 */

const PASSWORD = 'correct horse battery staple';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function axe(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const found = r.violations.map(
    (v) =>
      `${where} · ${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
  );
  expect(found, `axe violations on ${where}`).toEqual([]);
}

async function register(page: Page): Promise<string> {
  const email = `a11y-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return email;
}

/** Path, document title, and the main-navigation destination that is current there. */
const APP_ROUTES: [string, string, string][] = [
  ['/dashboard', 'Home', 'Home'],
  ['/analyse', 'Analyse an event', 'Analyse'],
  ['/signals', 'Signals', 'Signals'],
  ['/discover', 'Discover', 'Discover'],
  ['/markets', 'Markets', 'Discover'],
  ['/fundamentals', 'Fundamentals', 'Discover'],
  ['/watchlist', 'Watchlist', 'Watchlist'],
  ['/alerts', 'Alerts', 'Alerts'],
  ['/performance', 'Model & signals', 'Performance'],
  ['/analytics', 'Your forecasts', 'Performance'],
  ['/portfolio', 'Portfolio', 'Portfolio'],
  ['/probability', 'Probability workspace', 'Portfolio'],
  ['/scalp', 'Scalp workspace', 'Portfolio'],
  ['/trades', 'Trade history', 'Portfolio'],
  ['/reports', 'Trade reports', 'Portfolio'],
  ['/settings', 'Settings', 'Settings'],
];

test('auth screens: no axe violations, descriptive titles, a main landmark and labelled errors', async ({
  page,
}) => {
  const AUTH: [string, string][] = [
    ['/login', 'Sign in'],
    ['/register', 'Create account'],
    ['/forgot-password', 'Reset your password'],
    ['/reset-password', 'Choose a new password'],
  ];
  for (const [path, title] of AUTH) {
    await page.goto(path);
    await expect(page).toHaveTitle(`${title} · SYNODOS`);
    await expect(page.getByRole('main')).toHaveCount(1);
    await axe(page, path);
  }
  // A validation error is announced and tied to its field.
  await page.goto('/register');
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill('different password here');
  await page.getByRole('button', { name: 'Create account' }).click();
  const confirm = page.getByLabel('Confirm password');
  await expect(confirm).toHaveAttribute('aria-invalid', 'true');
  await expect(confirm).toHaveAccessibleDescription('Passwords do not match.');
  await axe(page, '/register (error)');
});

test('every app route: no axe violations, one h1, landmarks and a descriptive title', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const email = await register(page);
  await insertAlert(email); // the alert inbox is scanned with an item in it
  for (const [path, title, destination] of APP_ROUTES) {
    await page.goto(path);
    await expect(page).toHaveTitle(`${title} · SYNODOS`);
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(
      page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: destination, exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await axe(page, path);
  }
});

for (const width of [1280, 390]) {
  test(`dark theme at ${width}px: every app route passes axe, contrast included`, async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000);
    const email = await register(page);
    await insertAlert(email);
    await page.setViewportSize({ width, height: 844 });
    await context.addCookies([
      { name: 'synodos_theme', value: 'dark', url: new URL(page.url()).origin },
    ]);
    for (const [path] of APP_ROUTES) {
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await axe(page, `${path} (dark, ${width}px)`);
    }
  });
}

test('detail pages and their states: signal, proposition, market, report, not-found, offline', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  await register(page);
  await signalLink(page, await showTriggeredSignal(page, undefined, enterableNow(page))).click();
  await expect(page).toHaveURL(/\/signals\/[0-9a-f-]{36}$/);
  await expect(page).toHaveTitle('Signal · SYNODOS');
  await axe(page, '/signals/[id]');

  // Paper entry: invalid quantity is explained; after submission focus moves to the result.
  const entry = page.getByTestId('paper-entry-mock');
  const qty = entry.getByLabel('Quantity (contracts)');
  await qty.fill('abc');
  await expect(qty).toHaveAccessibleDescription(/Enter a quantity greater than zero/);
  await axe(page, '/signals/[id] (invalid quantity)');
  await qty.fill('5');
  await entry.getByRole('checkbox').check();
  await entry.getByRole('button', { name: 'Open paper position' }).click();
  const result = page.getByTestId('paper-entry-result');
  await expect(result).toBeFocused();
  await expect(result).toHaveRole('status');
  await result.getByRole('link', { name: 'Open the Trade Decision Report' }).click();
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}$/);
  await expect(page).toHaveTitle('Trade Decision Report · SYNODOS');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await axe(page, '/reports/[id]');

  await page.goto('/discover');
  await page.locator('a[href^="/discover/"]').first().click();
  await expect(page).toHaveTitle('Event · SYNODOS');
  await axe(page, '/discover/[id]');

  await page.goto('/markets');
  await page.locator('a[href^="/markets/"]').first().click();
  await expect(page).toHaveTitle('Market · SYNODOS');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await axe(page, '/markets/[id]');

  // Not found: the error state keeps a page heading and is announced.
  await page.goto('/signals/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading', { level: 1, name: 'Signal not found' })).toBeVisible();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await axe(page, '/signals/[unknown]');

  // Offline: banner is an alert, stale content is labelled; still no violations.
  await page.goto('/signals');
  await page.waitForLoadState('networkidle');
  await context.setOffline(true);
  await expect(page.getByTestId('offline-banner')).toBeVisible();
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    r.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => n.target.join(' ') + ' ' + (n.failureSummary ?? '').slice(0, 200)).join(' | ')}`,
    ),
  ).toEqual([]);
  await context.setOffline(false);
});

for (const [width, theme] of [
  [390, 'dark'],
  [820, 'light'],
] as const) {
  test(`detail pages at ${width}px, ${theme}: axe passes, nothing overflows`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await register(page);
    await page.setViewportSize({ width, height: 900 });
    await context.addCookies([
      { name: 'synodos_theme', value: theme, url: new URL(page.url()).origin },
    ]);
    const check = async (name: string) => {
      await axe(page, `${name} (${theme}, ${width}px)`);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        name,
      ).toBeLessThanOrEqual(0);
    };
    for (const list of ['/markets', '/discover', '/signals']) {
      await page.goto(list);
      await page.getByRole('main').locator(`a[href^="${list}/"]`).first().click();
      await expect(page).toHaveURL(new RegExp(`${list}/.+`));
      await page.waitForLoadState('networkidle');
      await check(`${list}/[id]`);
    }
  });
}

test('Model & signals with scores: every column is readable without sideways scrolling, and axe passes', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await register(page);
  // Test-only response: a new account has no scored forecasts, so the tables would otherwise be absent.
  const bucket = (i: number) => ({
    lowerBound: `0.${i}`,
    upperBound: i === 9 ? '1' : `0.${i + 1}`,
    count: 4 + i * 3,
    meanForecast: `0.${i}500`,
    observedFrequency: `0.${i}200`,
    smallSample: i < 3,
  });
  const score = (scored: number, smallSample = false) => ({
    scored,
    excludedVoid: 1,
    brier: '0.184312',
    logLoss: '0.552001',
    baseRate: '0.540000',
    climatologyBrier: '0.248400',
    brierSkillScore: '0.258003',
    smallSample,
    reliability: Array.from({ length: 10 }, (_, i) => bucket(i)),
  });
  const forecasting = ['LIVE_SYNTHETIC', 'REPLAY'].map((mode) => ({
    mode,
    overall: score(175),
    byHorizon: [{ segment: '7-30d', score: score(12, true) }],
    byModel: [{ segment: 'threshold-lognormal-v1-experimental', score: score(175) }],
  }));
  // The widest cohort table, with its longest badge.
  const signalQuality = [
    {
      segment: 'PROBABILITY_VALUE',
      n: 4,
      suppressed: true,
      insufficientSample: true,
      triggered: 1,
      triggerRate: null,
      triggerRateCi: null,
      expired: 3,
      invalidated: 0,
      noTrade: 0,
    },
    {
      segment: 'SCALP',
      n: 42,
      suppressed: false,
      insufficientSample: false,
      triggered: 18,
      triggerRate: '0.43',
      triggerRateCi: { low: '0.31', high: '0.52' },
      expired: 9,
      invalidated: 3,
      noTrade: 12,
    },
  ];
  const none = { valueOutcomes: [], scalpOutcomes: [], forecastVsMarket: [] };
  const datasets = [{ dataClass: 'SYNTHETIC', mode: 'REPLAY', signalQuality, ...none }];
  await page.route('**/api/performance*', async (route) => {
    const res = await route.fetch();
    const real = await res.json();
    const evaluation = { ...real.evaluation, datasets };
    await route.fulfill({ response: res, json: { ...real, forecasting, evaluation } });
  });
  for (const theme of ['light', 'dark']) {
    await context.addCookies([
      { name: 'synodos_theme', value: theme, url: new URL(page.url()).origin },
    ]);
    for (const width of [320, 390, 768, 820, 1280]) {
      const at = `${width}px, ${theme}`;
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/performance');
      const card = page.getByTestId('perf-REPLAY');
      const reliability = card.getByRole('region', { name: /^Reliability/ });
      await expect(reliability.getByRole('row')).toHaveCount(11);
      const views = await page.locator('main .table-wrap').evaluateAll((els) =>
        els.map((el) => {
          const box = el.getBoundingClientRect();
          const cells = [...el.querySelectorAll('td')];
          return {
            sideways: el.scrollWidth - el.clientWidth,
            outside: cells.filter((c) => c.getBoundingClientRect().right > box.right + 1).length,
            smallText: cells.filter((c) => parseInt(getComputedStyle(c).fontSize, 10) < 13).length,
          };
        }),
      );
      expect(views, at).toEqual(Array(5).fill({ sideways: 0, outside: 0, smallText: 0 }));
      const last = reliability.getByRole('row').last().getByRole('cell');
      await expect(last, at).toHaveText(['90%–100%', '31', '95.0%', '92.0%']);
      await expect(last.nth(3), at).toBeVisible();
      await expect(last.nth(3), at).toHaveAttribute('data-label', 'Observed YES');
      // The forecast and what happened stay side by side, so calibration can be read at a glance.
      const [mean, seen] = [await last.nth(2).boundingBox(), await last.nth(3).boundingBox()];
      expect(Math.abs(mean!.y - seen!.y), at).toBeLessThanOrEqual(1);
      if (width <= 720) {
        const label = await last
          .nth(3)
          .evaluate((el) => getComputedStyle(el, '::before').getPropertyValue('content'));
        expect(label, at).toContain('Observed YES');
      }
      await axe(page, `/performance with scores (${at})`);
    }
  }
});

test('keyboard only: skip link, sign-in, navigation, signal → paper entry → report, visible focus', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const email = await register(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);

  const focusVisible = async () => {
    const f = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      return {
        outline: cs.outlineStyle !== 'none' && Number(cs.outlineWidth.replace(/px$/, '')) >= 2,
        tag: el.tagName,
      };
    });
    expect(f, 'something is focused').not.toBeNull();
    expect(f!.outline, `focus indicator on ${f!.tag}`).toBe(true);
  };

  // Sign in with the keyboard alone.
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Email')).toBeFocused();
  await focusVisible();
  await page.keyboard.type(email);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Password')).toBeFocused();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/dashboard$/);

  // First tab stop is the skip link; it moves focus into main content.
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('main#main')).toBeFocused();

  // Reach "Signals" in the main navigation by tabbing from the top of a fresh page (no mouse).
  await page.reload();
  await page.waitForLoadState('networkidle');
  let reached = false;
  for (let i = 0; i < 20 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.textContent === 'Signals');
  }
  expect(reached).toBe(true);
  await focusVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/signals$/);

  // Filter tabs and search by keyboard.
  const tab = page.getByRole('tab', { name: 'Entry triggered' });
  await tab.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('searchbox', { name: 'Search' }).focus();
  let signal!: Awaited<ReturnType<typeof triggeredSignal>> & object;
  await expect(async () => {
    const s = await triggeredSignal(undefined, enterableNow(page));
    expect(s).not.toBeNull();
    signal = s!;
  }).toPass({ timeout: 150_000 });
  await page.keyboard.type(signal.search);
  const link = signalLink(page, signal);
  await expect(link).toBeVisible();
  await link.focus();
  await focusVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/signals\/[0-9a-f-]{36}$/);

  const entry = page.getByTestId('paper-entry-mock');
  await entry.getByRole('checkbox').focus();
  await focusVisible();
  await page.keyboard.press('Space');
  await expect(entry.getByRole('checkbox')).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(entry.getByRole('button', { name: 'Open paper position' })).toBeFocused();
  await focusVisible();
  await page.keyboard.press('Enter');
  const result = page.getByTestId('paper-entry-result');
  await expect(result).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(result.getByRole('link', { name: 'Open the Trade Decision Report' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]{36}$/);
});

test('scrollable tables are keyboard-reachable regions only when they overflow', async ({
  page,
}) => {
  await register(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/signals');
  await page.waitForLoadState('networkidle');
  const regions = page.locator('.table-wrap[role="region"]');
  await expect(regions.first()).toBeVisible();
  const states = await regions.evaluateAll((els) =>
    els.map((e) => ({
      overflows: e.scrollWidth > e.clientWidth + 1,
      focusable: e.getAttribute('tabindex') === '0',
      label: e.getAttribute('aria-label'),
    })),
  );
  for (const s of states) {
    expect(s.focusable).toBe(s.overflows);
    expect(s.label).toMatch(/\(table\)$/);
  }
  expect(new Set(states.map((s) => s.label)).size).toBe(states.length);
  await axe(page, 'mobile /signals');
});

test('reflow at 320 CSS px (400% zoom equivalent): no page-level horizontal scrolling', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await register(page);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of [
    '/dashboard',
    '/analyse',
    '/signals',
    '/discover',
    '/markets',
    '/fundamentals',
    '/alerts',
    '/portfolio',
    '/settings',
  ]) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over, `${path} overflows by ${over}px`).toBeLessThanOrEqual(1);
  }
  await axe(page, '320px /settings');
});

test('sticky phone navigation never hides the focused element; reduced motion is honoured', async ({
  page,
}) => {
  await register(page);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/settings');
  await page.waitForLoadState('networkidle');
  const nav = await page.getByRole('navigation', { name: 'Main' }).boundingBox();
  expect(nav!.height).toBeLessThanOrEqual(64); // matches scroll-padding-bottom
  const header = await page.getByRole('banner').boundingBox();
  // Tab well into the page, then back up: the focused control must stay between the two fixed bars.
  for (let i = 0; i < 30; i++) await page.keyboard.press('Tab');
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Shift+Tab');
    const box = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      if (el.closest('nav[aria-label="Main"], header')) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    if (box) {
      expect(box.top).toBeGreaterThanOrEqual(header!.height - 1);
      expect(box.bottom).toBeLessThanOrEqual(nav!.y + 1);
    }
  }
  // Loading skeletons animate normally and stop when the user asks for reduced motion.
  const skeletonAnimation = () =>
    page.evaluate(() => {
      const el = document.createElement('div');
      el.className = 'skeleton-row';
      document.body.append(el);
      const name = getComputedStyle(el).animationName;
      el.remove();
      return name;
    });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await skeletonAnimation()).toBe('skeleton');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await skeletonAnimation()).toBe('none');
});
