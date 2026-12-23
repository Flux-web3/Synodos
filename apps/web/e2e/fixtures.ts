// E2E fixtures that need the test database directly (owner connection, disposable *_e2e database only).
import { createRequire } from 'node:module';
import { expect, test, type Locator, type Page } from '@playwright/test';

const require = createRequire(new URL('../../api/package.json', import.meta.url));
// pg is an API dependency; the web package does not need it at runtime (minimal local typing).
interface PgPool {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}
const pg = require('pg') as { Pool: new (o: { connectionString: string; max: number }) => PgPool };

const ADMIN_URL =
  process.env.E2E_ADMIN_DATABASE_URL ??
  'postgres://synodos:synodos_local_dev@localhost:5432/synodos_e2e';
if (!/_e2e$/.test(new URL(ADMIN_URL).pathname)) throw new Error('refusing a non-E2E database');

let pool: PgPool | null = null;
export const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
  pool ??= new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
  return (await pool.query(text, params)).rows as T[];
};

/** A published synthetic signal version with GRANTED sources (curated MCK index fixture). */
export async function grantedSignal(): Promise<{ id: string; version: number }> {
  const rows = await sql<{ signal_id: string; current_version: number }>(
    `SELECT s.signal_id, s.current_version FROM signals s
      WHERE s.proposition_id = 'prop-mck-gte-1550-2027-03-31' AND s.strategy = 'PROBABILITY_VALUE'
      ORDER BY s.created_at DESC LIMIT 1`,
  );
  if (!rows[0]) throw new Error('no synthetic signal yet');
  return { id: rows[0].signal_id, version: rows[0].current_version };
}

export interface TriggeredSignal {
  id: string;
  title: string;
  /** Feed search text that finds it (the asset the title starts with). */
  search: string;
  /** Listing on the Mock venue that the paper entry uses. */
  listingId: string;
}

/**
 * A probability/value signal that is ENTRY TRIGGERED now, with an ACTIONABLE, EXACT listing on the Mock venue
 * (and, if asked, a listing of the given grade on Mock Alt). The synthetic price path follows the wall clock,
 * so WHICH proposition is triggered depends on the date. The one with the widest margin (maximum entry price −
 * ask) wins: the mock book moves every minute by up to 4 ticks, and risk controls correctly refuse a thin-margin
 * entry until the signal is re-evaluated.
 */
export async function triggeredSignal(
  altGrade?: string,
  accept: (o: PlannedEntry) => Promise<boolean> = async () => true,
): Promise<TriggeredSignal | null> {
  const rows = await sql<{ id: string; title: string; listing_id: string } & PlannedEntry>(
    `SELECT s.signal_id AS id, p.title, m.listing_id, m.market_id AS "marketId", m.outcome_id AS "outcomeId",
            m.plan #>> '{entry,bestAskAtGeneration}' AS ask
       FROM signals s
       JOIN propositions p USING (proposition_id)
       JOIN signal_venue_actions m
         ON m.signal_id = s.signal_id AND m.version = s.current_version AND m.venue_id = 'mock'
      WHERE s.state = 'ENTRY_TRIGGERED' AND s.strategy = 'PROBABILITY_VALUE'
        AND s.expires_at > now() + interval '2 minutes'
        AND m.status = 'ACTIONABLE' AND m.match_grade = 'EXACT'
        AND ($1::text IS NULL OR EXISTS (
              SELECT 1 FROM signal_venue_actions a
               WHERE a.signal_id = s.signal_id AND a.version = s.current_version
                 AND a.venue_id = 'mock_alt' AND a.match_grade = $1))
      ORDER BY (m.plan #>> '{entry,maxPrice}')::numeric
               - (m.plan #>> '{entry,bestAskAtGeneration}')::numeric DESC, s.proposition_id, s.outcome_id
      LIMIT 20`,
    [altGrade ?? null],
  );
  let r: (typeof rows)[number] | undefined;
  for (const row of rows) if (!r && (await accept(row))) r = row;
  return r
    ? { id: r.id, title: r.title, search: r.title.split(' ')[0]!, listingId: r.listing_id }
    : null;
}

interface PlannedEntry {
  marketId: string;
  outcomeId: string;
  ask: string;
}
/**
 * For a test that needs the entry to SUCCEED: the price has not risen above the plan's, and stays for the
 * next 25 seconds. The mock book changes at every full minute, and an entry that could lose more down to
 * the plan's stop than planned is refused (STOP_LOSS_WITHIN_PLAN).
 */
export const enterableNow =
  (page: Page) =>
  async (o: PlannedEntry): Promise<boolean> => {
    if (Date.now() % 60_000 > 35_000) return false;
    const r = await page.request.get(`/api/markets/${o.marketId}`);
    const ask = (await r.json()).books?.[o.outcomeId]?.asks?.[0]?.price;
    return ask !== undefined && Number(ask) <= Number(o.ask);
  };

/** The feed card of one signal. */
export const signalCard = (page: Page, s: TriggeredSignal): Locator =>
  page.getByTestId('signal-card').filter({ has: page.locator(`a[href="/signals/${s.id}"]`) });

/** The title link inside a signal's feed card. */
export const signalLink = (page: Page, s: TriggeredSignal): Locator =>
  signalCard(page, s).locator(`a[href="/signals/${s.id}"]`);

