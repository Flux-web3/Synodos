import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { makeApp, type TestContext } from './helpers';

/**
 * Build 4 Workstream G — "no hidden or dormant live-trading route" as a structural, mutation-checked test
 * rather than a promise. Any new mutating route, execution adapter, signing/wallet dependency or live flag
 * fails here and needs an explicit, reviewed change (and, for live execution, a new ADR superseding ADR-010).
 */

const BASE = {
  APP_ENV: 'test',
  DATABASE_URL: 'postgres://x@localhost/y',
  WEB_ORIGIN: 'http://localhost:3000',
  PUBLIC_WEB_URL: 'http://localhost:3000',
};
const ROOT = join(__dirname, '..', '..', '..');
let t: TestContext;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(async () => {
  await t?.close();
});

/** Every registered route as "METHOD /path". */
function routes(): string[] {
  const out = new Set<string>();
  const tree = t.app.printRoutes({ commonPrefix: false, includeHooks: false, method: undefined });
  // printRoutes lists "path (METHODS)"; walk the tree lines into full paths.
  const stack: { depth: number; path: string }[] = [];
  for (const raw of tree.split('\n')) {
    const m = raw.match(/^([\s│├└─]*)(\S.*?) \(([^)]+)\)\s*$/) ?? raw.match(/^([\s│├└─]*)(\S.*)$/);
    if (!m) continue;
    const depth = m[1]!.length;
    while (stack.length && stack.at(-1)!.depth >= depth) stack.pop();
    const path = (stack.at(-1)?.path ?? '') + m[2]!.trim();
    stack.push({ depth, path });
    if (m[3])
      for (const method of m[3].split(',').map((s) => s.trim()))
        if (method !== 'HEAD' && method !== 'OPTIONS') out.add(`${method} ${path}`);
  }
  return [...out].sort();
}

const LIVE_WORDS =
  /(^|[/_-])(live|real|broker|route-order|order-routing|execute|execution|wallet|signer|sign|withdraw(al)?s?|deposits?|custody|transfer|connections?|credentials?|oauth|api-?keys?|private-?keys?|seed)([/_-]|$)/i;

const LIVE_WORDS_UPPER =
  /(^|_)(LIVE|REAL|BROKER|WALLET|SIGN|SIGNER|WITHDRAW|DEPOSIT|CUSTODY|TRANSFER|VENUE_ORDER)(_|$)/;

// The complete set of state-changing endpoints in this release. Adding one is a deliberate act: extend
// this list in the same change, after checking it cannot reach a venue or move real money.
const MUTATING_ALLOWLIST = [
  'POST /alerts/:id/browser-attempt',
  'POST /alerts/:id/browser-status',
  'POST /alerts/:id/read',
  'POST /auth/login',
  'POST /auth/logout',
  'POST /auth/password-reset/confirm',
  'POST /auth/password-reset/request',
  'POST /auth/password/change',
  'POST /auth/register',
  // Build 6: records an immutable user forecast (no order, no position, no money).
  'POST /forecasts',
  // Reads recorded prices around an event and stores a research result (session, rate limit; no order, no money).
  'POST /fundamental/event-studies',
  'POST /paper/entries',
  'POST /paper/preview',
  'POST /paper/reports/:reportId/exit',
  'POST /signals/:id/actions/:actionId/paper-entry',
  'PUT /alerts/preferences',
  'PUT /settings/preferences',
  'PUT /settings/risk-policy',
  'PUT /watchlist/:propositionId',
];

