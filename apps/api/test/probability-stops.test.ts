import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  dec,
  signalVersionHash,
  type BookLevel,
  type OrderBookSnapshot,
  type SignalVenueActionPlan,
} from '@synodos/domain';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import { monitorPaperExits, SignalPaperService } from '../src/intel/signalPaper';
import { DEFAULT_PAPER_ASSUMPTIONS, PaperExecutionEngine } from '../src/trading/execution';
import { PaperTradingService } from '../src/trading/paperService';
import { TradeReportRepository } from '../src/trading/repository';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import { count, makeApp, registeredClient, type Client, type TestContext } from './helpers';
import { buy, now, setClock, universe } from './tradeKit';

/**
 * Probability signals from plan to exit: every stop is a real one, it is checked again on the book the
 * entry fills on, and it is never moved. Same universe and minute in which v1 offered a stop at the bid.
 */
type Body = any;
setClock(new Date('2026-12-23T04:40:00.000Z'));
const synthetic = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
const books = new Map<string, { bids: BookLevel[]; asks: BookLevel[] }>();
const provider = new Proxy(synthetic, {
  get(target, prop) {
    if (prop === 'getOrderBook')
      return async (m: string, o: string): Promise<OrderBookSnapshot> => {
        const book = await target.getOrderBook(m, o);
        const own = books.get(`${m}:${o}`);
        // A different book is a different snapshot; the stored one is found by its id.
        return own ? { ...book, ...own, snapshotId: `test:${JSON.stringify([m, o, own])}` } : book;
      };
    const v = Reflect.get(target, prop, target) as unknown;
    return typeof v === 'function' ? v.bind(target) : v;
  },
}) as MarketDataProvider;

interface Offer {
  signal_id: string;
  action_id: string;
  plan: SignalVenueActionPlan;
  permitted: boolean;
}
let t: TestContext;
let admin: Db;
let trading: PaperTradingService;
/** Every tradable plan; `enterable`: those whose sources the reference data allows for an entry. */
let offers: Offer[];
let enterable: Offer[];
const DB = 'valuestop' as const;

const lv = (price: string, quantity = '1000') => ({ price, quantity });
const add = (price: string, by: string) => dec(price).plus(by).toFixed();
const stopOf = (o: Offer) => o.plan.stop.price!;
const askOf = (o: Offer) => o.plan.entry.bestAskAtGeneration!;
const bidOf = (o: Offer) => o.plan.exit.bestBidAtGeneration!;
const setBook = (o: Offer, bids: BookLevel[], ask: string | BookLevel[] = askOf(o)) =>
  books.set(`${o.plan.listing.marketId}:${o.plan.listing.outcomeId}`, {
    bids,
    asks: typeof ask === 'string' ? [lv(ask)] : ask,
  });
const enter = (c: Client, o: Offer) =>
  c.post(`/signals/${o.signal_id}/actions/${o.action_id}/paper-entry`, {
    idempotencyKey: randomUUID(),
  });
const opened = async (c: Client, o: Offer): Promise<string> => {
  const r = await enter(c, o);
  expect(r.statusCode, r.body).toBe(201);
  return r.json().reportId;
};
const monitor = () =>
  monitorPaperExits({ db: t.db, trading, provider, providerTimeoutMs: 500, now });
const exitOf = async (id: string) => (await monitor()).exited.find((x) => x.reportId === id);
const report = async (c: Client, id: string): Promise<Body> =>
  (await c.get(`/reports/${id}`)).json();
const trader = async () => (await registeredClient(t.app)).client;
/** An offer with room for every price move below, whose book is a plain one at the plan's prices. */
const plain = (outcome: 'yes' | 'no') =>
  enterable.find(
    (o) =>
      o.plan.listing.outcomeId === outcome &&
      o.plan.economics.expectedAveragePrice === askOf(o) &&
      dec(stopOf(o)).greaterThan('0.05') &&
      dec(o.plan.entry.limitPrice!).greaterThan(add(askOf(o), '0.03')) &&
      dec(o.plan.exit.targetPrice!).greaterThan(add(askOf(o), '0.03')),
  )!;

