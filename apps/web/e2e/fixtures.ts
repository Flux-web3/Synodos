// E2E fixtures that need the test database directly (owner connection, disposable *_e2e database only).
import { createRequire } from 'node:module';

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
