import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dec, type SimulationResult } from '@synodos/domain';
import { loadConfig } from '../src/config';
import { resolveMigrationsDir } from '../src/db/migrate';
import { sslOptions } from '../src/db/pool';
import { PaperExecutionEngine, type ExecutionPort } from '../src/trading/execution';
import { reconcileStaleOrders } from '../src/trading/reconciler';
import {
  Client,
  count,
  exitRequest,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

let t: TestContext;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

const cash = async (db: TestContext['db'], userId: string) =>
  dec(
    (
      await db.query<{ c: string }>(
        'SELECT COALESCE(SUM(amount),0) AS c FROM ledger_entries WHERE user_id = $1',
        [userId],
      )
    ).rows[0]!.c,
  );
const later = (ms: number) => new Date(Date.now() + ms);

describe('D1: malformed financial input is a 400, never a 500', () => {
  it('rejects a non-numeric probability with VALIDATION_FAILED', async () => {
    const { client } = await registeredClient(t.app);
    const res = await client.post(
      '/paper/entries',
      probabilityEntry({
        probability: {
          value: 'abc',
          source: 'USER_ESTIMATE',
          uncertaintyLow: null,
          uncertaintyHigh: null,
        },
      }),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });
  it('rejects malformed risk-policy values with VALIDATION_FAILED', async () => {
    const { client } = await registeredClient(t.app);
    const {
      policyId: _p,
      version: _v,
      ...policy
    } = (await client.get('/settings')).json().riskPolicy;
    for (const bad of [
      { maxSpread: 'abc' },
      { maxPositionNotional: '1e9' },
      { minNetEdgePerUnit: 'x' },
    ]) {
      const res = await client.put('/settings/risk-policy', { ...policy, ...bad });
      expect(res.statusCode).toBe(400);
    }
  });
  it('rejects an inverted uncertainty interval (D7)', async () => {
    const { client } = await registeredClient(t.app);
    const res = await client.post(
      '/paper/entries',
      probabilityEntry({
        probability: {
          value: '0.60',
          source: 'USER_ESTIMATE',
          uncertaintyLow: '0.70',
          uncertaintyHigh: '0.50',
        },
      }),
    );
    expect(res.statusCode).toBe(400);
  });
});

describe('D4: partial exits reconcile exactly between position and ledger', () => {
  it('3 contracts exited 1 + 2: Σ realized = proceeds − fees − buy notional, all values exact at 10 dp', async () => {
    const { client, userId } = await registeredClient(t.app);
    const entry = (await client.post('/paper/entries', probabilityEntry({ quantity: '3' }))).json();
    await client.post(`/paper/reports/${entry.reportId}/exit`, exitRequest({ quantity: '1' }));
    const mid = (
      await t.db.query('SELECT cost_basis FROM positions WHERE report_id = $1', [entry.reportId])
    ).rows[0];
    expect(dec(mid.cost_basis).decimalPlaces()).toBeLessThanOrEqual(10);
    await client.post(`/paper/reports/${entry.reportId}/exit`, exitRequest());
    const { rows: fills } = await t.db.query<{
      side: string;
      price: string;
      quantity: string;
      fee_total: string;
    }>('SELECT side, price, quantity, fee_total FROM fills WHERE report_id = $1', [entry.reportId]);
    let expected = dec('0');
    for (const f of fills) {
      const notional = dec(f.price).times(dec(f.quantity));
      expected = (f.side === 'SELL' ? expected.plus(notional) : expected.minus(notional)).minus(
        dec(f.fee_total),
      );
    }
    const pos = (
      await t.db.query(
        'SELECT realized_pnl, cost_basis, status FROM positions WHERE report_id = $1',
        [entry.reportId],
      )
    ).rows[0];
    const ledger = (
      await t.db.query<{ r: string }>(
        'SELECT SUM(realized_pnl) AS r FROM ledger_entries WHERE report_id = $1',
        [entry.reportId],
      )
    ).rows[0]!;
    expect(pos.status).toBe('CLOSED');
    expect(dec(pos.cost_basis).isZero()).toBe(true);
    expect(dec(pos.realized_pnl).equals(expected)).toBe(true);
    expect(dec(ledger.r).equals(expected)).toBe(true);
    expect((await cash(t.db, userId)).equals(dec('10000').plus(expected))).toBe(true);
  });
});

describe('D5: stranded orders are reconciled instead of waiting forever', () => {
  // Build 6: the API can no longer produce UNKNOWN (a failed recording is retried by the durable job), but
  // the reconciler still resolves legacy UNKNOWN rows (pre-Build-6 or operator-marked). The fixture
  // reproduces exactly that legacy state: an authorized order whose execution outcome was never recorded.
  it('UNKNOWN (execution not recorded) → FAILED, reservation released, report FAILED, cash untouched', async () => {
    const app = await makeApp({ env: { INTEL_PIPELINE_MODE: 'worker' } }); // the API only enqueues
    try {
      const { client, userId } = await registeredClient(app.app);
      const res = await client.post('/paper/entries', probabilityEntry());
      expect(res.statusCode).toBe(202);
      const reportId = res.json().reportId as string;
      const { rows: mine } = await app.db.query<{ id: string }>(
        'SELECT id FROM orders WHERE user_id = $1',
        [userId],
      );
      // Legacy stranded state: AUTHORIZED → SUBMITTING → UNKNOWN, report RECONCILIATION_REQUIRED.
      await app.db.query(
        `INSERT INTO order_events (order_id, from_status, to_status, reason, actor) VALUES
           ($1, 'AUTHORIZED', 'SUBMITTING', 'legacy fixture', 'test'), ($1, 'SUBMITTING', 'UNKNOWN', 'legacy fixture', 'test')`,
        [mine[0]!.id],
      );
      await app.db.query(`UPDATE orders SET status = 'UNKNOWN' WHERE id = $1`, [mine[0]!.id]);
      await app.db.query(
        `UPDATE trade_reports SET status = 'RECONCILIATION_REQUIRED' WHERE id = $1`,
        [reportId],
      );
      // Within the TTL this order is not touched.
      expect(
        (
          await reconcileStaleOrders(app.db, {
            now: new Date(),
            authorizedTtlMs: 60_000,
            unknownTtlMs: 60_000,
          })
        ).failed,
      ).not.toContain(mine[0]!.id);
      // The reconciler is global; assert on this test's order only.
      const r = await reconcileStaleOrders(app.db, {
        now: later(120_000),
        authorizedTtlMs: 60_000,
        unknownTtlMs: 60_000,
      });
      expect(r.failed).toContain(mine[0]!.id);
      const { rows } = await app.db.query(
        `SELECT o.status, o.reserved_amount, r.status AS report_status FROM orders o JOIN trade_reports r ON r.id = o.report_id WHERE o.user_id = $1`,
        [userId],
      );
      expect(rows[0].status).toBe('FAILED');
      expect(dec(rows[0].reserved_amount).isZero()).toBe(true);
      expect(rows[0].report_status).toBe('FAILED');
      expect((await cash(app.db, userId)).equals(dec('10000'))).toBe(true);
      const report = (await client.get(`/reports/${reportId}`)).json();
      expect(report.timeline.map((e: { event_type: string }) => e.event_type)).toContain(
        'TradeReportReconciled',
      );
      expect(report.integrity.status).toBe('VERIFIED');
      // Idempotent: a second run does not touch it again.
      const again = await reconcileStaleOrders(app.db, {
        now: later(240_000),
        authorizedTtlMs: 60_000,
        unknownTtlMs: 60_000,
      });
      expect([...again.failed, ...again.expired]).not.toContain(mine[0]!.id);
    } finally {
      await app.close();
    }
  });

  it('AUTHORIZED never submitted → EXPIRED; a late submission cannot resurrect it (race-safe transitions)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const atSimulator = new Promise<void>((r) => (reached = r));
    const slow: ExecutionPort = {
      mode: 'PAPER',
      execute: async (args): Promise<SimulationResult> => {
        reached();
        await gate; // simulates a process stalled between commit and simulation
        return new PaperExecutionEngine().execute(args);
      },
    };
    const app = await makeApp({ execution: slow });
    try {
      const { client, userId } = await registeredClient(app.app);
      const inflight = client.post('/paper/entries', probabilityEntry());
      await atSimulator;
      const { rows: mine } = await app.db.query<{ id: string }>(
        'SELECT id FROM orders WHERE user_id = $1',
        [userId],
      );
      const r = await reconcileStaleOrders(app.db, {
        now: later(120_000),
        authorizedTtlMs: 60_000,
        unknownTtlMs: 60_000,
      });
      expect(r.expired).toContain(mine[0]!.id);
      release();
      const res = await inflight;
      // The late recording is refused, not silently applied: the response reports the persisted truth
      // (Build 6 durable execution; the Build 1 synchronous path answered 500 here).
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ execution: 'COMPLETED', reportStatus: 'CANCELLED' });
      expect(res.json().order.status).toBe('EXPIRED');
      const { rows } = await app.db.query(
        `SELECT o.status, o.reserved_amount, r.status AS report_status FROM orders o JOIN trade_reports r ON r.id = o.report_id WHERE o.user_id = $1`,
        [userId],
      );
      expect(rows[0]).toMatchObject({ status: 'EXPIRED', report_status: 'CANCELLED' });
      expect(dec(rows[0].reserved_amount).isZero()).toBe(true);
      expect(
        await count(app.db, 'SELECT COUNT(*) AS n FROM fills WHERE user_id = $1', [userId]),
      ).toBe(0);
      expect((await cash(app.db, userId)).equals(dec('10000'))).toBe(true);
    } finally {
      release();
      await app.close();
    }
  });
});

