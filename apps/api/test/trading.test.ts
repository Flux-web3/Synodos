import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dec, type CanonicalMarket, type SimulationResult } from '@synodos/domain';
import { MockMarketDataProvider, type MarketDataProvider } from '@synodos/venues';
import { createPool, withTransaction, type Tx } from '../src/db/pool';
import { PaperExecutionEngine, type ExecutionPort } from '../src/trading/execution';
import {
  TradeReportRepository,
  upsertMarket,
  type EntryReportRecord,
} from '../src/trading/repository';
import { testConfig } from './env';
import {
  count,
  exitRequest,
  FIXED_NOW,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

/** Spy execution engine: counts calls so tests can prove the simulator was never reached. */
class SpyExecution implements ExecutionPort {
  readonly mode = 'PAPER' as const;
  calls = 0;
  private readonly inner = new PaperExecutionEngine();
  execute(args: Parameters<ExecutionPort['execute']>[0]): Promise<SimulationResult> {
    this.calls += 1;
    return this.inner.execute(args);
  }
}

let t: TestContext;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

const ledgerCash = async (userId: string) => {
  const { rows } = await t.db.query<{ cash: string }>(
    `SELECT COALESCE(SUM(amount), 0) AS cash FROM ledger_entries WHERE user_id = $1`,
    [userId],
  );
  return dec(rows[0]!.cash);
};

describe('preview', () => {
  it('evaluates without persisting anything', async () => {
    const { client, userId } = await registeredClient(t.app);
    const res = await client.post('/paper/preview', {
      engine: 'PROBABILITY',
      marketId: 'mock-arvenia-election-2027',
      outcomeId: 'yes',
      quantity: '100',
      limitPrice: '0.50',
      timeInForce: 'IOC',
      probability: { value: '0.60' },
      scalp: null,
      exitConditions: 'exit if coalition holds',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.persisted).toBe(false);
    expect(body.label).toBe('PAPER / SIMULATED');
    expect(body.dataClass).toBe('SYNTHETIC');
    expect(body.risk.decision).toBe('ALLOW');
    // Net EV = gross − fees exactly (no double-charged spread).
    expect(
      dec(body.probability.netEv).equals(
        dec(body.probability.grossEv).minus(dec(body.probability.expectedFeesTotal)),
      ),
    ).toBe(true);
    expect(
      await count(t.db, 'SELECT COUNT(*) AS n FROM trade_decisions WHERE user_id = $1', [userId]),
    ).toBe(0);
  });
  it('reports a missing exit plan as a failing check rather than inventing one', async () => {
    const { client } = await registeredClient(t.app);
    const res = await client.post('/paper/preview', {
      engine: 'PROBABILITY',
      marketId: 'mock-arvenia-election-2027',
      outcomeId: 'yes',
      quantity: '10',
      limitPrice: '0.50',
      timeInForce: 'IOC',
      probability: { value: '0.60' },
      scalp: null,
      exitConditions: null,
    });
    expect(res.json().risk.reasonCodes).toContain('EXIT_PLAN_DEFINED');
  });
});

describe('paper entry', () => {
  it('persists report + frozen snapshot, then simulates, posts fills, ledger and position consistently', async () => {
    const { client, userId } = await registeredClient(t.app);
    const res = await client.post('/paper/entries', probabilityEntry());
    expect(res.statusCode).toBe(201);
    const r = res.json();
    expect(r.label).toBe('PAPER / SIMULATED');
    expect(r.reportStatus).toBe('OPEN');
    expect(r.order.status).toBe('FILLED');

    const report = (await client.get(`/reports/${r.reportId}`)).json();
    expect(report.integrity.status).toBe('VERIFIED');
    expect(report.preTrade.identification.mode).toBe('PAPER');
    expect(report.preTrade.strategy.initiation).toBe('USER_MANUAL');
    expect(report.preTrade.estimatedProbability.source).toBe('USER_ESTIMATE');
    expect(report.preTrade.market.provenance.dataClass).toBe('SYNTHETIC');
    expect(report.preTrade.unavailable.map((u: { field: string }) => u.field)).toContain(
      'versions.probabilityModel',
    );
    expect(report.timeline.map((e: { event_type: string }) => e.event_type)).toEqual([
      'TradeReportCreated',
      'TradeReportEntrySnapshotFrozen',
      'TradeReportFirstFill',
      ...report.execution.fills.slice(1).map(() => 'TradeReportPartialFill'),
      'TradeReportOrderUpdated',
    ]);
    // Order lifecycle passes through risk before submission.
    expect(
      report.execution.orders[0].events.map((e: { to_status: string }) => e.to_status),
    ).toEqual(
      expect.arrayContaining(['CREATED', 'RISK_PENDING', 'AUTHORIZED', 'SUBMITTING', 'FILLED']),
    );

    // Accounting reconciles: ledger = starting cash − Σ(price × qty) − Σ fees, and equals −cost basis of the position.
    const fills = report.execution.fills as {
      price: string;
      quantity: string;
      fee_total: string;
    }[];
    const spent = fills.reduce(
      (a, f) => a.plus(dec(f.price).times(dec(f.quantity))).plus(dec(f.fee_total)),
      dec('0'),
    );
    expect((await ledgerCash(userId)).equals(dec('10000').minus(spent))).toBe(true);
    expect(dec(report.postTrade.position.cost_basis).equals(spent)).toBe(true);
    // Pre-trade estimate equals the paper result because the simulator uses the same snapshot (labelled as such).
    expect(dec(report.preTrade.order.expectedAveragePrice).toFixed(6)).toBe(
      report.execution.entry.averagePrice,
    );
    expect(report.postTrade.mark.kind).toMatch(/ESTIMATE/);
  });

  it('is idempotent: replaying the same key returns the same report; a different payload conflicts', async () => {
    const { client, userId } = await registeredClient(t.app);
    const body = probabilityEntry();
    const a = await client.post('/paper/entries', body);
    const b = await client.post('/paper/entries', body);
    expect(b.statusCode).toBe(200);
    expect(b.json().replayed).toBe(true);
    expect(b.json().reportId).toBe(a.json().reportId);
    expect(await count(t.db, 'SELECT COUNT(*) AS n FROM orders WHERE user_id = $1', [userId])).toBe(
      1,
    );
    const c = await client.post('/paper/entries', { ...body, quantity: '50' });
    expect(c.statusCode).toBe(409);
  });

  it('IOC partial fill keeps the remainder visible and FOK is all-or-nothing', async () => {
    const { client } = await registeredClient(t.app);
    // Raise caps so only depth limits the fill.
    await client.put('/settings/risk-policy', {
      ...(await client.get('/settings')).json().riskPolicy,
      maxPositionNotional: '9000',
      maxLossPerTrade: '9000',
      maxMarketExposure: '9000',
      minFillRatio: '0.01',
      policyId: undefined,
      version: undefined,
    });
    // First: it takes nothing, so everything on offer is still there for the next entry.
    const fok = await client.post(
      '/paper/entries',
      probabilityEntry({ quantity: '5000', limitPrice: '0.45', timeInForce: 'FOK' }),
    );
    expect(fok.json().order.status).toBe('CANCELLED');
    expect(fok.json().order.filledQuantity).toBe('0');
    expect(fok.json().reportStatus).toBe('UNFILLED');
    const ioc = await client.post(
      '/paper/entries',
      probabilityEntry({ quantity: '5000', limitPrice: '0.45' }),
    );
    expect(ioc.statusCode).toBe(201);
    expect(ioc.json().order.status).toBe('CANCELLED');
    expect(dec(ioc.json().order.filledQuantity).lessThan(dec('5000'))).toBe(true);
    expect(ioc.json().reportStatus).toBe('OPEN');
  });
});

describe('risk rejections are decisions, not trades', () => {
  it.each([
    ['halted market', { marketId: 'mock-league-final-halted' }, 'MARKET_TRADABLE'],
    ['unsupported instrument family', { marketId: 'mock-combo-parlay' }, 'INSTRUMENT_SUPPORTED'],
    [
      'edge below floor',
      {
        probability: {
          value: '0.40',
          source: 'USER_ESTIMATE',
          uncertaintyLow: null,
          uncertaintyHigh: null,
        },
      },
      'NET_EDGE_ABOVE_FLOOR',
    ],
    ['off-tick price', { limitPrice: '0.505' }, 'ORDER_CAPABILITY'],
    ['position notional cap', { quantity: '5000', limitPrice: '0.99' }, 'POSITION_NOTIONAL_LIMIT'],
  ])('%s → 422, logged REJECT, no report/order', async (_name, overrides, code) => {
    const { client, userId } = await registeredClient(t.app);
    const res = await client.post('/paper/entries', probabilityEntry(overrides));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('RISK_REJECTED');
    expect(res.json().error.details.reasonCodes).toContain(code);
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM trade_decisions WHERE user_id = $1 AND decision = 'REJECT'`,
        [userId],
      ),
    ).toBe(1);
    expect(
      await count(t.db, 'SELECT COUNT(*) AS n FROM trade_reports WHERE user_id = $1', [userId]),
    ).toBe(0);
    expect(await count(t.db, 'SELECT COUNT(*) AS n FROM orders WHERE user_id = $1', [userId])).toBe(
      0,
    );
    const decisions = (await client.get('/decisions')).json().items;
    expect(decisions[0].classification).toBe('REJECTED_CANDIDATE');
  });

  it('scalp entries are OFF by default (DEC-012) and allowed once enabled with a full exit plan', async () => {
    const { client } = await registeredClient(t.app);
    const plan = {
      targetExitPrice: '0.55',
      stopExitPrice: '0.38',
      maxHoldSeconds: 3600,
      assumedTargetProbability: '0.4',
      finalOutcomeProbability: '0.03',
      signalDescription: 'Order-flow imbalance after fictional listing rumour',
    };
    const scalp = probabilityEntry({
      engine: 'SCALP',
      tradeType: 'LOW_PRICE_MOMENTUM_SCALP',
      probability: null,
      scalp: plan,
    });
    const off = await client.post('/paper/entries', scalp);
    expect(off.statusCode).toBe(422);
    expect(off.json().error.details.reasonCodes).toEqual(['SCALP_ENTRIES_ENABLED']);
    const policy = (await client.get('/settings')).json().riskPolicy;
    await client.put('/settings/risk-policy', {
      ...policy,
      scalpEntriesEnabled: true,
      policyId: undefined,
      version: undefined,
    });
    // The best bid there is 0.01, the lowest price there is: no stop can lie below it.
    const reached = await client.post('/paper/entries', {
      ...scalp,
      marketId: 'mock-mockcoin-100k-2027',
      quantity: '500',
      limitPrice: '0.10',
      scalp: { ...plan, targetExitPrice: '0.09', stopExitPrice: '0.01' },
      idempotencyKey: crypto.randomUUID(),
    });
    expect(reached.statusCode).toBe(422);
    expect(reached.json().error.details.reasonCodes).toEqual(['STOP_BELOW_BID']);
    const on = await client.post('/paper/entries', {
      ...scalp,
      idempotencyKey: crypto.randomUUID(),
    });
    expect(on.statusCode).toBe(201);
    const report = (await client.get(`/reports/${on.json().reportId}`)).json();
    expect(report.preTrade.strategy.tradeType).toBe('LOW_PRICE_MOMENTUM_SCALP');
    // Final-outcome probability is recorded separately from the scalp price thesis.
    expect(report.preTrade.estimatedProbability.value).toBe('0.03');
    expect(report.preTrade.expectedValue.scalp.signalDescription).toMatch(/imbalance/);
    expect(report.preTrade.rationale.systemAssumptions.join(' ')).toMatch(/USER ASSUMPTION/);
    expect(report.preTrade.risk.policyVersion).toBe(2);
  });

  it('rejects trade types that do not belong to the engine', async () => {
    const { client } = await registeredClient(t.app);
    expect(
      (await client.post('/paper/entries', probabilityEntry({ tradeType: 'SCALP_MOMENTUM' })))
        .statusCode,
    ).toBe(400);
  });
});

describe('Trade Decision Report must be persisted before submission', () => {
  class FailingReports extends TradeReportRepository {
    override async createEntryReport(): Promise<void> {
      throw new Error('simulated report store outage');
    }
  }
  class FailsAfterWritingReports extends TradeReportRepository {
    override async createEntryReport(tx: Tx, r: EntryReportRecord): Promise<void> {
      await super.createEntryReport(tx, r);
      throw new Error('failure after partial report write');
    }
  }

  it.each([
    ['report store unavailable', new FailingReports()],
    ['failure after partial write (rolled back)', new FailsAfterWritingReports()],
  ])(
    '%s → 503, simulator never called, nothing persisted, cash unchanged',
    async (_name, reports) => {
      const spy = new SpyExecution();
      const broken = await makeApp({ reports, execution: spy });
      try {
        const { client, userId } = await registeredClient(broken.app);
        const res = await client.post('/paper/entries', probabilityEntry());
        expect(res.statusCode).toBe(503);
        expect(res.json().error.code).toBe('REPORT_PERSISTENCE_FAILED');
        expect(spy.calls).toBe(0);
        for (const table of [
          'trade_reports',
          'trade_report_versions',
          'orders',
          'fills',
          'positions',
        ]) {
          const col =
            table === 'trade_report_versions'
              ? 'report_id IN (SELECT id FROM trade_reports WHERE user_id = $1)'
              : 'user_id = $1';
          expect(
            await count(broken.db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${col}`, [userId]),
          ).toBe(0);
        }
        expect(
          await count(broken.db, `SELECT COUNT(*) AS n FROM trade_decisions WHERE user_id = $1`, [
            userId,
          ]),
        ).toBe(0);
        expect((await ledgerCash(userId)).equals(dec('10000'))).toBe(true);
        expect(
          await count(
            broken.db,
            `SELECT COUNT(*) AS n FROM audit_events WHERE subject_user_id = $1 AND action = 'trade.report_persistence_failed'`,
            [userId],
          ),
        ).toBe(1);
      } finally {
        await broken.close();
      }
    },
  );

  it('the simulator is only reached after the report is durably committed', async () => {
    // A SEPARATE connection only sees committed rows, so querying it at submission time proves the
    // report, frozen snapshot and AUTHORIZED order were committed before the simulator ran.
    const observer = createPool(testConfig());
    const seen: { reports: number; versions: number; authorized: number }[] = [];
    let userId = '';
    const probe = await makeApp({
      execution: {
        mode: 'PAPER',
        execute: async (args) => {
          seen.push({
            reports: await count(
              observer,
              `SELECT COUNT(*) AS n FROM trade_reports WHERE user_id = $1 AND status = 'PENDING_EXECUTION'`,
              [userId],
            ),
            versions: await count(
              observer,
              `SELECT COUNT(*) AS n FROM trade_report_versions v JOIN trade_reports r ON r.id = v.report_id WHERE r.user_id = $1`,
              [userId],
            ),
            authorized: await count(
              observer,
              `SELECT COUNT(*) AS n FROM orders WHERE user_id = $1 AND status = 'AUTHORIZED'`,
              [userId],
            ),
          });
          return new PaperExecutionEngine().execute(args);
        },
      },
    });
    try {
      const u = await registeredClient(probe.app);
      userId = u.userId;
      expect((await u.client.post('/paper/entries', probabilityEntry())).statusCode).toBe(201);
      expect(seen).toEqual([{ reports: 1, versions: 1, authorized: 1 }]);
    } finally {
      await probe.close();
      await observer.end();
    }
  });

  // Build 6 (durable execution) supersedes the Build 1 contract "recording failure → UNKNOWN +
  // RECONCILIATION_REQUIRED + 500": nothing was committed, so the order is honestly still AUTHORIZED and
  // its durable job retries from the frozen inputs. The safety properties are unchanged and asserted here:
  // never a false success, no fills, reservation held while pending, released when it finally expires.
  it('a recording failure after simulation is never a false success: 202, still AUTHORIZED, no fills, job retried', async () => {
    const corrupt: ExecutionPort = {
      mode: 'PAPER',
      execute: async (args) => {
        const r = await new PaperExecutionEngine().execute(args);
        return { ...r, fills: r.fills.map((f) => ({ ...f, sequence: 0 })) }; // violates fills.sequence > 0
      },
    };
    const app = await makeApp({ execution: corrupt });
    try {
      const { client, userId } = await registeredClient(app.app);
      const res = await client.post('/paper/entries', probabilityEntry());
      expect(res.statusCode).toBe(202);
      expect(res.json()).toMatchObject({ execution: 'QUEUED', reportStatus: 'PENDING_EXECUTION' });
      expect(res.json().order.status).toBe('AUTHORIZED');
      const { rows } = await app.db.query<{ status: string; rstatus: string }>(
        `SELECT o.status, r.status AS rstatus FROM orders o JOIN trade_reports r ON r.id = o.report_id WHERE o.user_id = $1`,
        [userId],
      );
      expect(rows).toEqual([{ status: 'AUTHORIZED', rstatus: 'PENDING_EXECUTION' }]);
      expect(
        await count(app.db, `SELECT COUNT(*) AS n FROM fills WHERE user_id = $1`, [userId]),
      ).toBe(0);
      expect(
        await count(
          app.db,
          `SELECT COUNT(*) AS n FROM ledger_entries WHERE user_id = $1 AND entry_type <> 'SIMULATED_DEPOSIT'`,
          [userId],
        ),
      ).toBe(0);
      // The pending order keeps its risk reservation; its job failed once and is scheduled to retry.
      const { rows: res2 } = await app.db.query<{ reserved_amount: string }>(
        `SELECT reserved_amount FROM orders WHERE user_id = $1`,
        [userId],
      );
      expect(dec(res2[0]!.reserved_amount).greaterThan(0)).toBe(true);
      const { rows: job } = await app.db.query<{
        status: string;
        attempts: number;
        last_error_category: string;
      }>(
        `SELECT j.status, j.attempts, j.last_error_category FROM jobs j JOIN orders o ON j.dedupe_key = 'paper-exec:' || o.id::text WHERE o.user_id = $1`,
        [userId],
      );
      expect(job[0]).toMatchObject({
        status: 'QUEUED',
        attempts: 1,
        last_error_category: 'DB_23514',
      });
    } finally {
      await app.close();
    }
  });
});