/**
 * Open the feed on a triggered signal, narrowing it like a user would (the feed is paged). Signals are
 * produced by the pipeline at startup (server) or on the first request (serverless), hence the retry.
 */
export async function showTriggeredSignal(
  page: Page,
  altGrade?: string,
  accept?: Parameters<typeof triggeredSignal>[1],
): Promise<TriggeredSignal> {
  // All probability signals end together, every six hours at the full hour, and one with less than two minutes
  // left is not used. The next ones follow within a minute, so waiting that long is normal.
  const wait = 210_000;
  test.setTimeout(test.info().timeout + wait);
  let found: TriggeredSignal | null = null;
  await expect(async () => {
    await page.goto('/signals');
    found = await triggeredSignal(altGrade, accept);
    expect(found, 'a triggered probability/value signal exists').not.toBeNull();
    await page.getByRole('tab', { name: 'Entry triggered' }).click();
    await page.getByRole('searchbox', { name: 'Search' }).fill(found!.search);
    await expect(signalCard(page, found!)).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: wait });
  return found!;
}

/** Insert an in-app alert for a user (what the delivery job would have created). */
export async function insertAlert(
  email: string,
  o: { expiresInMs?: number; kind?: string } = {},
): Promise<string> {
  const sig = await grantedSignal();
  const [u] = await sql<{ id: string }>(`SELECT id FROM users WHERE email_normalized = lower($1)`, [
    email,
  ]);
  const [a] = await sql<{ id: string }>(
    `INSERT INTO alerts (user_id, signal_id, version, kind, dedupe_key, title, body, expires_at, link_path)
     VALUES ($1, $2, $3, $4, $5, 'E2E synthetic alert', 'SYNTHETIC · PAPER', now() + make_interval(secs => $6::double precision / 1000), $7)
     RETURNING id`,
    [
      u!.id,
      sig.id,
      sig.version,
      o.kind ?? 'ENTRY_TRIGGERED',
      `e2e-${Math.random().toString(16).slice(2)}`,
      o.expiresInMs ?? 3_600_000,
      `/signals/${sig.id}?v=${sig.version}`,
    ],
  );
  return a!.id;
}

export async function browserStatus(alertId: string): Promise<string> {
  const [r] = await sql<{ browser_status: string }>(
    `SELECT browser_status FROM alerts WHERE id = $1`,
    [alertId],
  );
  return r!.browser_status;
}

/** The alert was skipped as superseded AND its signal really has a newer version. */
export async function supersededMeanwhile(alertId: string): Promise<boolean> {
  const rows = await sql(
    `SELECT 1 FROM alerts a JOIN signals s USING (signal_id)
      WHERE a.id = $1 AND a.browser_status = 'SKIPPED_SUPERSEDED' AND s.current_version > a.version`,
    [alertId],
  );
  return rows.length > 0;
}

// ---- Build 6: run the real operator CLI and the real worker (one-shot) against the E2E database ------
import { execFileSync } from 'node:child_process';

const RUNTIME_URL =
  process.env.E2E_DATABASE_URL ??
  'postgres://synodos_app:synodos_app_local@localhost:5432/synodos_e2e';
const API_DIR = new URL('../../api/', import.meta.url).pathname;
const apiEnv = () => ({
  ...process.env,
  APP_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: RUNTIME_URL,
  WEB_ORIGIN: 'http://localhost:3100',
  PUBLIC_WEB_URL: 'http://localhost:3100',
  MAIL_TRANSPORT: 'console',
  INTEL_UNIVERSE: 'small',
});

/** `admin:resolve-market` (SYNTHETIC fixture resolution); returns the CLI's stdout. */
export function resolveMarketCli(args: string[]): string {
  return execFileSync('pnpm', ['exec', 'tsx', 'src/admin/resolutionCli.ts', ...args], {
    cwd: API_DIR,
    env: apiEnv(),
    encoding: 'utf8',
    timeout: 60_000,
  });
}

/** The dedicated worker in one-shot mode (`worker --once KINDS`): returns its job counts. */
export function runWorkerOnce(kinds: string): {
  claimed: number;
  succeeded: number;
  failed: number;
} {
  const out = execFileSync('pnpm', ['exec', 'tsx', 'src/worker.ts', '--once', kinds], {
    cwd: API_DIR,
    env: apiEnv(),
    encoding: 'utf8',
    timeout: 120_000,
  });
  const line = out
    .trim()
    .split('\n')
    .reverse()
    .find((l) => l.includes('"once":true'));
  if (!line) throw new Error(`worker --once printed no summary: ${out.slice(-500)}`);
  return JSON.parse(line) as { claimed: number; succeeded: number; failed: number };
}

/** A synthetic market this run can resolve (each run resolves one; candidates allow repeated runs). */
export async function unresolvedMarket(): Promise<string> {
  const candidates = [
    'alt-mck-1700-jun27',
    'syn-mck-1600-jun27',
    'alt-mck-below-1300-mar27',
    'syn-synz-25-mar27',
    'syn-syn-40-mar27',
  ];
  const rows = await sql<{ market_id: string }>(
    `SELECT DISTINCT market_id FROM market_resolution_events WHERE market_id = ANY ($1)`,
    [candidates],
  );
  const used = new Set(rows.map((r) => r.market_id));
  const m = candidates.find((c) => !used.has(c));
  if (!m) throw new Error('every candidate market is already resolved; reset the E2E database');
  return m;
}