describe('D11: direct API access is refused when the proxy secret is configured', () => {
  it('requires the proxy header except on health checks', async () => {
    const secret = 'p'.repeat(40);
    const app = await makeApp({ env: { INTERNAL_PROXY_SECRET: secret } });
    try {
      expect((await app.app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
      const direct = await app.app.inject({ method: 'GET', url: '/auth/session' });
      expect(direct.statusCode).toBe(403);
      const wrong = await app.app.inject({
        method: 'GET',
        url: '/auth/session',
        headers: { 'x-synodos-proxy-auth': 'q'.repeat(40) },
      });
      expect(wrong.statusCode).toBe(403);
      const viaProxy = new Client(app.app);
      const reg = await viaProxy.post(
        '/auth/register',
        { email: `proxy-${Date.now()}@example.com`, password: 'correct horse battery staple' },
        { 'x-synodos-proxy-auth': secret },
      );
      expect(reg.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });
});

describe('deployment safety: readiness and configuration fail loudly', () => {
  it('readiness is 503 when the database does not match the shipped migrations', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'synodos-ready-'));
    await cp(resolveMigrationsDir(), dir, { recursive: true });
    const okApp = await makeApp({ migrationsDir: resolveMigrationsDir() });
    try {
      expect((await okApp.app.inject({ method: 'GET', url: '/health/ready' })).json()).toEqual({
        status: 'ready',
      });
    } finally {
      await okApp.close();
    }
    await writeFile(join(dir, '9999_not_applied.sql'), 'SELECT 1;');
    const f = join(dir, '0003_reference_data.sql');
    await writeFile(f, (await readFile(f, 'utf8')) + '\n-- edited\n');
    const stale = await makeApp({ migrationsDir: dir });
    try {
      const res = await stale.app.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({
        status: 'migrations_out_of_sync',
        pending: 1,
        modified: 1,
      });
    } finally {
      await stale.close();
    }
  });

  it('staging configuration requires the proxy secret, TLS and distinct migration credentials', () => {
    const base = {
      APP_ENV: 'staging',
      DATABASE_URL: 'postgres://synodos_app:x@db.example/app',
      DATABASE_SSL: 'verify-full',
      WEB_ORIGIN: 'https://staging.example',
      PUBLIC_WEB_URL: 'https://staging.example',
      INTERNAL_PROXY_SECRET: 's'.repeat(32),
    };
    expect(() => loadConfig(base)).not.toThrow();
    expect(() => loadConfig({ ...base, INTERNAL_PROXY_SECRET: undefined })).toThrow(
      /INTERNAL_PROXY_SECRET/,
    );
    expect(() => loadConfig({ ...base, INTERNAL_PROXY_SECRET: 'short' })).toThrow(
      /INTERNAL_PROXY_SECRET/,
    );
    expect(() => loadConfig({ ...base, DATABASE_SSL: 'disable' })).toThrow(/DATABASE_SSL/);
    expect(() => loadConfig({ ...base, DATABASE_MIGRATION_URL: base.DATABASE_URL })).toThrow(
      /credentials must differ/,
    );
    // Error messages name variables only, never their values.
    try {
      loadConfig({ ...base, INTERNAL_PROXY_SECRET: 'short-secret-value' });
    } catch (err) {
      expect((err as Error).message).not.toContain('short-secret-value');
    }
  });

  it('production requires verified TLS and a readable CA file fails loudly when configured', () => {
    const base = {
      APP_ENV: 'production',
      DATABASE_URL: 'postgres://synodos_app:x@db.example/app',
      DATABASE_SSL: 'verify-full',
      WEB_ORIGIN: 'https://app.example',
      PUBLIC_WEB_URL: 'https://app.example',
      INTERNAL_PROXY_SECRET: 's'.repeat(32),
    };
    expect(() => loadConfig(base)).not.toThrow();
    // `require` encrypts without authenticating the server: accepted in staging, never in production.
    expect(() => loadConfig({ ...base, DATABASE_SSL: 'require' })).toThrow(/verify-full/);
    expect(() =>
      loadConfig({ ...base, APP_ENV: 'staging', DATABASE_SSL: 'require' }),
    ).not.toThrow();
    expect(() =>
      loadConfig({
        ...base,
        APP_ENV: 'staging',
        DATABASE_SSL: 'require',
        DATABASE_SSL_CA_FILE: '/x',
      }),
    ).toThrow(/DATABASE_SSL_CA_FILE/);
    // A configured but missing CA file must abort, not silently fall back to the system store.
    expect(() =>
      sslOptions({ DATABASE_SSL: 'verify-full', DATABASE_SSL_CA_FILE: '/nonexistent/ca.pem' }),
    ).toThrow(/ENOENT/);
    expect(sslOptions({ DATABASE_SSL: 'verify-full', DATABASE_SSL_CA_FILE: undefined })).toEqual({
      rejectUnauthorized: true,
    });
  });
});