describe('exits', () => {
  it('partial then full exit append to the same report and realise P&L from fills', async () => {
    const { client, userId } = await registeredClient(t.app);
    const entry = (
      await client.post('/paper/entries', probabilityEntry({ quantity: '100' }))
    ).json();
    const partial = await client.post(
      `/paper/reports/${entry.reportId}/exit`,
      exitRequest({ quantity: '40' }),
    );
    expect(partial.statusCode).toBe(201);
    expect(partial.json().reportStatus).toBe('OPEN'); // residual exposure stays visible
    const full = await client.post(
      `/paper/reports/${entry.reportId}/exit`,
      exitRequest({ reason: 'THESIS_INVALIDATION' }),
    );
    expect(full.json().reportStatus).toBe('CLOSED');
    const report = (await client.get(`/reports/${entry.reportId}`)).json();
    expect(report.execution.orders).toHaveLength(3);
    expect(report.postTrade.exitReason).toBe('THESIS_INVALIDATION');
    expect(report.integrity.status).toBe('VERIFIED'); // frozen snapshot untouched by later events
    // Realised P&L equals proceeds − exit fees − entry cost, and the ledger agrees.
    const f = report.execution;
    const expected = dec(f.exit.notional)
      .minus(dec(f.exit.fees))
      .minus(dec(f.entry.notional))
      .minus(dec(f.entry.fees));
    expect(dec(report.postTrade.realizedPnl).equals(expected)).toBe(true);
    const { rows } = await t.db.query<{ realized: string }>(
      `SELECT SUM(realized_pnl) AS realized FROM ledger_entries WHERE user_id = $1`,
      [userId],
    );
    expect(dec(rows[0]!.realized).equals(expected)).toBe(true);
    expect((await ledgerCash(userId)).equals(dec('10000').plus(expected))).toBe(true);
    // A closed report cannot be exited again.
    expect(
      (await client.post(`/paper/reports/${entry.reportId}/exit`, exitRequest())).statusCode,
    ).toBe(409);
  });

  it('rejects over-sized exits through the exit risk gate', async () => {
    const { client } = await registeredClient(t.app);
    const entry = (
      await client.post('/paper/entries', probabilityEntry({ quantity: '10' }))
    ).json();
    const res = await client.post(
      `/paper/reports/${entry.reportId}/exit`,
      exitRequest({ quantity: '11' }),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.reasonCodes).toContain('POSITION_SUFFICIENT');
    const report = (await client.get(`/reports/${entry.reportId}`)).json();
    expect(report.timeline.at(-1).event_type).toBe('TradeReportRiskEvent');
  });
});

