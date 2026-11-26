import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { browserStatus, insertAlert } from './fixtures';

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
/** Insert an alert after the page baseline, trigger a check, and wait until the browser channel decided. */
async function deliver(page: Page, address: string, o: { expiresInMs?: number } = {}) {
  await page.waitForTimeout(300); // let the notifier take its baseline first
  const id = await insertAlert(address, o);
  await expect(async () => {
    await checkAlerts(page);
    expect(await browserStatus(id)).not.toMatch(/^(NOT_ATTEMPTED|ATTEMPTING)$/);
  }).toPass({ timeout: 15_000 });
  return id;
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
    await page.waitForTimeout(500);
    await tab2.waitForTimeout(100);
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