beforeAll(async () => {
  t = await makeApp({
    now,
    provider,
    universe,
    env: { DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, DB), INTEL_UNIVERSE: 'medium' },
  });
  admin = createPool(testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, DB) }));
  trading = new PaperTradingService({
    db: t.db,
    provider,
    providerTimeoutMs: 500,
    now,
    execution: new PaperExecutionEngine(DEFAULT_PAPER_ASSUMPTIONS),
    reports: new TradeReportRepository(),
    assumptions: DEFAULT_PAPER_ASSUMPTIONS,
    executionMode: 'expedite',
    executionDeadlineMs: 60_000,
    jobLeaseMs: 60_000,
  });
  await t.app.intel.runNow();
  offers = (
    await admin.query<Offer>(
      `SELECT a.signal_id, a.action_id, a.plan,
              ARRAY(SELECT jsonb_array_elements_text(v.content#>'{provenance,sources}')) <@ ARRAY(
                SELECT p.source_id FROM data_source_policies p WHERE p.policy->>'status' = 'GRANTED') AS permitted
         FROM signal_venue_actions a
         JOIN signal_versions v ON v.signal_id = a.signal_id AND v.version = a.version
         JOIN signals s ON s.signal_id = a.signal_id AND s.current_version = a.version
        WHERE s.strategy = 'PROBABILITY_VALUE' AND s.state = 'ENTRY_TRIGGERED' AND a.status = 'ACTIONABLE'
        ORDER BY a.plan#>>'{listing,marketId}', a.plan#>>'{listing,outcomeId}'`,
    )
  ).rows;
  enterable = offers.filter((o) => o.permitted);
}, 90_000);
beforeEach(() => books.clear());
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

describe('plans', () => {
  it('the reported plan is no trade, and no stored plan has a raised or reached stop', async () => {
    const { rows } = await admin.query<{ status: string; plan: SignalVenueActionPlan }>(
      `SELECT a.status, a.plan FROM signal_venue_actions a
        WHERE a.plan#>>'{listing,marketId}' = 'u-mock-u0486-qx007-gte-3033p00-2027-09-30'
          AND a.plan#>>'{listing,outcomeId}' = 'yes' AND a.plan#>'{economics,pCentral}' IS NOT NULL`,
    );
    expect(rows).toHaveLength(1);
    const { plan, status } = rows[0]!;
    expect([plan.exit.bestBidAtGeneration, plan.entry.bestAskAtGeneration]).toEqual([
      '0.01',
      '0.05',
    ]);
    expect([status, plan.stop.price, plan.reasonCodes]).toEqual([
      'NO_TRADE',
      null,
      ['NO_ROOM_FOR_STOP'],
    ]);
    expect(offers.length).toBeGreaterThan(90);
    for (const o of offers) {
      const loss = dec(o.plan.economics.expectedAveragePrice!).minus(stopOf(o));
      expect(loss.greaterThanOrEqualTo('0.10') && loss.lessThan('0.11'), o.action_id).toBe(true);
      expect(dec(bidOf(o)).minus(stopOf(o)).greaterThanOrEqualTo('0.01'), o.action_id).toBe(true);
    }
    expect(new Set(offers.map((o) => o.plan.listing.outcomeId))).toEqual(new Set(['yes', 'no']));
  });

  it('those with permitted sources can be opened, and the monitor sells none at the opening', async () => {
    expect(enterable.length).toBeGreaterThan(20);
    // Not over HTTP: the endpoint accepts 30 entries a minute.
    const service = new SignalPaperService({ db: t.db, trading, now });
    let userId = '';
    for (const [n, o] of enterable.entries()) {
      if (n % 10 === 0) ({ userId } = await registeredClient(t.app)); // stay inside one account's limits
      const body = { idempotencyKey: randomUUID() };
      const r = await service.enter(userId, o.signal_id, o.action_id, body, 'test');
      expect(r.reportStatus, o.action_id).toBe('OPEN');
    }
    const m = await monitor();
    expect(m.errors).toEqual([]);
    expect(m.checked).toBe(enterable.length);
    expect(m.exited).toEqual([]);
  }, 120_000);
});