describe('tenant isolation', () => {
  it('a user cannot read, export or exit another user’s report', async () => {
    const a = await registeredClient(t.app);
    const b = await registeredClient(t.app);
    const body = probabilityEntry();
    const entry = (await a.client.post('/paper/entries', body)).json();
    expect((await b.client.get(`/reports/${entry.reportId}`)).statusCode).toBe(404);
    expect((await b.client.get(`/reports/${entry.reportId}/export.json`)).statusCode).toBe(404);
    expect(
      (await b.client.post(`/paper/reports/${entry.reportId}/exit`, exitRequest())).statusCode,
    ).toBe(404);
    expect((await b.client.get('/reports')).json().items).toEqual([]);
    expect((await b.client.get('/portfolio')).json().positions).toEqual([]);
    // The same idempotency key used by another user is independent (no cross-tenant replay leak).
    const other = await b.client.post('/paper/entries', body);
    expect(other.statusCode).toBe(201);
    expect(other.json().reportId).not.toBe(entry.reportId);
  });
});

describe('risk reservations under concurrency', () => {
  it('concurrent entries cannot jointly exceed the market exposure cap', async () => {
    const { client, userId } = await registeredClient(t.app);
    // Defaults: maxPositionNotional 500, maxMarketExposure 1000. Each order costs ~430.
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        client.post('/paper/entries', probabilityEntry({ quantity: '1000', limitPrice: '0.45' })),
      ),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201).length).toBeLessThanOrEqual(2);
    expect(codes.filter((c) => c === 422).length).toBeGreaterThanOrEqual(2);
    const { rows } = await t.db.query<{ exposure: string }>(
      `SELECT COALESCE(SUM(cost_basis), 0) AS exposure FROM positions WHERE user_id = $1 AND status = 'OPEN'`,
      [userId],
    );
    expect(dec(rows[0]!.exposure).lessThanOrEqualTo(dec('1000'))).toBe(true);
  });
});

