import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { browserStatus, insertAlert, supersededMeanwhile } from './fixtures';

// Build 4 Workstream C — browser-notification permission lifecycle and alert delivery correctness.
// A deterministic fake of the Notification and Permissions APIs is injected per page (browsers differ in
// whether they announce permission changes; the fake lets each test choose). One test uses Chromium's real
// permission API. Alerts are inserted directly into the E2E database as the delivery job would create
// them; all data is SYNTHETIC and nothing here is Web Push.

const PASSWORD = 'correct horse battery staple';
const email = () => `e2e-perm-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;

interface FakeConfig {
  initial: 'default' | 'granted' | 'denied';
  promptAnswer?: 'granted' | 'denied';
  noChangeEvent?: boolean;
  unsupported?: boolean;
}

async function installFake(ctx: BrowserContext, cfg: FakeConfig) {
  await ctx.addInitScript((c: FakeConfig) => {
    const w = window as unknown as Record<string, unknown>;
    w.__notifs = [];
    w.__prompts = 0;
    if (c.unsupported) {
      Object.defineProperty(window, 'Notification', { value: undefined, configurable: true });
      return;
    }
    // Shared across tabs of this context, like a real browser's per-origin permission.
    const key = '__fake_perm';
    const get = () => localStorage.getItem(key) ?? c.initial;
    const listeners = new Set<() => void>();
    const fire = () => {
      if (!c.noChangeEvent) listeners.forEach((f) => f());
    };
    class FakeNotification {
      constructor(title: string, opts?: { tag?: string }) {
        if (get() !== 'granted') throw new TypeError('permission not granted');
        (w.__notifs as unknown[]).push({ title, tag: opts?.tag });
      }
      static get permission() {
        return get();
      }
      static async requestPermission() {
        w.__prompts = (w.__prompts as number) + 1;
        localStorage.setItem(key, c.promptAnswer ?? 'granted');
        fire();
        return get();
      }
      onclick: unknown = null;
    }
    Object.defineProperty(window, 'Notification', {
      value: FakeNotification,
      configurable: true,
      writable: true,
    });
    const status = {
      get state() {
        return get() === 'default' ? 'prompt' : get();
      },
      addEventListener: (_: string, f: () => void) => listeners.add(f),
      removeEventListener: (_: string, f: () => void) => listeners.delete(f),
    };
    const orig = navigator.permissions?.query?.bind(navigator.permissions);
    if (navigator.permissions)
      navigator.permissions.query = (async (d: { name: string }) =>
        d.name === 'notifications'
          ? status
          : orig!(d as PermissionDescriptor)) as typeof navigator.permissions.query;
    /** Simulates the user changing the setting in the browser's own UI. */
    w.__setPerm = (p: string) => {
      localStorage.setItem(key, p);
      fire();
    };
  }, cfg);
}

async function setup(browser: Browser, cfg: FakeConfig) {
  const ctx = await browser.newContext();
  await installFake(ctx, cfg);
  const page = await ctx.newPage();
  const address = email();
  await page.goto('/register');
  await page.getByLabel('Email').fill(address);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return { ctx, page, address };
}

/** Same-origin API call from the page (session cookie + CSRF header, like the app itself). */
async function call(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(`/api${p}`, {
        method: m as string,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-synodos-csrf': '1' },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      return r.status;
    },
    [method, path, body] as const,
  );
}
const prefs = (page: Page, over: Record<string, unknown> = {}) =>
  call(page, 'PUT', '/alerts/preferences', {
    enabled: true,
    entryTriggered: true,
    exitTriggered: true,
    invalidated: true,
    expired: true,
    browserPermission: 'default',
    quietStartMinute: null,
    quietEndMinute: null,
    ...over,
  });
const notifs = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __notifs: unknown[] }).__notifs ?? []).length);
const prompts = (page: Page) =>
  page.evaluate(() => (window as unknown as { __prompts: number }).__prompts ?? 0);
const checkAlerts = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event('synodos:check-alerts')));
/**
 * Wait until the notifier has taken its baseline. It announces a completed check only once it has one. A fixed
 * wait is not enough: on a slow machine the alert is then part of the baseline and, correctly, never announced.
 */
const baselineTaken = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        const ask = () => window.dispatchEvent(new Event('synodos:check-alerts'));
        const again = setInterval(ask, 1_000);
        const seen = () => {
          clearInterval(again);
          done();
        };
        window.addEventListener('synodos:alerts-updated', seen, { once: true });
        ask();
      }),
  );
/** Insert an alert after the page baseline, trigger a check, and wait until the browser channel decided. */
async function deliver(page: Page, address: string, o: { expiresInMs?: number } = {}) {
  await baselineTaken(page);
  for (;;) {
    const id = await insertAlert(address, o);
    await expect(async () => {
      await checkAlerts(page);
      expect(await browserStatus(id)).not.toMatch(/^(NOT_ATTEMPTED|ATTEMPTING)$/);
    }).toPass({ timeout: 15_000 });
    // The pipeline can publish a newer signal version between the insert and the check. Skipping the alert is
    // then correct, but not what these tests are about: send one for the new version. Any other result stands.
    if (!(await supersededMeanwhile(id))) return id;
  }
}
const shownPermission = (page: Page) => page.getByTestId('browser-permission');

test.describe('browser notification permission lifecycle', () => {
  test('1 initial "default": no prompt without a click, no notification, recorded as not granted', async ({
    browser,
  }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'default' });
    await prefs(page);
    await page.goto('/alerts');
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'default');
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('PERMISSION_NOT_GRANTED');
    expect(await notifs(page)).toBe(0);
    expect(await prompts(page)).toBe(0);
    await ctx.close();
  });

  test('2 user grants with an explicit click → one notification, recorded as API_INVOKED (not "seen")', async ({
    browser,
  }) => {
    const { ctx, page, address } = await setup(browser, {
      initial: 'default',
      promptAnswer: 'granted',
    });
    await prefs(page);
    await page.goto('/alerts');
    await page.getByRole('button', { name: 'Allow browser notifications' }).click();
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'granted');
    expect(await prompts(page)).toBe(1);
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('API_INVOKED');
    expect(await notifs(page)).toBe(1);
    await page.reload();
    await expect(page.getByTestId('alert-browser-status').first()).toContainText(
      'display not confirmed',
    );
    await ctx.close();
  });

  test('3 user denies at the prompt → no notification, recorded as denied', async ({ browser }) => {
    const { ctx, page, address } = await setup(browser, {
      initial: 'default',
      promptAnswer: 'denied',
    });
    await prefs(page);
    await page.goto('/alerts');
    await page.getByRole('button', { name: 'Allow browser notifications' }).click();
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'denied');
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('PERMISSION_DENIED');
    expect(await notifs(page)).toBe(0);
    await ctx.close();
  });

  test('4 revoked in browser settings while open (change event) → UI updates live, nothing shown', async ({
    browser,
  }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'granted' });
    await prefs(page);
    await page.goto('/alerts');
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'granted');
    await page.evaluate(() =>
      (window as unknown as { __setPerm: (p: string) => void }).__setPerm('denied'),
    );
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'denied');
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('PERMISSION_DENIED');
    expect(await notifs(page)).toBe(0);
    await ctx.close();
  });

  test('5 revoked silently (no change event): fresh read before display still refuses; UI catches up on visibility', async ({
    browser,
  }) => {
    const { ctx, page, address } = await setup(browser, {
      initial: 'granted',
      noChangeEvent: true,
    });
    await prefs(page);
    await page.goto('/alerts');
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'granted');
    await page.evaluate(() =>
      (window as unknown as { __setPerm: (p: string) => void }).__setPerm('denied'),
    );
    // No event arrived, so the display is still stale — but delivery reads the permission itself.
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('PERMISSION_DENIED');
    expect(await notifs(page)).toBe(0);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'denied');
    await ctx.close();
  });

  test('6 revoked, user navigates away and returns → the returning page shows the current state', async ({
    browser,
  }) => {
    const { ctx, page } = await setup(browser, { initial: 'granted', noChangeEvent: true });
    await page.goto('/alerts');
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'granted');
    await page.goto('/signals');
    await page.evaluate(() =>
      (window as unknown as { __setPerm: (p: string) => void }).__setPerm('denied'),
    );
    await page.goBack();
    await expect(shownPermission(page)).toHaveAttribute('data-permission', 'denied');
    await ctx.close();
  });

  test('7 app reopened after a permission change (new tab, same browser profile) → current state shown', async ({
    browser,
  }) => {
    const { ctx, page } = await setup(browser, { initial: 'granted' });
    await page.goto('/alerts');
    await page.evaluate(() =>
      (window as unknown as { __setPerm: (p: string) => void }).__setPerm('denied'),
    );
    await page.close();
    const reopened = await ctx.newPage();
    await reopened.goto('/alerts');
    await expect(shownPermission(reopened)).toHaveAttribute('data-permission', 'denied');
    await ctx.close();
  });

  test('8 notifications unsupported → "not supported", recorded as UNSUPPORTED, no errors', async ({
    browser,
  }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'default', unsupported: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await prefs(page);
    await page.goto('/alerts');
    await expect(shownPermission(page)).toContainText('not supported');
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('UNSUPPORTED');
    expect(errors).toEqual([]);
    await ctx.close();
  });

  test('9 permission changes repeatedly during one session: each alert follows the state at display time', async ({
    browser,
  }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'granted' });
    await prefs(page);
    await page.goto('/alerts');
    const set = (p: string) =>
      page.evaluate(
        (x) => (window as unknown as { __setPerm: (p: string) => void }).__setPerm(x),
        p,
      );
    expect(await browserStatus(await deliver(page, address))).toBe('API_INVOKED');
    await set('denied');
    expect(await browserStatus(await deliver(page, address))).toBe('PERMISSION_DENIED');
    await set('granted');
    expect(await browserStatus(await deliver(page, address))).toBe('API_INVOKED');
    expect(await notifs(page)).toBe(2);
    await ctx.close();
  });

  test('10 two tabs open: one alert raises exactly one notification', async ({ browser }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'granted' });
    await prefs(page);
    await page.goto('/alerts');
    const tab2 = await ctx.newPage();
    await tab2.goto('/signals');
    await Promise.all([baselineTaken(page), baselineTaken(tab2)]);
    const id = await insertAlert(address);
    await expect(async () => {
      await Promise.all([checkAlerts(page), checkAlerts(tab2)]);
      expect(await browserStatus(id)).toBe('API_INVOKED');
    }).toPass({ timeout: 15_000 });
    await Promise.all([checkAlerts(page), checkAlerts(tab2)]);
    expect((await notifs(page)) + (await notifs(tab2))).toBe(1);
    await ctx.close();
  });
});

test.describe('alert eligibility at display time', () => {
  test('11 in-app opt-out wins over a granted browser permission', async ({ browser }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'granted' });
    await prefs(page, { enabled: false });
    await page.goto('/alerts');
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('SKIPPED_OPTED_OUT');
    expect(await notifs(page)).toBe(0);
    await ctx.close();
  });

  test('12 an alert that expired before display is not shown', async ({ browser }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'granted' });
    await prefs(page);
    await page.goto('/alerts');
    const id = await deliver(page, address, { expiresInMs: -60_000 });
    expect(await browserStatus(id)).toBe('SKIPPED_EXPIRED');
    expect(await notifs(page)).toBe(0);
    await ctx.close();
  });

  test('13 quiet hours active → not shown', async ({ browser }) => {
    const { ctx, page, address } = await setup(browser, { initial: 'granted' });
    // A window covering every minute of the day except one half an hour from now (any time zone).
    const m = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    await prefs(page, { quietStartMinute: (m + 31) % 1440, quietEndMinute: (m + 30) % 1440 });
    await page.goto('/alerts');
    const id = await deliver(page, address);
    expect(await browserStatus(id)).toBe('SKIPPED_QUIET');
    expect(await notifs(page)).toBe(0);
    await ctx.close();
  });
});

test('14 real Chromium permission API: granted and cleared states are reflected', async ({
  browser,
}) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Email').fill(email());
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await ctx.grantPermissions(['notifications']);
  await page.goto('/alerts');
  // The UI must mirror what THIS browser really reports. Full Chromium reports "granted" here; Playwright's
  // headless-shell build (used in CI) keeps notifications "denied" whatever is granted. The transitions
  // themselves are covered deterministically by tests 1–13.
  const real = () =>
    page.evaluate(() =>
      typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
    );
  const granted = await real();
  expect(['granted', 'denied']).toContain(granted);
  await expect(shownPermission(page)).toHaveAttribute('data-permission', granted);
  await ctx.clearPermissions();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const cleared = await real();
  expect(cleared).not.toBe('granted');
  await expect(shownPermission(page)).toHaveAttribute('data-permission', cleared);
  await ctx.close();
});

// ---------------------------------------------------------------------------------------------------------
// Build 5 — retry safety. A transient failure of the claim request must not lose a new alert, a lost
// response after the server committed must never yield a notification, and a failed outcome report must
// never cause a second Notification API call. Time is controlled with Playwright's clock (the client's
// minimum retry interval is the 30 s poll); progress is observed through the notifier's own
// 'synodos:alerts-updated' event and route counters, not sleeps.
// ---------------------------------------------------------------------------------------------------------

const LIST = '/api/alerts?limit=20&unread=true';
const CLAIM = '**/api/alerts/*/browser-attempt';
const REPORT = '**/api/alerts/*/browser-status';

/** Register with the fake Notification API and a controllable clock (installed before any page script). */
async function clockSetup(browser: Browser, cfg: FakeConfig, ctx?: BrowserContext) {
  const c = ctx ?? (await browser.newContext());
  if (!ctx) await installFake(c, cfg);
  const page = await c.newPage();
  await page.clock.install();
  if (!ctx) {
    const address = email();
    await page.goto('/register');
    await page.getByLabel('Email').fill(address);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    return { ctx: c, page, address };
  }
  return { ctx: c, page, address: '' };
}

/** Load an app page so the notifier takes its baseline, then count its completed checks. */
async function baseline(page: Page, path = '/dashboard') {
  const first = page.waitForResponse((r) => r.url().endsWith(LIST));
  await page.goto(path);
  await first;
  await page.evaluate(() => {
    const w = window as unknown as { __updates: number };
    w.__updates = 0;
    window.addEventListener('synodos:alerts-updated', () => (w.__updates += 1));
  });
  await settledCheck(page); // a full check after the baseline: the baseline is certainly in place
}
const updates = (page: Page) =>
  page.evaluate(() => (window as unknown as { __updates: number }).__updates ?? 0);
/** Run one check to completion (the notifier announces every completed check). */
async function settledCheck(page: Page, via: 'event' | 'visibility' = 'event') {
  const before = await updates(page);
  // A trigger that lands while another check is still running is dropped by design, so trigger again
  // until a check has actually completed.
  await expect(async () => {
    await page.evaluate((v) => {
      if (v === 'event') window.dispatchEvent(new Event('synodos:check-alerts'));
      else document.dispatchEvent(new Event('visibilitychange'));
    }, via);
    await expect.poll(() => updates(page), { timeout: 1_500 }).toBeGreaterThan(before);
  }).toPass({ timeout: 20_000 });
}
/** Count claim requests for one alert; `plan` decides each one in order (default: let it through). */
async function claimRoute(
  page: Page,
  plan: ('abort' | 'lose-response' | 'pass')[],
): Promise<{ calls: () => number }> {
  let n = 0;
  await page.route(CLAIM, async (route) => {
    const step = plan[n] ?? 'pass';
    n += 1;
    if (step === 'abort') return route.abort('connectionreset'); // never reaches the API
    if (step === 'lose-response') {
      await route.fetch(); // the API ran and committed…
      return route.abort('connectionreset'); // …but the browser never sees the answer
    }
    return route.continue();
  });
  return { calls: () => n };
}
const RETRY = 31_000; // just past the 30 s minimum retry interval

test.describe('Build 5: browser alert retry safety', () => {
  test('A claim fails before the server commits: a later check retries and notifies exactly once', async ({
    browser,
  }) => {
    const { ctx, page, address } = await clockSetup(browser, { initial: 'granted' });
    await prefs(page);
    await baseline(page);
    const claim = await claimRoute(page, ['abort']);
    const id = await insertAlert(address);
    await checkAlerts(page);
    await expect.poll(claim.calls).toBe(1);
    expect(await browserStatus(id)).toBe('NOT_ATTEMPTED');
    expect(await notifs(page)).toBe(0);
    // Before the retry interval, neither events nor visibility may bypass the per-alert guard.
    await settledCheck(page);
    await settledCheck(page, 'visibility');
    expect(claim.calls()).toBe(1);
    // After the interval the same idempotent claim endpoint is used again and succeeds.
    await page.clock.fastForward(RETRY);
    await expect.poll(() => browserStatus(id), { timeout: 15_000 }).toBe('API_INVOKED');
    expect(await notifs(page)).toBe(1);
    expect(claim.calls()).toBe(2);
    // Later polling and visibility changes never notify again.
    await page.clock.fastForward(RETRY);
    await settledCheck(page);
    await settledCheck(page, 'visibility');
    await page.clock.fastForward(RETRY);
    await settledCheck(page);
    expect(await notifs(page)).toBe(1);
    expect(await browserStatus(id)).toBe('API_INVOKED');
    await ctx.close();
  });

  test('B the server commits but the claim response is lost: never notified, ATTEMPTING stays "outcome unknown"', async ({
    browser,
  }) => {
    const { ctx, page, address } = await clockSetup(browser, { initial: 'granted' });
    await prefs(page);
    await baseline(page);
    const claim = await claimRoute(page, ['lose-response']);
    const id = await insertAlert(address);
    await checkAlerts(page);
    await expect.poll(claim.calls).toBe(1);
    await expect.poll(() => browserStatus(id)).toBe('ATTEMPTING'); // the commit happened
    expect(await notifs(page)).toBe(0); // the client never received invoke: true
    // The retry goes through the same claim endpoint; the server answers with the existing attempt.
    const retried = page.waitForResponse((r) =>
      r.url().endsWith(`/api/alerts/${id}/browser-attempt`),
    );
    await page.clock.fastForward(RETRY);
    const r = await retried;
    expect(await r.json()).toMatchObject({ invoke: false, status: 'ATTEMPTING' });
    for (let i = 0; i < 3; i += 1) {
      await page.clock.fastForward(RETRY);
      await settledCheck(page);
    }
    expect(claim.calls()).toBe(2); // ATTEMPTING is never retried again
    expect(await notifs(page)).toBe(0);
    expect(await browserStatus(id)).toBe('ATTEMPTING'); // not reopened, not reset
    await page.goto('/alerts');
    const shown = page.getByTestId('alert-browser-status').first();
    await expect(shown).toHaveAttribute('data-status', 'ATTEMPTING');
    await expect(shown).toContainText('outcome unknown');
    await expect(page.getByText(/\bseen\b|\bdelivered to your screen\b/i)).toHaveCount(0);
    await ctx.close();
  });

  test('C the Notification API succeeds but the outcome report fails: never invoked a second time', async ({
    browser,
  }) => {
    const { ctx, page, address } = await clockSetup(browser, { initial: 'granted' });
    await prefs(page);
    await baseline(page);
    let reports = 0;
    await page.route(REPORT, (route) => {
      reports += 1;
      return route.abort('connectionreset');
    });
    const id = await insertAlert(address);
    await checkAlerts(page);
    await expect.poll(() => reports).toBeGreaterThanOrEqual(1);
    expect(await notifs(page)).toBe(1);
    expect(await browserStatus(id)).toBe('ATTEMPTING');
    for (let i = 0; i < 3; i += 1) {
      await page.clock.fastForward(RETRY);
      await settledCheck(page);
      await settledCheck(page, 'visibility');
    }
    expect(await notifs(page)).toBe(1);
    expect(await browserStatus(id)).toBe('ATTEMPTING');
    await page.unroute(REPORT);
    // A fresh page load sees ATTEMPTING ("outcome unknown") and never invokes again either.
    await baseline(page, '/alerts');
    await expect(page.getByTestId('alert-browser-status').first()).toContainText('outcome unknown');
    await page.clock.fastForward(RETRY);
    await settledCheck(page);
    expect(await notifs(page)).toBe(0); // counter is per page load; nothing new was shown here
    await ctx.close();
  });

  test('D permission is revoked before the retry: the retry records PERMISSION_DENIED and stops', async ({
    browser,
  }) => {
    const { ctx, page, address } = await clockSetup(browser, { initial: 'granted' });
    await prefs(page);
    await baseline(page);
    const claim = await claimRoute(page, ['abort']);
    const id = await insertAlert(address);
    await checkAlerts(page);
    await expect.poll(claim.calls).toBe(1);
    await page.evaluate(() =>
      (window as unknown as { __setPerm: (p: string) => void }).__setPerm('denied'),
    );
    await page.clock.fastForward(RETRY);
    await expect.poll(() => browserStatus(id), { timeout: 15_000 }).toBe('PERMISSION_DENIED');
    expect(await notifs(page)).toBe(0);
    for (let i = 0; i < 3; i += 1) {
      await page.clock.fastForward(RETRY);
      await settledCheck(page);
    }
    expect(claim.calls()).toBe(2); // a terminal state is never retried
    await ctx.close();
  });

  test('E two tabs, one with a transient failure: the server claim stays authoritative, one notification', async ({
    browser,
  }) => {
    const { ctx, page: tab1, address } = await clockSetup(browser, { initial: 'granted' });
    await prefs(tab1);
    await baseline(tab1);
    const { page: tab2 } = await clockSetup(browser, { initial: 'granted' }, ctx);
    await baseline(tab2, '/signals');
    const claim1 = await claimRoute(tab1, ['abort']);
    const id = await insertAlert(address);
    await checkAlerts(tab1);
    await expect.poll(claim1.calls).toBe(1);
    expect(await browserStatus(id)).toBe('NOT_ATTEMPTED');
    await checkAlerts(tab2);
    await expect.poll(() => browserStatus(id), { timeout: 15_000 }).toBe('API_INVOKED');
    expect(await notifs(tab2)).toBe(1);
    // Tab 1 retries through the claim endpoint and is told the attempt is already decided.
    const retried = tab1.waitForResponse((r) =>
      r.url().endsWith(`/api/alerts/${id}/browser-attempt`),
    );
    await tab1.clock.fastForward(RETRY);
    expect(await (await retried).json()).toMatchObject({ invoke: false, status: 'API_INVOKED' });
    for (let i = 0; i < 2; i += 1) {
      await tab1.clock.fastForward(RETRY);
      await tab2.clock.fastForward(RETRY);
      await Promise.all([settledCheck(tab1), settledCheck(tab2)]);
    }
    expect((await notifs(tab1)) + (await notifs(tab2))).toBe(1);
    expect(await browserStatus(id)).toBe('API_INVOKED');
    await ctx.close();
  });

  test('F alerts present at the page baseline are not notified; later alerts get their first attempt', async ({
    browser,
  }) => {
    const { ctx, page, address } = await clockSetup(browser, { initial: 'granted' });
    await prefs(page);
    const before = await insertAlert(address); // exists before the page loads
    await baseline(page);
    for (let i = 0; i < 2; i += 1) {
      await page.clock.fastForward(RETRY);
      await settledCheck(page);
    }
    expect(await browserStatus(before)).toBe('NOT_ATTEMPTED');
    expect(await notifs(page)).toBe(0);
    const after = await insertAlert(address);
    await checkAlerts(page);
    await expect.poll(() => browserStatus(after), { timeout: 15_000 }).toBe('API_INVOKED');
    expect(await notifs(page)).toBe(1);
    expect(await browserStatus(before)).toBe('NOT_ATTEMPTED'); // baseline alert still untouched
    await ctx.close();
  });

  test('G one claim in flight per alert per page: overlapping checks never send a second claim', async ({
    browser,
  }) => {
    const { ctx, page, address } = await clockSetup(browser, { initial: 'granted' });
    await prefs(page);
    await baseline(page);
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route(CLAIM, async (route) => {
      calls += 1;
      await gate; // hold the first claim in flight
      return route.continue();
    });
    const id = await insertAlert(address);
    await checkAlerts(page);
    await expect.poll(() => calls).toBe(1);
    // While that claim is in flight, more checks run and see the same alert.
    for (let i = 0; i < 3; i += 1) {
      const listed = page.waitForResponse((r) => r.url().endsWith(LIST));
      await checkAlerts(page);
      await listed;
    }
    await page.clock.fastForward(RETRY);
    expect(calls).toBe(1);
    release();
    await expect.poll(() => browserStatus(id), { timeout: 15_000 }).toBe('API_INVOKED');
    expect(await notifs(page)).toBe(1);
    expect(calls).toBe(1);
    await ctx.close();
  });
});
