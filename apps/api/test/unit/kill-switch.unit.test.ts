import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createSyntheticMarketData,
  DEFAULT_DATA_RIGHTS_POLICIES,
  type MarketDataProvider,
} from '@synodos/venues';
import { PaperEntryRequest } from '@synodos/domain';
import type { Db, Queryable } from '../../src/db/pool';
import {
  assertEntriesAllowed,
  entryOrderStopped,
  killSwitchExitScope,
  setKillSwitch,
} from '../../src/intel/controls';
import type { JobContext, JobRow } from '../../src/intel/jobs';
import { monitorPaperExits } from '../../src/intel/signalPaper';
import { DEFAULT_PAPER_ASSUMPTIONS, PaperExecutionEngine } from '../../src/trading/execution';
import { defaultRiskPolicy } from '../../src/trading/defaults';
import { loadMarketContext } from '../../src/trading/evaluation';
import { PaperTradingService } from '../../src/trading/paperService';
import { TradeReportRepository } from '../../src/trading/repository';
import { FIXED_NOW, probabilityEntry } from '../helpers';

/**
 * Kill switch decisions and statement order, WITHOUT a database: a scripted stand-in answers the queries.
 * It proves what the code decides and in which order it asks. It cannot prove locking, constraints or
 * rollback: those are covered against a real PostgreSQL in kill-switch.test.ts.
 */
type Answer = unknown[] | ((params: unknown[]) => unknown[]);
class ScriptedDb {
  readonly log: { sql: string; params: unknown[] }[] = [];
  constructor(private readonly script: [RegExp, Answer][]) {}
  query = (text: string, params: unknown[] = []) => {
    const sql = text.replace(/\s+/g, ' ').trim();
    this.log.push({ sql, params });
    const hit = this.script.find(([re]) => re.test(sql));
    const rows = !hit ? [] : typeof hit[1] === 'function' ? hit[1](params) : hit[1];
    return Promise.resolve({ rows, rowCount: rows.length });
  };
  connect = () =>
    Promise.resolve({ query: this.query, on: () => this, off: () => this, release: () => {} });
  index(re: RegExp) {
    return this.log.findIndex((l) => re.test(l.sql));
  }
  get db() {
    return this as unknown as Db;
  }
}
const SWITCH = /^SELECT engaged FROM system_controls/;
const ENGAGED = [{ engaged: true }];
const RELEASED = [{ engaged: false }];
/** Answers in turn; the last answer repeats. */
const inTurn = (...xs: unknown[][]) => {
  let i = 0;
  return () => xs[Math.min(i++, xs.length - 1)]!;
};

const provider = createSyntheticMarketData({ now: () => FIXED_NOW });
const USER = randomUUID();

function service(db: ScriptedDb, onExecute: () => void = () => {}) {
  let executed = 0;
  const engine = new PaperExecutionEngine();
  const svc = new PaperTradingService({
    db: db.db,
    provider,
    providerTimeoutMs: 1_000,
    now: () => FIXED_NOW,
    execution: {
      mode: 'PAPER',
      execute: (a) => {
        executed += 1;
        onExecute();
        return engine.execute(a);
      },
    },
    reports: new TradeReportRepository(),
    assumptions: DEFAULT_PAPER_ASSUMPTIONS,
    executionMode: 'worker',
  });
  return { svc, executed: () => executed };
}

