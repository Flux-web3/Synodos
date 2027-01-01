import { readdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { sql } from './fixtures';

const APP = new URL('../src/app/', import.meta.url);
const WIDTHS = [390, 320];
const PASSWORD = 'correct horse battery staple';
const MARKET = 'mock-arvenia-election-2027';

/** Every page of the application, from its files: a new page is covered without anybody adding it. */
const routes = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter((f) => /(^|\/)page\.tsx$/.test(f))
  .map((f) => `/${f.replace(/\/?page\.tsx$/, '').replace(/\([^)]*\)\/?/g, '')}`)
  .sort();

const post = (page: Page, url: string, body: unknown) =>
  page.evaluate(
    async ([u, b]) => {
      const r = await fetch(u!, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-synodos-csrf': '1' },
        body: b!,
      });
      return { status: r.status, body: await r.json() };
    },
    [url, JSON.stringify(body)] as const,
  );
const entry = (quantity: string) => ({
  engine: 'PROBABILITY',
  tradeType: 'PROBABILITY_VALUE',
  marketId: MARKET,
  outcomeId: 'yes',
  quantity,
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
    evidence: [],
  },
});

/** Pixels by which the page scrolls sideways, and the words of actor names that are cut in two. */
const problems = (page: Page) =>
  page.evaluate(() => {
    const cut: string[] = [];
    let long = 0;
    for (const cell of document.querySelectorAll('.mono-words')) {
      const text = cell.firstChild!;
      if (/^[a-z:]+-[a-z-]+$/.test(text.textContent!)) long += 1;
      for (const part of text.textContent!.matchAll(/[^-]+-?/g)) {
        const range = document.createRange();
        range.setStart(text, part.index);
        range.setEnd(text, part.index + part[0].length);
        if (new Set([...range.getClientRects()].map((r) => r.top)).size > 1) cut.push(part[0]);
      }
    }
    const root = document.documentElement;
    return { sideways: Math.max(0, root.scrollWidth - window.innerWidth), cut, long };
  });

test('no page scrolls sideways or cuts a name in two at 390 and 320 px', async ({ page }) => {
  test.setTimeout(180_000);
  const open: string[] = ['/login', '/register', '/forgot-password', '/reset-password'];
  const views: string[] = [];
  const bad: string[] = [];
  let names = 0;
  const look = async (url: string) => {
    const res = await page.goto(url);
    expect(res!.status(), url).toBeLessThan(400);
    await page.waitForLoadState('networkidle');
    for (const width of [...WIDTHS, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const p = await problems(page);
      views.push(`${width} ${url}`);
      names += p.long;
      if ((width < 1000 && p.sideways > 0) || p.cut.length)
        bad.push(`${url} at ${width}: ${JSON.stringify(p)}`);
    }
  };
  for (const url of open) await look(url);

  await page.goto('/register');
  await page.getByLabel('Email').fill(`pw-${crypto.randomUUID()}@example.com`);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/settings');
  await page.locator('#se').check();
  await page.getByRole('button', { name: 'Save new policy version' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();

  // One trade by hand, one refusal, and one trade of each signal strategy that can be entered now.
  const manual = await post(page, '/api/paper/entries', entry('100'));
  expect(manual.status, JSON.stringify(manual.body)).toBe(201);
  const refused = await post(page, '/api/paper/entries', entry('50000'));
  expect(refused.status).toBe(422);
  const exit = await post(page, `/api/paper/reports/${manual.body.reportId}/exit`, {
    quantity: '10',
    limitPrice: '0.01',
    timeInForce: 'IOC',
    idempotencyKey: crypto.randomUUID(),
    reason: 'USER_ACTION',
    note: '',
  });
  expect(exit.status, JSON.stringify(exit.body)).toBe(201);
  const actions = await sql<{ signal: string; action: string; strategy: string }>(
    `SELECT s.signal_id AS signal, a.action_id AS action, s.strategy
       FROM signals s JOIN signal_venue_actions a ON a.signal_id = s.signal_id AND a.version = s.current_version
      WHERE a.status = 'ACTIONABLE' AND s.state = 'ENTRY_TRIGGERED' LIMIT 60`,
  );
  const reports: Record<string, string> = { manual: manual.body.reportId };
  for (const a of actions) {
    if (reports[a.strategy]) continue;
    const r = await post(page, `/api/signals/${a.signal}/actions/${a.action}/paper-entry`, {
      idempotencyKey: crypto.randomUUID(),
    });
    if (r.status < 300) reports[a.strategy] = r.body.reportId;
  }

  const [signal] = await sql<{ id: string }>('SELECT signal_id AS id FROM signals LIMIT 1');
  const [proposition] = await sql<{ id: string }>(
    'SELECT proposition_id AS id FROM signals LIMIT 1',
  );
  const details: Record<string, string[]> = {
    '/decisions/[decisionId]': [
      manual.body.decisionId,
      refused.body.error.details.decisionId as string,
    ],
    '/discover/[propositionId]': [proposition!.id],
    '/markets/[marketId]': [MARKET],
    '/reports/[reportId]': Object.values(reports),
    '/signals/[signalId]': [signal!.id, ...actions.slice(0, 2).map((a) => a.signal)],
  };
  // The gated staging tier has its own tests; "/" leads to the dashboard.
  for (const route of routes.filter((r) => !open.includes(r) && r !== '/staging-access')) {
    if (!route.includes('[')) await look(route);
    else {
      expect(details[route], `an example of ${route}`).toBeDefined();
      for (const id of details[route]!) await look(route.replace(/\[.*\]/, encodeURIComponent(id)));
    }
  }
  for (const query of ['/trades?tab=decisions', '/portfolio?group=executionModel'])
    await look(query);
  test
    .info()
    .annotations.push(
      { type: 'views', description: String(views.length) },
      { type: 'reports', description: Object.keys(reports).join(', ') },
      { type: 'names', description: String(names) },
    );
  expect(bad).toEqual([]);
  expect(names, 'names of several words seen').toBeGreaterThan(0);
});