describe('no hidden or dormant live-trading path', () => {
  it('no route path names live execution, brokers, wallets, signing, custody, transfers or credentials', () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(20);
    const suspicious = all.filter((r) => LIVE_WORDS.test(r.split(' ')[1]!.replaceAll(':', '')));
    expect(suspicious).toEqual([]);
  });

  it('the state-changing routes are exactly the reviewed paper/account set (internal routes need the operator secret)', () => {
    const mutating = routes()
      .filter((r) => !r.startsWith('GET '))
      .filter((r) => !r.split(' ')[1]!.startsWith('/internal/'));
    expect(mutating).toEqual(MUTATING_ALLOWLIST);
    // Every mutating path that can create an order is a paper path.
    for (const r of mutating.filter((x) => /order|entry|exit/.test(x))) expect(r).toMatch(/paper/);
  });

  it('Build 6 durable execution: only the paper job handler calls the execution port, and every job kind is paper/synthetic', () => {
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(f) && /\.execution\.execute\(/.test(readFileSync(p, 'utf8')))
          callers.push(p.slice(ROOT.length + 1));
      }
    };
    walk(join(ROOT, 'apps/api/src'));
    expect(callers).toEqual(['apps/api/src/trading/paperService.ts']);
    const jobs = readFileSync(join(ROOT, 'apps/api/src/intel/jobs.ts'), 'utf8');
    const kinds = [...jobs.matchAll(/^\s+\| '([A-Z_]+)'/gm)].map((m) => m[1]!);
    expect(kinds).toContain('EXECUTE_PAPER_ORDER');
    for (const k of kinds) expect(k).not.toMatch(LIVE_WORDS_UPPER);
    // The resolution source is pinned to SYNTHETIC in the schema: no external resolution provider.
    const mig = readFileSync(
      join(ROOT, 'apps/api/migrations/0015_close_the_paper_loop.sql'),
      'utf8',
    );
    expect(mig).toMatch(/data_class\s+text NOT NULL CHECK \(data_class = 'SYNTHETIC'\)/);
  });

  it('the only ExecutionPort implementation is the paper simulator', () => {
    const impls: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx|js|mjs)$/.test(f)) {
          const src = readFileSync(p, 'utf8');
          for (const m of src.matchAll(/class\s+(\w+)\s+implements\s+[^{]*\bExecutionPort\b/g))
            impls.push(m[1]!);
        }
      }
    };
    for (const d of ['apps/api/src', 'packages/domain/src', 'packages/venues/src', 'apps/web/src'])
      walk(join(ROOT, d));
    expect(impls).toEqual(['PaperExecutionEngine']);
  });

  it('no package depends on a signing, wallet or exchange-trading library', () => {
    const BANNED =
      /^(ethers|viem|web3|@solana\/|@coral-xyz\/|ccxt|@polymarket\/clob-client|@metamask\/|wagmi|@walletconnect\/|bitcoinjs-lib|tweetnacl|@noble\/secp256k1|hdkey|bip39)/;
    for (const pkg of [
      'package.json',
      'apps/api/package.json',
      'apps/web/package.json',
      'packages/domain/package.json',
      'packages/venues/package.json',
    ]) {
      const j = JSON.parse(readFileSync(join(ROOT, pkg), 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >;
      const deps = Object.keys({
        ...j.dependencies,
        ...j.devDependencies,
        ...j.optionalDependencies,
      });
      expect(
        deps.filter((d) => BANNED.test(d)),
        pkg,
      ).toEqual([]);
    }
  });

  it('configuration has no live switch, and live-sounding environment variables change nothing', async () => {
    const keys = Object.keys(loadConfig(BASE));
    expect(
      keys.filter((k) => /LIVE|EXECUTION_MODE|SIGNER|WALLET|PRIVATE_KEY|BROKER/i.test(k)),
    ).toEqual([]);
    const c = loadConfig({
      ...BASE,
      LIVE_TRADING: 'true',
      EXECUTION_MODE: 'LIVE',
      ENABLE_LIVE: '1',
    } as never);
    expect(JSON.stringify(c)).not.toMatch(/LIVE_TRADING|EXECUTION_MODE|ENABLE_LIVE/);
    expect((await t.app.inject({ method: 'GET', url: '/health' })).json().liveTrading).toBe(false);
  });
});