describe('new entries', () => {
  it('are refused while engaged, and when the switch row is missing (fail closed)', async () => {
    for (const rows of [ENGAGED, []])
      await expect(
        assertEntriesAllowed(new ScriptedDb([[SWITCH, rows]]).db as Queryable),
      ).rejects.toMatchObject({
        statusCode: 409,
        details: { reasonCodes: ['KILL_SWITCH_ENGAGED'] },
      });
    await expect(
      assertEntriesAllowed(new ScriptedDb([[SWITCH, RELEASED]]).db as Queryable),
    ).resolves.toBeUndefined();
  });

  it('a manual and a signal entry are both refused before anything is written', async () => {
    const signal = { signalId: 's', signalVersion: 1, actionId: 'a' } as never;
    for (const ref of [undefined, signal]) {
      const db = new ScriptedDb([[SWITCH, ENGAGED]]);
      const { svc, executed } = service(db);
      await expect(svc.enter(USER, probabilityEntry(), 'c', ref)).rejects.toMatchObject({
        statusCode: 409,
        details: { reasonCodes: ['KILL_SWITCH_ENGAGED'] },
      });
      expect(db.index(/^(INSERT|UPDATE|BEGIN)/)).toBe(-1);
      expect(executed()).toBe(0);
    }
  });

  it('a repeat of a request accepted earlier still gets its original answer', async () => {
    const body = probabilityEntry();
    const db = new ScriptedDb([
      [SWITCH, ENGAGED],
      [
        /FROM orders o JOIN trade_decisions d/,
        [
          {
            order_id: 'o',
            report_id: 'r',
            request: PaperEntryRequest.parse(body),
          },
        ],
      ],
      [
        /FROM orders o JOIN trade_reports r/,
        [
          {
            report_id: 'r',
            decision_id: 'd',
            forecast_id: null,
            status: 'FILLED',
            filled_quantity: '1',
            average_fill_price: '0.5',
            cancel_reason: null,
            report_status: 'OPEN',
          },
        ],
      ],
    ]);
    await expect(service(db).svc.enter(USER, body, 'c')).resolves.toMatchObject({
      replayed: true,
      orderId: 'o',
    });
  });

  it('an activation after the first check is caught inside the authorization transaction', async () => {
    const db = new ScriptedDb([
      [SWITCH, inTurn(RELEASED, ENGAGED)],
      [
        /FROM portfolios WHERE user_id/,
        [{ id: 'pf', starting_cash: '10000', base_currency: 'USD' }],
      ],
      ...evaluationScript(),
    ]);
    const { svc, executed } = service(db);
    await expect(svc.enter(USER, probabilityEntry(), 'c')).rejects.toMatchObject({
      statusCode: 409,
      details: { reasonCodes: ['KILL_SWITCH_ENGAGED'] },
    });
    const at = db.log.map((l) => l.sql);
    const begin = at.indexOf('BEGIN');
    const market = at.findIndex((s, i) => i > begin && /advisory_xact_lock_shared/.test(s));
    const lock = at.findIndex((s, i) => i > market && /advisory_xact_lock_shared/.test(s));
    const read = at.findIndex((s, i) => i > lock && SWITCH.test(s));
    expect(begin).toBeGreaterThan(-1);
    expect(db.log[market]!.params[0]).toMatch(/^resolution:/);
    expect(db.log[lock]!.params[0]).toBe('kill-switch');
    // The switch is read in a later statement than its lock, before any portfolio row is locked.
    expect(read).toBeGreaterThan(lock);
    expect(at[read + 1]).toBe('ROLLBACK');
    // Afterwards the service only looks whether a twin of this request was faster; it writes nothing.
    expect(at.slice(read + 2).filter((s) => !s.startsWith('SELECT o.id AS order_id'))).toEqual([]);
    expect(db.index(/^SELECT id FROM portfolios .* FOR UPDATE/)).toBe(-1);
    expect(db.index(/^INSERT INTO/)).toBe(-1);
    expect(executed()).toBe(0);
  });
});

/** The answers a new user's evaluation gets: default policies, starting cash, nothing open. */
function evaluationScript(): [RegExp, Answer][] {
  return [
    [
      /FROM venue_data_rights_policies/,
      ([venue]) =>
        DEFAULT_DATA_RIGHTS_POLICIES.filter((p) => p.venue === venue).map((policy) => ({ policy })),
    ],
    [/FROM risk_policies/, [{ id: randomUUID(), version: 1, policy: defaultRiskPolicy('10000') }]],
    [/AS realized_today/, [{ cash: '10000', exposure: '0', realized_today: '0' }]],
  ];
}