describe('a repeated signal entry', () => {
  it('gets its first result after the signal is over; anything new is refused', async () => {
    const o = plain('yes');
    const { userId } = await registeredClient(t.app);
    const body = { idempotencyKey: randomUUID(), quantity: '5', note: 'once' };
    const enterAt = (at: () => Date, raw: object) =>
      new SignalPaperService({ db: t.db, trading, now: at }) // Not over HTTP, see above.
        .enter(userId, o.signal_id, o.action_id, raw, 'test');
    const afterwards = () => new Date(now().getTime() + 90 * 86_400_000);
    const first = await enterAt(now, body);
    expect([first.replayed, first.order.status]).toEqual([false, 'FILLED']);
    expect(first.forecastId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await enterAt(afterwards, body)).toEqual({ ...first, replayed: true });
    await expect(enterAt(afterwards, { ...body, quantity: '6' })).rejects.toThrow(
      /already used for a different request/,
    );
    await expect(
      enterAt(afterwards, { ...body, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ details: { reasonCodes: ['SIGNAL_WINDOW_ELAPSED'] } });
  });
});

describe('performance of signal trades', () => {
  it('has a row per version of the simulator, never one figure for both', async () => {
    const { client, userId } = await registeredClient(t.app);
    const service = new SignalPaperService({ db: t.db, trading, now }); // Not over HTTP, see above.
    const ids: string[] = [];
    for (const o of [plain('yes'), plain('no')]) {
      const body = { idempotencyKey: randomUUID(), quantity: '5' };
      ids.push((await service.enter(userId, o.signal_id, o.action_id, body, 'test')).reportId);
    }
    const rows = async () => {
      const p: Body = (await client.get('/performance')).json();
      const of = (xs: Body[], n: string) => xs.map((x) => [x.executionModel, x[n]]);
      return {
        models: p.executionModels,
        by: [of(p.paperExecution, 'reports'), of(p.paper, 'count')],
      };
    };
    const now3 = await rows();
    expect(now3.models.comparable).toBe(true);
    expect(now3.by).toEqual([[['paper-book-walk-v3', 2]], [['paper-book-walk-v3', 2]]]);
    // Fixture only: a fill keeps its version for good, so an old one needs the guards off.
    const c = await admin.connect();
    await c.query('SET session_replication_role = replica');
    await c.query(
      `UPDATE fills SET fill_model_version = 'paper-book-walk-v1' WHERE report_id = $1`,
      [ids[0]],
    );
    await c.query('RESET session_replication_role');
    c.release();
    const mixed = await rows();
    expect(mixed.models).toMatchObject({
      comparable: false,
      models: ['paper-book-walk-v1', 'paper-book-walk-v3'],
    });
    const apart = [
      ['paper-book-walk-v1', 1],
      ['paper-book-walk-v3', 1],
    ];
    expect(mixed.by.map((x) => x.sort())).toEqual([apart, apart]);
  });
});

describe.each(['yes', 'no'] as const)('entry on a book that has moved (%s)', (outcome) => {
  it('is refused with the reason, stored as a rejected decision, and orders nothing', async () => {
    const o = plain(outcome);
    const c = await trader();
    const orders = () => count(admin, 'SELECT count(*) AS n FROM orders');
    const before = await orders();
    const stop = stopOf(o);
    const refused = async (code: string) => {
      const r = await enter(c, o);
      expect(r.statusCode, r.body).toBe(422);
      const { decisionId, reasonCodes } = r.json().error.details;
      expect(reasonCodes).toContain(code);
      const { rows } = await admin.query(
        'SELECT decision, reason_codes FROM trade_decisions WHERE id = $1',
        [decisionId],
      );
      expect(rows[0]).toEqual({ decision: 'REJECT', reason_codes: reasonCodes });
    };
    setBook(o, [lv(stop)], add(stop, '0.02'));
    await refused('STOP_BELOW_BID');
    setBook(o, [lv(add(stop, '-0.01'))], add(stop, '0.02'));
    await refused('STOP_BELOW_BID');
    setBook(o, []);
    await refused('STOP_BELOW_BID');
    setBook(o, [lv(bidOf(o), '4'), lv(add(stop, '-0.01'))]);
    await refused('EXIT_DEPTH_SUFFICIENT');
    // One tick dearer: within the entry limit, but 0.11 down to the stop.
    setBook(o, [lv(bidOf(o))], add(askOf(o), '0.01'));
    await refused('STOP_LOSS_WITHIN_PLAN');
    expect(await orders()).toBe(before);
  });

  it('is accepted at the boundary with the plan’s own stop, which the report states', async () => {
    const o = plain(outcome);
    const c = await trader();
    const bid = add(stopOf(o), '0.01');
    setBook(o, [lv(bid, '5')], add(bid, '0.04'));
    const id = await opened(c, o);
    expect(await exitOf(id)).toBeUndefined();
    const r = await report(c, id);
    expect(r.preTrade.signal.plan.stop.price).toBe(stopOf(o));
    const check = r.preTrade.risk.checks.find((x: Body) => x.code === 'STOP_BELOW_BID');
    expect(check.detail).toBe(`bid=${bid}; stop=${stopOf(o)}; minDistance=0.01`);
    const listed = r.preTrade.noTrade.thresholds.map((x: Body) => x.code);
    expect(listed).toEqual(
      expect.arrayContaining(['STOP_BELOW_BID', 'EXIT_DEPTH_SUFFICIENT', 'STOP_LOSS_WITHIN_PLAN']),
    );
    expect(r.integrity.status).toBe('VERIFIED');
  });

  it('then waits through a wide spread, a dip and a missing bid, and sells at the stop or after a gap', async () => {
    const o = plain(outcome);
    for (const last of ['0', '-0.04']) {
      const c = await trader();
      setBook(o, [lv(bidOf(o))]);
      const id = await opened(c, o);
      for (const [bids, ask] of [
        [[lv(bidOf(o))], '0.99'],
        [[lv(add(stopOf(o), '0.01'))], '0.99'],
        [[], '0.99'],
      ] as const) {
        setBook(o, [...bids], ask);
        expect(await exitOf(id)).toBeUndefined();
      }
      const bid = add(stopOf(o), last);
      setBook(o, [lv(bid)], '0.99');
      expect(await exitOf(id)).toMatchObject({ reason: 'STOP_LOSS', status: 'CLOSED' });
      const { rows } = await admin.query<{ price: string }>(
        `SELECT price FROM fills WHERE report_id = $1 AND side = 'SELL'`,
        [id],
      );
      expect(rows.map((x) => dec(x.price).toFixed())).toEqual([bid]);
    }
  });
});

describe('what is not a plan of this version', () => {
  it('a plan made by v1 is refused until the next pass replaces it', async () => {
    const o = enterable.find((x) => x !== plain('yes') && x !== plain('no'))!;
    const c = await trader();
    const { rows } = await admin.query<{ version: number; content: Body; content_hash: string }>(
      `SELECT v.version, v.content, v.content_hash FROM signal_versions v JOIN signals s
           ON s.signal_id = v.signal_id AND s.current_version = v.version WHERE v.signal_id = $1`,
      [o.signal_id],
    );
    const was = rows[0]!;
    const store = async (content: Body, hash: string) => {
      const db = await admin.connect();
      try {
        // Fixture only: versions are append-only for the application and its owner alike.
        await db.query('SET session_replication_role = replica');
        await db.query(
          'UPDATE signal_versions SET content = $1, content_hash = $2 WHERE signal_id = $3 AND version = $4',
          [JSON.stringify(content), hash, o.signal_id, was.version],
        );
      } finally {
        await db.query('RESET session_replication_role');
        db.release();
      }
    };
    const v1 = { ...was.content, strategyVersion: 'probability-value-v1' };
    await store(v1, signalVersionHash(v1));
    const r = await enter(c, o);
    expect([r.statusCode, r.json().error.details.reasonCodes]).toEqual([
      409,
      ['SUPERSEDED_STRATEGY'],
    ]);
    await store(was.content, was.content_hash);
    await opened(c, o);
  });

  it('a manual probability trade has no stop price, so nothing is claimed about one', async () => {
    const c = await trader();
    const r = await report(c, await buy(c, plain('yes').plan.listing.marketId));
    const codes = r.preTrade.risk.checks.map((x: Body) => x.code);
    expect(codes).toContain('EXIT_PLAN_DEFINED');
    for (const code of ['STOP_BELOW_BID', 'EXIT_DEPTH_SUFFICIENT', 'STOP_LOSS_WITHIN_PLAN'])
      expect(codes).not.toContain(code);
  });
});

describe('buyers shared with other positions', () => {
  it('count what the portfolio already holds in the outcome, and nobody else’s', async () => {
    const o = plain('yes');
    const mine = await trader();
    setBook(o, [lv(bidOf(o), '8')]);
    await buy(mine, o.plan.listing.marketId); // 10 held; 8 buyers for 20
    const r = await enter(mine, o);
    expect([r.statusCode, r.json().error.details.reasonCodes]).toEqual([
      422,
      ['EXIT_DEPTH_SUFFICIENT'],
    ]);
    await opened(await trader(), o); // 8 buyers for 10
  });

  it.each([
    // The first entry took some of the offers, so the second is evaluated again in full.
    ['one order book', 'EXIT_DEPTH_SUFFICIENT'],
    ['two order books', 'EXIT_DEPTH_AFTER_RESERVATIONS'],
  ])('are counted again under the lock when two entries arrive together (%s)', async (on, code) => {
    const o = plain('yes');
    const { client, userId } = await registeredClient(t.app);
    setBook(o, [lv(bidOf(o), '8')]);
    const lock = await admin.connect();
    const waiting = async (n: number) => {
      for (let i = 0; i < 200; i += 1) {
        const w = await count(
          admin,
          `SELECT count(*) AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (w === n) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('the entries did not reach the lock');
    };
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM portfolios WHERE user_id = $1 FOR UPDATE', [userId]);
      const first = buy(client, o.plan.listing.marketId);
      await waiting(1);
      if (on === 'two order books') setBook(o, [lv(bidOf(o), '8'), lv('0.01')]);
      const second = enter(client, o); // evaluated while nothing is held yet
      await waiting(2);
      await lock.query('COMMIT');
      await first;
      const r = await second;
      expect([r.statusCode, r.json().error.details.reasonCodes]).toEqual([422, [code]]);
    } finally {
      await lock.query('ROLLBACK').catch(() => undefined);
      lock.release();
    }
    expect(
      await count(admin, 'SELECT count(*) AS n FROM orders WHERE user_id = $1', [userId]),
    ).toBe(1);
  });
});

describe.each(['yes', 'no'] as const)('sellers shared with other users (%s)', (outcome) => {
  let api: TestContext; // of its own: the signal route allows 30 requests a minute per address
  beforeAll(async () => {
    const env = { DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, DB), INTEL_UNIVERSE: 'medium' };
    api = await makeApp({ now, provider, universe, env });
  });
  afterAll(() => api.close());

  it('one signal, four users: its offers are bought once, and the loss limit counts the real price', async () => {
    const o = plain(outcome);
    const users = await Promise.all(
      [1, 2, 3, 4].map(async () => (await registeredClient(api.app)).client),
    );
    // The plan is for 10. The next price is one tick higher: within the entry limit.
    const next = add(askOf(o), '0.01');
    setBook(o, [lv(bidOf(o))], [lv(askOf(o), '27'), lv(next, '1000')]);
    const answers = await Promise.all(users.map((c) => enter(c, o)));
    const opened = answers.filter((r) => r.statusCode === 201).map((r) => r.json());
    const { rows } = await admin.query<{ price: string; quantity: string }>(
      `SELECT price, SUM(quantity) AS quantity FROM fills
        WHERE side = 'BUY' AND report_id = ANY ($1) GROUP BY 1 ORDER BY 1`,
      [opened.map((x) => x.reportId)],
    );
    // The third gets 7 and 3, on average 0.003 dearer. The fourth would pay the next price for all
    // 10, which would be 0.11 per contract above the stop: the plan allows less than 0.10 plus one tick.
    const aboveStop = (price: string) => dec(price).minus(stopOf(o)).toFixed();
    expect([aboveStop(add(askOf(o), '0.003')), aboveStop(next)]).toEqual(['0.103', '0.11']);
    expect(rows.map((x) => [dec(x.price).toFixed(), dec(x.quantity).toFixed()])).toEqual([
      [askOf(o), '27'],
      [next, '3'],
    ]);
    const refused = answers.filter((r) => r.statusCode !== 201).map((r) => r.json());
    expect(refused.map((x) => x.error.details.reasonCodes)).toEqual([['STOP_LOSS_WITHIN_PLAN']]);
    // The same user cannot take a second share for the same signal action.
    const first = users[answers.findIndex((r) => r.statusCode === 201)]!;
    expect((await enter(first, o)).statusCode).toBe(409);
  });
});

describe.each(['yes', 'no'] as const)('several stops reached on the same bids (%s)', (outcome) => {
  it('sells to each buyer once, first opened first, next to a manual exit, and goes on later', async () => {
    const o = plain(outcome);
    const stop = stopOf(o);
    // Positions that earlier tests left in this outcome are sold first.
    setBook(o, [lv(stop, '100000')], '0.99');
    await monitor();
    setBook(o, [lv(bidOf(o))]);
    const [a, b, c] = [await trader(), await trader(), await trader()];
    const ids = [await opened(a, o), await opened(b, o), await opened(c, o)];
    const soldOf = async (id: string) => {
      const { rows } = await admin.query<{ quantity: string; price: string }>(
        `SELECT price, quantity FROM fills WHERE report_id = $1 AND side = 'SELL' ORDER BY occurred_at, sequence`,
        [id],
      );
      return rows.map((f) => [dec(f.price).toFixed(), dec(f.quantity).toFixed()]);
    };
    const orders = () =>
      count(
        admin,
        `SELECT count(*) AS n FROM orders WHERE side = 'SELL' AND report_id = ANY ($1)`,
        [ids],
      );

    setBook(o, [lv(stop, '15'), lv(add(stop, '-0.01'), '500')], '0.99');
    const manual = await b.post(`/paper/reports/${ids[1]}/exit`, {
      reason: 'USER_ACTION',
      quantity: null,
      limitPrice: stop,
      timeInForce: 'IOC',
      idempotencyKey: randomUUID(),
      note: 'by hand, before the monitor runs',
    });
    expect(manual.json().order).toMatchObject({ status: 'FILLED', filledQuantity: '10' });
    // The monitor sells at the best bid, not below it: 5 are left there, for the position opened first.
    const first = await monitor();
    expect(first.errors).toEqual([]);
    expect(first.exited.filter((x) => ids.includes(x.reportId))).toEqual([
      { reportId: ids[0], reason: 'STOP_LOSS', status: 'OPEN' },
      { reportId: ids[2], reason: 'STOP_LOSS', status: 'OPEN' },
    ]);
    expect(await Promise.all(ids.map(soldOf))).toEqual([[[stop, '5']], [[stop, '10']], []]);
    // A second pass in the same minute repeats the same requests: no new orders, nothing more is sold.
    await monitor();
    expect(await orders()).toBe(3);
    expect(await Promise.all(ids.map(soldOf))).toEqual([[[stop, '5']], [[stop, '10']], []]);
    const r = await report(c, ids[2]!);
    expect(r.execution.orders.at(-1)).toMatchObject({
      status: 'CANCELLED',
      cancel_reason: 'BIDS_TAKEN_BY_OTHER_EXITS',
    });
    expect(r.postTrade.realizedPnl).toBe('0');
    expect((await report(a, ids[0]!)).execution.exit.quantity).toBe('5');

    // The next book: the stop is still reached, so what is left goes to its buyers.
    const next = add(stop, '-0.01');
    setBook(o, [lv(next, '100')], '0.99');
    const later = await monitor();
    expect(later.exited.map((x) => [x.reportId, x.status])).toEqual(
      expect.arrayContaining([
        [ids[0], 'CLOSED'],
        [ids[2], 'CLOSED'],
      ]),
    );
    expect(await soldOf(ids[0]!)).toEqual([
      [stop, '5'],
      [next, '5'],
    ]);
    expect(await soldOf(ids[2]!)).toEqual([[next, '10']]);
    for (const [who, id] of [
      [a, ids[0]],
      [b, ids[1]],
      [c, ids[2]],
    ] as const)
      expect((await report(who, id!)).integrity.status).toBe('VERIFIED');
  });
});