describe('first use of a market by several users at once', () => {
  const template = async () =>
    (await new MockMarketDataProvider({ now: () => FIXED_NOW }).getMarket(
      'mock-arvenia-election-2027',
    ))!;

  it('every concurrent first write succeeds: no deadlock, no duplicate-key error', async () => {
    const base = await template();
    const db = createPool(testConfig({ DATABASE_POOL_MAX: '8' }));
    const failures: string[] = [];
    try {
      await Promise.all(Array.from({ length: 8 }, () => db.query('SELECT 1'))); // open every connection
      for (let i = 0; i < 150; i += 1) {
        const m = { ...base, marketId: `race-${i}`, venueMarketId: `race-${i}` };
        await Promise.all(
          Array.from({ length: 8 }, () =>
            withTransaction(db, (tx) => upsertMarket(tx, m)).catch((e: { code?: string }) =>
              failures.push(String(e.code)),
            ),
          ),
        );
      }
    } finally {
      await db.end();
    }
    expect(failures).toEqual([]);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM markets WHERE market_id LIKE 'race-%'`),
    ).toBe(150);
  });

  it('an existing market is still updated; another market under the same venue id is refused', async () => {
    const m = { ...(await template()), marketId: 'upsert-a', venueMarketId: 'upsert-a' };
    await upsertMarket(t.db, m);
    await upsertMarket(t.db, { ...m, question: 'Reworded?' });
    const { rows } = await t.db.query(`SELECT question FROM markets WHERE market_id = 'upsert-a'`);
    expect(rows).toEqual([{ question: 'Reworded?' }]);
    await expect(upsertMarket(t.db, { ...m, marketId: 'upsert-b' })).rejects.toThrow();
    expect(
      await count(t.db, `SELECT count(*) AS n FROM markets WHERE market_id = 'upsert-b'`),
    ).toBe(0);
  });
});

describe('data-rights gate and provider failures', () => {
  /** Synthetic provider that claims to be Polymarket: rights must fail closed for that venue. */
  class PretendPolymarket implements MarketDataProvider {
    readonly venue = 'polymarket' as const;
    readonly dataClass = 'SYNTHETIC' as const;
    private readonly inner = new MockMarketDataProvider({ now: () => FIXED_NOW });
    private relabel = (m: CanonicalMarket): CanonicalMarket => ({ ...m, venue: 'polymarket' });
    async discoverMarkets() {
      return (await this.inner.discoverMarkets()).map(this.relabel);
    }
    async getMarket(id: string) {
      const m = await this.inner.getMarket(id);
      return m && this.relabel(m);
    }
    getOrderBook(id: string, o: string) {
      return this.inner.getOrderBook(id, o);
    }
    getMarketStatus(id: string) {
      return this.inner.getMarketStatus(id);
    }
    getResolution(id: string) {
      return this.inner.getResolution(id);
    }
    getPriceHistory(id: string, o: string, f: Date, to: Date) {
      return this.inner.getPriceHistory(id, o, f, to);
    }
    async getFeeSchedule(id: string) {
      return { ...(await this.inner.getFeeSchedule(id)), venue: 'polymarket' as const };
    }
    async getCapabilityProfile(id: string) {
      return { ...(await this.inner.getCapabilityProfile(id)), venue: 'polymarket' as const };
    }
  }

  it('blocks trading and customer display for a venue without written data rights', async () => {
    const app = await makeApp({ provider: new PretendPolymarket() });
    try {
      const { client } = await registeredClient(app.app);
      const list = (await client.get('/markets')).json().items;
      expect(list[0].displayPermission).toBe('REVIEW_REQUIRED');
      expect(list[0].question).toBeUndefined(); // nothing displayed without permission
      const res = await client.post('/paper/entries', probabilityEntry());
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.reasonCodes).toContain('DATA_RIGHTS');
    } finally {
      await app.close();
    }
  });

  it('times out an unresponsive provider with 503 and evaluates nothing', async () => {
    const hanging = new MockMarketDataProvider();
    hanging.getMarket = () => new Promise(() => undefined);
    const app = await makeApp({ provider: hanging, env: { PROVIDER_TIMEOUT_MS: '150' } });
    try {
      const { client, userId } = await registeredClient(app.app);
      const res = await client.post('/paper/entries', probabilityEntry());
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('PROVIDER_UNAVAILABLE');
      expect(
        await count(app.db, 'SELECT COUNT(*) AS n FROM trade_decisions WHERE user_id = $1', [
          userId,
        ]),
      ).toBe(0);
    } finally {
      await app.close();
    }
  });
});