describe('entries already authorized but not filled', () => {
  const MARKET = 'mock-arvenia-election-2027';
  async function queued(purpose: 'ENTRY' | 'EXIT') {
    const ctx = await loadMarketContext(provider, 1_000, MARKET, 'yes');
    const ids = { orderId: randomUUID(), reportId: randomUUID(), decisionId: randomUUID() };
    const job = {
      id: '1',
      attempts: 1,
      payload: {
        ...ids,
        userId: USER,
        purpose,
        correlationId: 'c',
        exitReason: null,
        marketId: MARKET,
        outcomeId: 'yes',
        order: {
          side: purpose === 'ENTRY' ? 'BUY' : 'SELL',
          orderType: 'LIMIT',
          timeInForce: 'IOC',
          limitPrice: purpose === 'ENTRY' ? '0.50' : '0.01',
          quantity: '10',
          instrumentFamily: ctx.market.instrumentFamily,
        },
        bookSnapshotId: ctx.book.snapshotId,
        asksAllocated: true,
        bidsAllocated: true,
        profile: ctx.profile,
        feeSchedule: ctx.feeSchedule,
        authorizedAt: FIXED_NOW.toISOString(),
        deadlineMs: 60_000,
      },
    } as unknown as JobRow;
    const script: [RegExp, Answer][] = [
      [
        /^SELECT status, capability_profile_id/,
        [
          {
            status: 'AUTHORIZED',
            capability_profile_id: ctx.profile.profileId,
            capability_version: ctx.profile.version,
            fee_schedule_id: ctx.feeSchedule.scheduleId,
            fee_schedule_version: ctx.feeSchedule.version,
          },
        ],
      ],
      [/^SELECT book FROM market_snapshots/, [{ book: ctx.book }]],
      [/^SELECT status FROM orders/, [{ status: 'AUTHORIZED' }]],
      [
        /^SELECT status, user_id FROM trade_reports/,
        [{ status: 'PENDING_EXECUTION', user_id: USER }],
      ],
    ];
    const jobCtx = {
      job,
      workerId: 'w',
      now: () => FIXED_NOW,
      signal: new AbortController().signal,
      fence: () => Promise.resolve(),
      complete: () => Promise.resolve(),
    } as unknown as JobContext;
    return { job, jobCtx, script };
  }
  const stoppedBy = (db: ScriptedDb) =>
    db.log.find((l) => /^UPDATE orders SET reserved_amount = 0/.test(l.sql))?.params[1];

  it('engaged before the worker runs: expired, never sent to the simulator', async () => {
    const q = await queued('ENTRY');
    const db = new ScriptedDb([[SWITCH, ENGAGED], ...q.script]);
    const { svc, executed } = service(db);
    await svc.executionHandler(q.job, q.jobCtx);
    expect(executed()).toBe(0);
    expect(stoppedBy(db)).toBe('KILL_SWITCH_ENGAGED');
    expect(db.index(/^INSERT INTO (fills|positions|ledger_entries)/)).toBe(-1);
  });

  it('engaged during the simulation: the fill transaction sees it and expires the order', async () => {
    const q = await queued('ENTRY');
    let engaged = false;
    const db = new ScriptedDb([[SWITCH, () => [{ engaged }]], ...q.script]);
    const { svc, executed } = service(db, () => (engaged = true));
    await svc.executionHandler(q.job, q.jobCtx);
    expect(executed()).toBe(1);
    expect(stoppedBy(db)).toBe('KILL_SWITCH_ENGAGED');
    expect(db.index(/^INSERT INTO (fills|positions|ledger_entries)/)).toBe(-1);
  });

  it('activated and released again since the authorization: still expired', async () => {
    const db = new ScriptedDb([
      [SWITCH, RELEASED],
      [/ops\.kill_switch_engaged/, [{ '?column?': 1 }]],
    ]);
    await expect(entryOrderStopped(db.db as Queryable, randomUUID())).resolves.toBe(true);
    const none = new ScriptedDb([[SWITCH, RELEASED]]);
    await expect(entryOrderStopped(none.db as Queryable, randomUUID())).resolves.toBe(false);
  });

  it('exit orders are never stopped by the switch', async () => {
    const q = await queued('EXIT');
    const db = new ScriptedDb([[SWITCH, ENGAGED], ...q.script]);
    const { svc, executed } = service(db);
    // The stand-in has no position row, so recording fails later; only the stop decision matters here.
    await svc.executionHandler(q.job, q.jobCtx).catch(() => undefined);
    expect(executed()).toBe(1);
    expect(stoppedBy(db)).toBeUndefined();
    expect(db.index(SWITCH)).toBe(-1);
  });
});

describe('exit monitor', () => {
  const plan = {
    listing: { venueId: 'mock' },
    exit: { targetPrice: '0.99' },
    stop: { price: '0.01' },
    maxHoldSeconds: 1e9,
  };
  const row = (report_id: string, state: string, market_id = 'mock-arvenia-election-2027') => ({
    report_id,
    user_id: USER,
    market_id,
    outcome_id: 'yes',
    quantity: '10',
    cost_basis: '5',
    opened_at: FIXED_NOW,
    plan,
    state,
    strategy: 'PROBABILITY_VALUE',
  });
  async function pass(o: {
    engaged: boolean;
    pending?: string[];
    rows: ReturnType<typeof row>[];
    now?: Date;
    provider?: MarketDataProvider;
    exit?: (reportId: string) => Promise<unknown>;
  }) {
    const db = new ScriptedDb([
      [SWITCH, [{ engaged: o.engaged }]],
      [/FROM signal_paper_links l JOIN positions/, o.rows],
      [/^SELECT correlation_id AS id/, o.pending ? [{ id: 'act', ids: o.pending }] : []],
      [/^SELECT count\(\*\)::int AS n/, [{ n: 0 }]],
    ]);
    const exits: { reportId: string; reason: string; key: string; tif: string }[] = [];
    const result = await monitorPaperExits({
      db: db.db,
      provider: o.provider ?? provider,
      providerTimeoutMs: 1_000,
      now: () => o.now ?? FIXED_NOW,
      trading: {
        exit: async (
          _u: string,
          reportId: string,
          r: { reason: string; idempotencyKey: string; timeInForce: string },
        ) => {
          await o.exit?.(reportId);
          exits.push({ reportId, reason: r.reason, key: r.idempotencyKey, tif: r.timeInForce });
          return { reportStatus: 'CLOSED' };
        },
      } as unknown as PaperTradingService,
    });
    return { exits, result };
  }

  it('engaged: closes the position of an expired signal, which is otherwise held', async () => {
    const rows = [row('r1', 'EXPIRED')];
    expect((await pass({ engaged: false, rows })).exits).toEqual([]);
    expect((await pass({ engaged: true, rows })).exits).toMatchObject([
      { reportId: 'r1', reason: 'RISK_CONTROL', tif: 'IOC' },
    ]);
  });

  it('released early: still closes the positions of the activation, and only those', async () => {
    const rows = [row('old', 'EXPIRED'), row('new', 'ENTRY_TRIGGERED')];
    const { exits } = await pass({ engaged: false, pending: ['old'], rows });
    expect(exits.map((e) => e.reportId)).toEqual(['old']);
  });

  it('one failed exit or a dead venue does not stop the others, and is reported', async () => {
    const rows = [row('a', 'EXPIRED', 'no-such-market'), row('b', 'EXPIRED'), row('c', 'EXPIRED')];
    const { exits, result } = await pass({
      engaged: true,
      rows,
      exit: (id) => (id === 'b' ? Promise.reject(new Error('boom')) : Promise.resolve()),
    });
    expect(exits.map((e) => e.reportId)).toEqual(['c']);
    expect(result.errors).toEqual([
      { reportId: 'a', code: 'PROVIDER_UNAVAILABLE' },
      { reportId: 'b', code: 'ERROR' },
    ]);
  });

  it('no bid: the position stays open and the pass says so', async () => {
    const empty = {
      venue: provider.venue,
      getOrderBook: async (m: string, o: string) => ({
        ...(await provider.getOrderBook(m, o)),
        bids: [],
      }),
    } as unknown as MarketDataProvider;
    const { exits, result } = await pass({
      engaged: true,
      rows: [row('r1', 'EXPIRED')],
      provider: empty,
    });
    expect(exits).toEqual([]);
    expect(result.errors).toEqual([{ reportId: 'r1', code: 'NO_BID' }]);
  });

  it('a repeated pass in the same minute reuses its request key; the next minute may try again', async () => {
    const rows = [row('r1', 'EXPIRED')];
    const [a, b] = await Promise.all([
      pass({ engaged: true, rows }),
      pass({ engaged: true, rows }),
    ]);
    const next = await pass({ engaged: true, rows, now: new Date(FIXED_NOW.getTime() + 60_000) });
    expect(b.exits[0]!.key).toBe(a.exits[0]!.key);
    expect(next.exits[0]!.key).not.toBe(a.exits[0]!.key);
  });

  it('a missing switch row reads as engaged for exits too', async () => {
    const all = await killSwitchExitScope(new ScriptedDb([]).db as Queryable);
    expect(all('anything')).toBe(true);
  });
});

describe('changing the switch', () => {
  it('a missing switch row is an error, never a reported success', async () => {
    const db = new ScriptedDb([]);
    await expect(setKillSwitch(db.db, true, 'test')).rejects.toMatchObject({
      code: 'CONTROL_ROW_MISSING',
    });
    expect(db.log.at(-1)!.sql).toBe('ROLLBACK');
  });

  it('takes the exclusive lock first, then reads; a repeat adds no affected positions', async () => {
    const db = new ScriptedDb([
      [SWITCH, ENGAGED],
      [/AS activation/, [{ activation: 'first', ids: ['r1'] }]],
      [/AS n FROM positions/, [{ n: 2 }]],
      [/clock_timestamp/, [{ at: '2026-01-01T00:00:00.000000Z' }]],
    ]);
    const r = await setKillSwitch(db.db, true, 'again');
    expect(r).toMatchObject({
      changed: false,
      affectedReportIds: ['r1'],
      manualPositionsLeftOpen: 2,
    });
    expect(db.log[1]!.sql).toMatch(/pg_advisory_xact_lock\(/);
    expect(db.index(SWITCH)).toBe(2);
    expect(db.index(/kill_switch_position_affected/)).toBe(-1);
    const event = JSON.parse(String(db.log.at(-2)!.params[7])) as Record<string, unknown>;
    expect(event).toMatchObject({ repeatOf: 'first', reason: 'again' });
    expect(event).not.toHaveProperty('activatedAt');
  });
});
