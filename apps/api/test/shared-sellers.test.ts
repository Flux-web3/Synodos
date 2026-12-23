import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  allocateLevels,
  dec,
  type BookLevel,
  type OrderBookSnapshot,
  type SimulationResult,
} from '@synodos/domain';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import { claimJobs, runClaimedJob, runWorkerOnce, type JobContext } from '../src/intel/jobs';
import { PaperExecutionEngine, type ExecutionPort } from '../src/trading/execution';
import { reconcileStaleOrders } from '../src/trading/reconciler';
import { insertAllocation, lockRemaining } from '../src/trading/sharedBook';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  Client,
  count,
  exitRequest,
  FIXED_NOW,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';
import { nextMarket, now, setClock, universe } from './tradeKit';

/**
 * Entries that compete for the same sellers: the other side of shared-buyers.test.ts. An ask of one order
 * book is bought from once, whoever buys, in whatever order the entries are requested or executed, and
 * whatever fails on the way.
 */
type Body = any;
const DB = 'sellers' as const;
const DATABASE_URL = isolatedUrl(TEST_DATABASE_URL, DB);
const synthetic = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
const books = new Map<string, Partial<OrderBookSnapshot>>();
const provider = new Proxy(synthetic, {
  get(target, prop) {
    if (prop === 'getOrderBook')
      return async (m: string, o: string): Promise<OrderBookSnapshot> => ({
        ...(await target.getOrderBook(m, o)),
        ...books.get(`${m}:${o}`),
      });
    const v = Reflect.get(target, prop, target) as unknown;
    return typeof v === 'function' ? v.bind(target) : v;
  },
}) as MarketDataProvider;

/** `t` executes at once in the API process; `w` only queues, as with a separate worker. Same database. */
let t: TestContext;
let w: TestContext;
let admin: Db;
/** Called between the simulation and the recording of every order that `w` executes. */
let beforeRecording: (sim: SimulationResult) => Promise<SimulationResult>;
const hooked: ExecutionPort = {
  mode: 'PAPER',
  execute: async (args) => beforeRecording(await new PaperExecutionEngine().execute(args)),
};
beforeAll(async () => {
  t = await makeApp({ now, provider, env: { DATABASE_URL } });
  w = await makeApp({
    now,
    provider,
    execution: hooked,
    env: { DATABASE_URL, INTEL_PIPELINE_MODE: 'worker' },
  });
  admin = createPool(testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, DB) }));
}, 60_000);
beforeEach(() => {
  books.clear();
  beforeRecording = async (sim) => sim;
  setClock(FIXED_NOW);
});
afterAll(async () => {
  await t?.close();
  await w?.close();
  await admin?.end();
});

const lv = (price: string, quantity: string) => ({ price, quantity });
const setAsks = (
  marketId: string,
  asks: BookLevel[],
  outcomeId = 'yes',
  snapshotId = `test:${randomUUID()}`,
) => {
  const bid = dec(asks[0]!.price).minus('0.01').toFixed();
  books.set(`${marketId}:${outcomeId}`, { asks, bids: [lv(bid, '1000')], snapshotId });
  return snapshotId;
};
interface Trader {
  c: Client;
  /** The same user, talking to the API that only queues. */
  queued: Client;
  userId: string;
}
const everyone: Trader[] = [];
/** By default any part of an order is worth having: these tests are about who gets what. */
const trader = async (minFillRatio = '0.01'): Promise<Trader> => {
  const { client: c, userId } = await registeredClient(t.app);
  const { policyId: _p, version: _v, ...policy } = (await c.get('/settings')).json().riskPolicy;
  const r = await c.put('/settings/risk-policy', { ...policy, minFillRatio });
  expect(r.statusCode, r.body).toBe(200);
  const queued = new Client(w.app);
  queued.cookie = c.cookie;
  const x = { c, queued, userId };
  everyone.push(x);
  return x;
};
const SURE = {
  value: '0.98',
  source: 'USER_ESTIMATE',
  uncertaintyLow: '0.97',
  uncertaintyHigh: '0.99',
};
const entry = (marketId: string, quantity = '10', extra: Record<string, unknown> = {}) =>
  probabilityEntry({ marketId, quantity, limitPrice: '0.95', probability: SURE, ...extra });
const buy = async (
  c: Client,
  marketId: string,
  quantity = '10',
  extra: Record<string, unknown> = {},
): Promise<Body> => {
  const r = await c.post('/paper/entries', entry(marketId, quantity, extra));
  expect([200, 201, 202, 422], r.body).toContain(r.statusCode);
  return r.json();
};
const outcomeOf = (x: Body) =>
  x.error
    ? x.error.details.reasonCodes
    : [x.order.status, x.order.filledQuantity, x.order.cancelReason, x.reportStatus];
const SOLD_OUT = expect.arrayContaining(['DEPTH_SUFFICIENT']);
const FILLED = ['FILLED', '10', null, 'OPEN'];
/** What was bought on one snapshot, by price. */
const bought = async (snapshotId: string) => {
  const { rows } = await admin.query<{ price: string; quantity: string }>(
    `SELECT price, SUM(quantity) AS quantity FROM fills
      WHERE side = 'BUY' AND book_snapshot_id = $1 GROUP BY price ORDER BY price`,
    [snapshotId],
  );
  return rows.map((r) => [dec(r.price).toFixed(), dec(r.quantity).toFixed()]);
};
const taken = async (snapshotId: string) => {
  const { rows } = await admin.query<{ quantity: string }>(
    'SELECT COALESCE(SUM(quantity), 0) AS quantity FROM taken_asks WHERE snapshot_id = $1',
    [snapshotId],
  );
  return dec(rows[0]!.quantity).toFixed();
};
const fillsOf = async (orderId: string) => {
  const { rows } = await admin.query<{ price: string; quantity: string }>(
    'SELECT price, quantity FROM fills WHERE order_id = $1 ORDER BY sequence',
    [orderId],
  );
  return rows.map((f) => `${dec(f.price).toFixed()}x${dec(f.quantity).toFixed()}`);
};
const orderOf = async (orderId: string) => {
  const { rows } = await admin.query<Record<'status' | 'filled' | 'reserved', string> & Body>(
    `SELECT o.status, o.filled_quantity AS filled, o.cancel_reason AS reason, o.reserved_amount AS reserved,
            r.status AS report
       FROM orders o JOIN trade_reports r ON r.id = o.report_id WHERE o.id = $1`,
    [orderId],
  );
  const o = rows[0]!;
  return [o.status, dec(o.filled).toFixed(), o.reason, o.report, dec(o.reserved).toFixed()];
};
const held = async (userId: string) => {
  const { rows } = await admin.query<{ quantity: string }>(
    'SELECT COALESCE(SUM(quantity), 0) AS quantity FROM positions WHERE user_id = $1',
    [userId],
  );
  return dec(rows[0]!.quantity).toFixed();
};
const cashOf = async (x: Trader) => (await x.c.get('/portfolio')).json().cash as string;
const KINDS = ['EXECUTE_PAPER_ORDER' as const];
const work = async () => {
  for (let i = 0; i < 50; i += 1) {
    const r = await runWorkerOnce(w.db, w.app.intel.handlers, now(), {
      limit: 50,
      concurrency: 4,
      kinds: KINDS,
      clock: now,
    });
    if (r.claimed === 0) return;
  }
};
const jobOf = async (orderId: string) => {
  const { rows } = await admin.query<{ id: string; status: string; attempts: number }>(
    'SELECT id::text, status, attempts FROM jobs WHERE dedupe_key = $1',
    [`paper-exec:${orderId}`],
  );
  return rows[0]!;
};
const claim = async (orderId: string, leaseMs = 5_000) => {
  const ids = [(await jobOf(orderId)).id];
  const [job] = await claimJobs(w.db, 'a-worker', 1, now(), { ids, leaseMs });
  return job!;
};
const runOne = async (orderId: string) =>
  runClaimedJob(w.db, w.app.intel.handlers, await claim(orderId), 'a-worker', now, 5_000, 1_000);
const wait = (ms: number) => setClock(new Date(now().getTime() + ms));
/** Until at least n backends of this database wait for a lock. */
const waitingForLocks = async (n: number) => {
  for (let i = 0; i < 400; i += 1) {
    const waiting = await count(
      admin,
      `SELECT count(DISTINCT l.pid) AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid)
        WHERE NOT l.granted AND a.datname = current_database()`,
    );
    if (waiting >= n) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`fewer than ${n} backends came to wait for a lock`);
};
/** Runs `body` while this statement's lock is held; committed before `after` is awaited. */
const holding = async <T>(sql: string, params: unknown[], body: () => Promise<T>): Promise<T> => {
  const gate = await admin.connect();
  try {
    await gate.query('BEGIN');
    await gate.query(sql, params);
    return await body();
  } finally {
    await gate.query('COMMIT');
    gate.release();
  }
};

describe('the reported defect: offers for 10, two entries of 10', () => {
  it.each(['one portfolio', 'two portfolios'])('%s: 10 are bought, not 20', async (who) => {
    const m = nextMarket();
    const a = await trader();
    const b = who === 'one portfolio' ? a : await trader();
    const snapshot = setAsks(m, [lv('0.40', '10')]);
    expect(outcomeOf(await buy(a.c, m))).toEqual(FILLED);
    const cash = await cashOf(b);
    const orders = 'SELECT count(*) AS n FROM orders WHERE user_id = $1';
    const before = await count(admin, orders, [b.userId]);
    const y = await buy(b.c, m);
    expect(outcomeOf(y)).toEqual(SOLD_OUT);
    expect(await bought(snapshot)).toEqual([['0.4', '10']]);

    // Nothing was ordered or paid, and the recorded decision says what was left.
    expect(await count(admin, orders, [b.userId])).toBe(before);
    expect(await cashOf(b)).toBe(cash);
    const { decision, evaluation } = (
      await b.c.get(`/decisions/${y.error.details.decisionId}`)
    ).json();
    expect(decision).toBe('REJECT');
    expect(evaluation.probability.expectedFillQuantity).toBe('0');
    expect([evaluation.book.asks, evaluation.book.takenAsks]).toEqual([
      [lv('0.40', '10')],
      [lv('0.4', '10')],
    ]);

    // The next order book has sellers of its own.
    const later = setAsks(m, [lv('0.41', '10')]);
    expect(outcomeOf(await buy(b.c, m))).toEqual(FILLED);
    expect(await bought(later)).toEqual([['0.41', '10']]);
  });
});

describe('several levels, partial fills and the order of requests', () => {
  const ASKS = [lv('0.40', '5'), lv('0.42', '6'), lv('0.60', '3')];
  /** Who buys what, worked out by hand: requests of 4, 7 and 9 for 14 contracts. */
  const EXPECTED: [number[], string[][]][] = [
    [
      [0, 1, 2],
      [['0.4x4'], ['0.4x1', '0.42x6'], ['0.6x3']],
    ],
    [
      [0, 2, 1],
      [['0.4x4'], ['0.4x1', '0.42x6', '0.6x2'], ['0.6x1']],
    ],
    [
      [1, 0, 2],
      [['0.4x5', '0.42x2'], ['0.42x4'], ['0.6x3']],
    ],
    [
      [1, 2, 0],
      [['0.4x5', '0.42x2'], ['0.42x4', '0.6x3'], []],
    ],
    [
      [2, 0, 1],
      [['0.4x5', '0.42x4'], ['0.42x2', '0.6x2'], ['0.6x1']],
    ],
    [
      [2, 1, 0],
      [['0.4x5', '0.42x4'], ['0.42x2', '0.6x3'], []],
    ],
  ];
  it.each(EXPECTED)('requested in the order %j', async (order, expected) => {
    const m = nextMarket();
    const owner = await trader();
    const who = [owner, await trader(), owner];
    const snapshot = setAsks(m, ASKS);
    const results: string[][] = [];
    for (const k of order) {
      const wanted = [4, 7, 9][k]!;
      const x = await buy(who[k]!.c, m, String(wanted));
      const fills = x.error ? [] : await fillsOf(x.orderId);
      results.push(fills);
      const filled = fills.reduce((a, f) => a + Number(f.split('x')[1]), 0);
      if (x.error) expect([outcomeOf(x), filled]).toEqual([SOLD_OUT, 0]);
      else
        expect(outcomeOf(x)).toEqual([
          filled === wanted ? 'FILLED' : 'CANCELLED',
          String(filled),
          filled === wanted ? null : 'IOC_REMAINDER_CANCELLED',
          'OPEN',
        ]);
    }
    expect(results).toEqual(expected);
    expect(await bought(snapshot)).toEqual([
      ['0.4', '5'],
      ['0.42', '6'],
      ['0.6', '3'],
    ]);
  });

  it('a limit and all-or-nothing keep their meaning on what is left', async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    const snapshot = setAsks(m, ASKS);
    await buy(a.c, m, '4');
    // 7 left at 0.50 or less, 11 on the book.
    const full = await buy(b.c, m, '8', { limitPrice: '0.50', timeInForce: 'FOK' });
    expect(outcomeOf(full)).toEqual(['CANCELLED', '0', 'ASKS_TAKEN_BY_OTHER_ENTRIES', 'UNFILLED']);
    const never = await buy(b.c, m, '15', { timeInForce: 'FOK' });
    expect(outcomeOf(never)).toEqual(['CANCELLED', '0', 'FOK_NOT_FULLY_FILLABLE', 'UNFILLED']);
    expect([await held(b.userId), await cashOf(b), await taken(snapshot)]).toEqual([
      '0',
      '10000',
      '4',
    ]);
    const report = (await b.c.get(`/reports/${full.reportId}`)).json();
    expect(report.postTrade.position).toBeNull();
    expect(report.preTrade.liquidity.sharedAsks).toEqual({
      displayedQuantity: '8',
      allocatedQuantity: '0',
      taken: [lv('0.4', '4')],
    });
    const seven = await buy(b.c, m, '7', { limitPrice: '0.50', timeInForce: 'FOK' });
    expect(outcomeOf(seven)).toEqual(['FILLED', '7', null, 'OPEN']);
    expect(outcomeOf(await buy(b.c, m, '1', { limitPrice: '0.59' }))).toEqual(SOLD_OUT);
    const rest = await buy(b.c, m, '10');
    expect(outcomeOf(rest)).toEqual(['CANCELLED', '3', 'IOC_REMAINDER_CANCELLED', 'OPEN']);
  });

  it('the minimum fill ratio of a portfolio applies to what is left', async () => {
    const m = nextMarket();
    const [a, strict] = [await trader(), await trader('0.5')];
    setAsks(m, [lv('0.40', '10')]);
    await buy(a.c, m, '6');
    expect(outcomeOf(await buy(strict.c, m, '9'))).toEqual(['DEPTH_SUFFICIENT']);
    expect(outcomeOf(await buy(strict.c, m, '8'))).toEqual([
      'CANCELLED',
      '4',
      'IOC_REMAINDER_CANCELLED',
      'OPEN',
    ]);
  });

  it('YES and NO, and different markets, each have their own sellers', async () => {
    const [m, other] = [nextMarket(), nextMarket()];
    const a = await trader();
    const s = [
      setAsks(m, [lv('0.40', '10')]),
      setAsks(m, [lv('0.40', '10')], 'no'),
      setAsks(other, [lv('0.40', '10')]),
    ];
    for (const [market, outcomeId] of [
      [m, 'yes'],
      [m, 'no'],
      [other, 'yes'],
    ] as const)
      expect(outcomeOf(await buy(a.c, market, '10', { outcomeId }))).toEqual(FILLED);
    const b = await trader();
    expect(outcomeOf(await buy(b.c, m, '10', { outcomeId: 'no' }))).toEqual(SOLD_OUT);
    for (const id of s) expect(await bought(id)).toEqual([['0.4', '10']]);
  });

  it('buying takes nothing from the buyers of the same book, and selling nothing from its sellers', async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    setAsks(m, [lv('0.40', '20')]);
    const x = await buy(a.c, m);
    const r = await a.c.post(`/paper/reports/${x.reportId}/exit`, exitRequest());
    expect(r.json().order.filledQuantity).toBe('10');
    expect(outcomeOf(await buy(b.c, m))).toEqual(FILLED);
    // Entries wait for entries only: an exit being authorized on the same book does not hold them up.
    const bids = `SELECT pg_advisory_xact_lock(hashtextextended('bids:' || $1, 0))`;
    const on = setAsks(m, [lv('0.40', '10')]);
    expect(outcomeOf(await holding(bids, [on], () => buy(b.c, m)))).toEqual(FILLED);
  });
});

describe('an entry is decided on the offers it can really get', () => {
  it('price, cost, EV, fees and the shown alternative come from what is left', async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    setAsks(m, [lv('0.40', '6'), lv('0.50', '10')]);
    setAsks(m, [lv('0.55', '10'), lv('0.58', '10')], 'no');
    await buy(a.c, m, '6');
    await buy(a.c, m, '10', { outcomeId: 'no' });
    const preview = (
      await b.c.post('/paper/preview', {
        ...entry(m, '8'),
        exitConditions: 'x',
      })
    ).json();
    expect(preview.probability.expectedAveragePrice).toBe('0.5');
    expect(preview.book.takenAsks).toEqual([lv('0.4', '6')]);
    const x = await buy(b.c, m, '8');
    const { preTrade, execution, integrity } = (await b.c.get(`/reports/${x.reportId}`)).json();
    expect(integrity.status).toBe('VERIFIED');
    expect(preTrade.order.expectedAveragePrice).toBe('0.5');
    expect(preTrade.expectedValue.netEv).toBe(preview.probability.netEv);
    expect(preTrade.costs.expectedNotional).toBe('4');
    // Measured from the best offer the venue displayed, as before and as in the execution.
    expect(preTrade.liquidity.bestAsk).toBe('0.4');
    expect(preTrade.liquidity.expectedImpactPerUnit).toBe('0.1');
    expect(dec(execution.entry.averagePrice).toFixed()).toBe('0.5');
    expect(preTrade.liquidity.sharedAsks).toEqual({
      displayedQuantity: '8',
      allocatedQuantity: '8',
      taken: [lv('0.4', '6')],
    });
    expect(preTrade.rationale.systemAssumptions.join()).toContain(
      'Earlier paper entries already had 6 contracts',
    );
    expect(preTrade.alternativeSide).toMatchObject({
      bestAsk: '0.55',
      executableAveragePrice: '0.58',
    });
    const { rows } = await admin.query<{ paid: string }>(
      'SELECT -SUM(amount) AS paid FROM ledger_entries WHERE order_id = $1',
      [x.orderId],
    );
    expect(dec(rows[0]!.paid).toFixed()).toBe(preTrade.costs.expectedTotalCost);
  });

  it('an entry whose edge was only in the offers others took is refused', async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    const probability = { ...SURE, value: '0.55', uncertaintyLow: '0.5', uncertaintyHigh: '0.6' };
    const snapshot = setAsks(m, [lv('0.40', '10'), lv('0.60', '10')]);
    await buy(a.c, m, '10', { probability });
    expect(outcomeOf(await buy(b.c, m, '10', { probability }))).toEqual(['NET_EDGE_ABOVE_FLOOR']);
    expect(await bought(snapshot)).toEqual([['0.4', '10']]);
  });

  /** b is evaluated on the whole book and then waits; a buys; b goes on. */
  const overtaken = async (asks: BookLevel[], probability = SURE) => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    const snapshot = setAsks(m, asks);
    const lock = 'SELECT id FROM portfolios WHERE user_id = $1 FOR UPDATE';
    const { x } = await holding(lock, [b.userId], async () => {
      const x = b.queued.post('/paper/entries', entry(m, '10', { probability }));
      await waitingForLocks(1);
      expect(outcomeOf(await buy(a.c, m, '10', { probability }))).toEqual(FILLED);
      return { x }; // not awaited here: it needs the lock
    });
    return { b, snapshot, r: await x };
  };

  it('overtaken between evaluation and authorization: evaluated again, and reserves the real cost', async () => {
    const { b, snapshot, r } = await overtaken([lv('0.40', '10'), lv('0.50', '20')]);
    expect(r.statusCode, r.body).toBe(202);
    const { reportId, orderId } = r.json();
    const { preTrade, integrity } = (await b.c.get(`/reports/${reportId}`)).json();
    expect(integrity.status).toBe('VERIFIED');
    expect([preTrade.order.expectedAveragePrice, preTrade.costs.expectedNotional]).toEqual([
      '0.5',
      '5',
    ]);
    const [, , , , reserved] = await orderOf(orderId);
    expect(reserved).toBe(preTrade.costs.expectedTotalCost);
    await work();
    expect(await fillsOf(orderId)).toEqual(['0.5x10']);
    expect(
      dec(await cashOf(b))
        .plus(reserved!)
        .toFixed(),
    ).toBe('10000');
    expect(await bought(snapshot)).toEqual([
      ['0.4', '10'],
      ['0.5', '10'],
    ]);
  });

  it.each([
    ['all of them', [lv('0.40', '10')], SURE, 'DEPTH_SUFFICIENT'],
    [
      'the good ones',
      [lv('0.40', '10'), lv('0.60', '10')],
      { ...SURE, value: '0.55', uncertaintyLow: '0.5', uncertaintyHigh: '0.6' },
      'NET_EDGE_ABOVE_FLOOR',
    ],
  ] as const)(
    'overtaken and %s are gone: refused, recorded, and nothing remains',
    async (_n, asks, p, code) => {
      const { b, snapshot, r } = await overtaken([...asks], p);
      expect(r.statusCode, r.body).toBe(422);
      const { decisionId, reasonCodes } = r.json().error.details;
      expect(reasonCodes).toContain(code);
      const { rows } = await admin.query(
        `SELECT decision, reason_codes AS codes,
                (SELECT count(*)::int FROM orders WHERE user_id = d.user_id) AS orders,
                (SELECT count(*)::int FROM trade_reports WHERE user_id = d.user_id) AS reports,
                (SELECT count(*)::int FROM user_forecasts WHERE user_id = d.user_id) AS forecasts
           FROM trade_decisions d WHERE id = $1 AND user_id = $2`,
        [decisionId, b.userId],
      );
      expect(rows).toEqual([
        { decision: 'REJECT', codes: reasonCodes, orders: 0, reports: 0, forecasts: 0 },
      ]);
      expect(await taken(snapshot)).toBe('10');
    },
  );

  it('one id for two different books: what was stored first counts', async () => {
    const m = nextMarket();
    const [a, b, c] = [await trader(), await trader(), await trader()];
    const snapshot = setAsks(m, [lv('0.40', '10')]);
    await buy(a.c, m, '4');
    setAsks(m, [lv('0.30', '50'), lv('0.40', '500')], 'yes', snapshot);
    expect(outcomeOf(await buy(b.c, m, '9'))).toEqual([
      'CANCELLED',
      '6',
      'IOC_REMAINDER_CANCELLED',
      'OPEN',
    ]);
    expect(outcomeOf(await buy(c.c, m))).toEqual(SOLD_OUT);
    expect(await bought(snapshot)).toEqual([['0.4', '10']]);
    // The id of another market's book is not accepted at all.
    const other = nextMarket();
    setAsks(other, [lv('0.41', '10')], 'yes', snapshot);
    const r = await c.c.post('/paper/entries', entry(other));
    expect([r.statusCode, r.json().error.code]).toEqual([503, 'REPORT_PERSISTENCE_FAILED']);
    expect(
      await count(admin, 'SELECT count(*) AS n FROM orders WHERE market_id = $1', [other]),
    ).toBe(0);
  });

  it('a new book between authorization and execution changes nothing', async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    const first = setAsks(m, [lv('0.40', '10')]);
    const x = await buy(a.queued, m);
    const second = setAsks(m, [lv('0.30', '10')]);
    const y = await buy(b.queued, m);
    await work();
    expect([await fillsOf(x.orderId), await fillsOf(y.orderId)]).toEqual([['0.4x10'], ['0.3x10']]);
    expect([await bought(first), await bought(second)]).toEqual([[['0.4', '10']], [['0.3', '10']]]);
  });
});

describe('entries at the same time', () => {
  it.each(['executed at once', 'executed by racing workers'])(
    '12 entries of 6 users for 120 contracts, offers for 55 (%s)',
    async (how) => {
      const m = nextMarket();
      const users = await Promise.all(Array.from({ length: 6 }, () => trader()));
      const snapshot = setAsks(m, [lv('0.40', '25'), lv('0.42', '30')]);
      const queued = how !== 'executed at once';
      // All of them are evaluated on the whole book, and stand in their authorization, before one may go on.
      const { entries } = await holding(
        `SELECT pg_advisory_xact_lock(hashtextextended('asks:' || $1, 0))`,
        [snapshot],
        async () => {
          const entries = [...users, ...users].map((u) => buy(queued ? u.queued : u.c, m));
          await waitingForLocks(5);
          return { entries };
        },
      );
      const results = await Promise.all(entries);
      if (queued) {
        expect(await taken(snapshot)).toBe('55');
        await Promise.all(
          ['a', 'b', 'c', 'd'].map((id) =>
            runWorkerOnce(w.db, w.app.intel.handlers, now(), {
              workerId: `racer-${id}`,
              limit: 6,
              concurrency: 3,
              kinds: KINDS,
            }),
          ),
        );
      }
      await work();
      expect(await bought(snapshot)).toEqual([
        ['0.4', '25'],
        ['0.42', '30'],
      ]);
      // Six get something: five of them everything, one the last 5. The others are refused.
      const ordered = results.filter((x) => !x.error);
      const got = await Promise.all(
        ordered.map(async (x) => Number((await orderOf(x.orderId))[1])),
      );
      expect(got.sort((x, y) => x - y)).toEqual([5, 10, 10, 10, 10, 10]);
      for (const x of results.filter((x) => x.error)) expect(outcomeOf(x)).toEqual(SOLD_OUT);
      const all = await Promise.all(users.map(async (u) => Number(await held(u.userId))));
      expect(all.reduce((x, y) => x + y, 0)).toBe(55);
    },
    60_000,
  );

  it('one user buys, is refused and sells in one market at the same time: no deadlock', async () => {
    const m = nextMarket();
    const a = await trader();
    setAsks(m, [lv('0.40', '60')]);
    const owned: Body[] = [];
    for (let k = 0; k < 6; k += 1) owned.push(await buy(a.c, m));
    const snapshot = setAsks(m, [lv('0.40', '30')]);
    const [sales, entries] = await Promise.all([
      Promise.all(owned.map((x) => a.c.post(`/paper/reports/${x.reportId}/exit`, exitRequest()))),
      Promise.all(owned.map(() => buy(a.c, m))),
    ]);
    for (const r of sales) expect(r.json().order?.filledQuantity, r.body).toBe('10');
    expect(entries.filter((x) => x.error)).toHaveLength(3);
    expect(await bought(snapshot)).toEqual([['0.4', '30']]);
    expect(await held(a.userId)).toBe('30');
  });

  it('who comes first is decided when the entries are authorized, not when they are executed', async () => {
    for (const reversed of [false, true]) {
      const m = nextMarket();
      const [a, b] = [await trader(), await trader()];
      const snapshot = setAsks(m, [lv('0.40', '6'), lv('0.50', '7')]);
      const x = await buy(a.queued, m);
      const y = await buy(b.queued, m);
      expect(await taken(snapshot)).toBe('13');
      for (const o of reversed ? [y, x] : [x, y]) expect(await runOne(o.orderId)).toBe('SUCCEEDED');
      expect(await fillsOf(x.orderId)).toEqual(['0.4x6', '0.5x4']);
      expect(await fillsOf(y.orderId)).toEqual(['0.5x3']);
      expect(await orderOf(y.orderId)).toEqual([
        'CANCELLED',
        '3',
        'IOC_REMAINDER_CANCELLED',
        'OPEN',
        '0',
      ]);
    }
  });

  it('the same request three times at once is one entry, and does not compete with itself', async () => {
    const m = nextMarket();
    const a = await trader();
    const snapshot = setAsks(m, [lv('0.40', '10')]);
    const body = entry(m);
    const lock = 'SELECT id FROM portfolios WHERE user_id = $1 FOR UPDATE';
    const { requests } = await holding(lock, [a.userId], async () => {
      const requests = [1, 2, 3].map(() => a.queued.post('/paper/entries', body));
      await waitingForLocks(3);
      return { requests };
    });
    const answers = await Promise.all(requests);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 200, 202]);
    expect(new Set(answers.map((r) => r.json().orderId)).size).toBe(1);
    expect(await taken(snapshot)).toBe('10');
    await work();
    const again = (await a.queued.post('/paper/entries', body)).json();
    expect([again.replayed, again.order.status]).toEqual([true, 'FILLED']);
    expect((await a.queued.post('/paper/entries', { ...body, quantity: '1' })).statusCode).toBe(
      409,
    );
    expect(await bought(snapshot)).toEqual([['0.4', '10']]);
    const decisions = 'SELECT count(*) AS n FROM trade_decisions WHERE user_id = $1';
    expect(await count(admin, decisions, [a.userId])).toBe(1);
  });
});

describe('an entry that fails on the way', () => {
  /** a's entry holds all offers; b's request in between gets nothing. */
  const contested = async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    const snapshot = setAsks(m, [lv('0.40', '10')]);
    const { orderId, reportId } = await buy(a.queued, m);
    expect(await taken(snapshot)).toBe('10');
    return { m, a, b, snapshot, orderId, reportId };
  };
  const ONCE = [['0.4', '10']];

  it('worker dies before executing: the offers stay held, and the next worker buys them once', async () => {
    const { m, b, snapshot, orderId } = await contested();
    await claim(orderId); // and the worker is gone
    expect(outcomeOf(await buy(b.c, m))).toEqual(SOLD_OUT);
    wait(6_000);
    await work();
    expect([await orderOf(orderId), (await jobOf(orderId)).attempts]).toEqual([
      ['FILLED', '10', null, 'OPEN', '0'],
      2,
    ]);
    expect([await bought(snapshot), await taken(snapshot)]).toEqual([ONCE, '10']);
  });

  it('the connection is cut while the fills are being written: nothing of it remains, then once', async () => {
    const { m, a, b, snapshot, orderId } = await contested();
    const reserved = (await orderOf(orderId))[4]!;
    // The order is FILLED and its fill written in the open transaction when the ledger needs the portfolio.
    const lock = 'SELECT id FROM portfolios WHERE user_id = $1 FOR UPDATE';
    await holding(lock, [a.userId], async () => {
      const running = runOne(orderId);
      await waitingForLocks(1);
      expect(await taken(snapshot)).toBe('10');
      const { rowCount } = await t.db.query(
        `SELECT pg_terminate_backend(l.pid) FROM pg_locks l JOIN pg_stat_activity s USING (pid)
          WHERE NOT l.granted AND s.datname = current_database()`,
      );
      expect(rowCount).toBe(1);
      expect(await running).not.toBe('SUCCEEDED');
    });
    expect(await orderOf(orderId)).toEqual([
      'AUTHORIZED',
      '0',
      null,
      'PENDING_EXECUTION',
      reserved,
    ]);
    expect([await bought(snapshot), await taken(snapshot), await held(a.userId)]).toEqual([
      [],
      '10',
      '0',
    ]);
    expect(outcomeOf(await buy(b.c, m))).toEqual(SOLD_OUT);
    wait(6_000);
    await work();
    expect([await bought(snapshot), await taken(snapshot)]).toEqual([ONCE, '10']);
    expect(
      dec(await cashOf(a))
        .plus(reserved)
        .toFixed(),
    ).toBe('10000');
  });

  it('worker dies after the commit: the job is delivered again and buys nothing more', async () => {
    const { m, a, b, snapshot, orderId } = await contested();
    const job = await claim(orderId);
    const lost: JobContext = {
      job,
      workerId: 'a-worker',
      now,
      signal: new AbortController().signal,
      fence: async () => undefined,
      complete: async () => undefined,
    };
    await w.app.intel.handlers.EXECUTE_PAPER_ORDER!(job, lost);
    expect((await jobOf(orderId)).status).toBe('RUNNING');
    const cash = await cashOf(a);
    wait(6_000);
    await work();
    expect(await jobOf(orderId)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect([await bought(snapshot), await taken(snapshot)]).toEqual([ONCE, '10']);
    expect([await held(a.userId), await cashOf(a)]).toEqual(['10', cash]);
    expect(outcomeOf(await buy(b.c, m))).toEqual(SOLD_OUT);
  });

  it('never executed: offers and money are free again, once, and a late worker cannot use them', async () => {
    const { m, a, b, snapshot, orderId } = await contested();
    const stale = await claim(orderId);
    wait(61_000);
    await work(); // past the deadline: expired
    expect(await orderOf(orderId)).toEqual([
      'EXPIRED',
      '0',
      'EXECUTION_DEADLINE_PASSED',
      'CANCELLED',
      '0',
    ]);
    expect([await taken(snapshot), await cashOf(a)]).toEqual(['0', '10000']);
    const at = { authorizedTtlMs: 0, unknownTtlMs: 0, now: new Date(Date.now() + 3_600_000) };
    await reconcileStaleOrders(w.db, at);
    expect(outcomeOf(await buy(b.c, m))).toEqual(FILLED);
    expect(
      await runClaimedJob(w.db, w.app.intel.handlers, stale, 'a-worker', now, 5_000, 1_000),
    ).toBe('STALE');
    await reconcileStaleOrders(w.db, at);
    expect(outcomeOf(await buy(a.c, m))).toEqual(SOLD_OUT);
    expect([await bought(snapshot), await taken(snapshot)]).toEqual([ONCE, '10']);
  });

  it('left behind by every worker: the reconciler ends the order and the offers are free', async () => {
    const { m, a, snapshot, orderId } = await contested();
    const r = await reconcileStaleOrders(w.db, {
      now: new Date(Date.now() + 120_000),
      authorizedTtlMs: 60_000,
      unknownTtlMs: 60_000,
    });
    expect(r.expired).toContain(orderId);
    expect(await taken(snapshot)).toBe('0');
    expect(outcomeOf(await buy(a.c, m))).toEqual(FILLED);
    await work(); // the job of the first entry is still there
    expect([await bought(snapshot), await taken(snapshot)]).toEqual([ONCE, '10']);
  });

  it('an outcome that is not known holds the offers until it is', async () => {
    const { m, b, snapshot, orderId } = await contested();
    // No code path of the paper engine leaves an order UNKNOWN; the state exists and must be safe.
    await admin.query(`UPDATE orders SET status = 'SUBMITTING' WHERE id = $1`, [orderId]);
    expect(await taken(snapshot)).toBe('10');
    await admin.query(`UPDATE orders SET status = 'UNKNOWN' WHERE id = $1`, [orderId]);
    expect(outcomeOf(await buy(b.c, m))).toEqual(SOLD_OUT);
    const r = await reconcileStaleOrders(w.db, {
      now: new Date(Date.now() + 120_000),
      authorizedTtlMs: 60_000,
      unknownTtlMs: 60_000,
    });
    expect(r.failed).toContain(orderId);
    expect(outcomeOf(await buy(b.c, m))).toEqual(FILLED);
    await work();
    expect(await bought(snapshot)).toEqual(ONCE);
  });

  it('the simulator fails: the order is FAILED, and offers and money are free', async () => {
    const { m, a, b, snapshot, orderId } = await contested();
    beforeRecording = async () => {
      throw new Error('broken');
    };
    await work();
    expect(await orderOf(orderId)).toEqual(['FAILED', '0', 'SIMULATION_ERROR', 'FAILED', '0']);
    expect([await taken(snapshot), await cashOf(a)]).toEqual(['0', '10000']);
    expect(outcomeOf(await buy(b.c, m))).toEqual(FILLED);
  });

  it('the authorization is rolled back after the offers were allocated: nothing is held', async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    const snapshot = setAsks(m, [lv('0.40', '10')]);
    await admin.query(
      `CREATE FUNCTION test_fault() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF (SELECT count(*) FROM entry_ask_allocations WHERE snapshot_id = '${snapshot}') <> 1
           THEN RAISE EXCEPTION 'not allocated yet'; END IF;
         RAISE EXCEPTION 'fault after the allocation';
       END $$`,
    );
    await admin.query(
      `CREATE TRIGGER test_fault BEFORE INSERT ON jobs FOR EACH ROW
         WHEN (NEW.payload ->> 'userId' = '${a.userId}') EXECUTE FUNCTION test_fault()`,
    );
    const body = entry(m);
    const failed = await a.c.post('/paper/entries', body);
    await admin.query('DROP TRIGGER test_fault ON jobs');
    await admin.query('DROP FUNCTION test_fault');
    expect([failed.statusCode, failed.json().error.code]).toEqual([
      503,
      'REPORT_PERSISTENCE_FAILED',
    ]);
    const left = 'SELECT count(*) AS n FROM entry_ask_allocations WHERE snapshot_id = $1';
    expect(await count(admin, left, [snapshot])).toBe(0);
    // The user repeats the very same request; there is nothing left of the first attempt to repeat.
    expect(outcomeOf((await a.c.post('/paper/entries', body)).json())).toEqual(FILLED);
    expect(outcomeOf(await buy(b.c, m))).toEqual(SOLD_OUT);
    expect(await bought(snapshot)).toEqual(ONCE);
  });
});

/** Orders that a test below gave an allocation by hand, against their own all-or-nothing rule. */
const byHand: string[] = [];

describe('below the application', () => {
  const allocate = (orderId: string, snapshot: string, price: string, quantity: string) =>
    w.db.query(
      'INSERT INTO entry_ask_allocations (order_id, snapshot_id, price, quantity) VALUES ($1,$2,$3,$4)',
      [orderId, snapshot, price, quantity],
    );
  /** Two entries that are authorized but were given nothing (15 or none), and offers for 10. */
  const twoWithout = async () => {
    const m = nextMarket();
    const snapshot = setAsks(m, [lv('0.40', '10'), lv('0.96', '10')]);
    const orders: string[] = [];
    for (const u of [await trader(), await trader()])
      orders.push((await buy(u.queued, m, '15', { timeInForce: 'FOK' })).orderId);
    expect(await taken(snapshot)).toBe('0');
    byHand.push(...orders);
    return { m, snapshot, orders: orders as [string, string] };
  };

  it('the database refuses an allocation beyond the offer or the limit, and changing one', async () => {
    const { snapshot, orders } = await twoWithout();
    const refused = { code: '23514' };
    const other = await twoWithout();
    await expect(allocate(orders[0], snapshot, '0.41', '1')).rejects.toMatchObject(refused);
    await expect(allocate(orders[0], snapshot, '0.96', '1')).rejects.toMatchObject(refused); // limit 0.95
    await expect(allocate(orders[0], other.snapshot, '0.40', '1')).rejects.toMatchObject(refused);
    await allocate(orders[0], snapshot, '0.40', '6');
    await expect(allocate(orders[1], snapshot, '0.40', '5')).rejects.toMatchObject(refused);
    await allocate(orders[1], snapshot, '0.40', '4');
    for (const sql of [
      'UPDATE entry_ask_allocations SET quantity = quantity',
      'DELETE FROM entry_ask_allocations',
      'TRUNCATE entry_ask_allocations',
    ]) {
      await expect(w.db.query(sql)).rejects.toMatchObject({ code: '42501' });
      await expect(admin.query(sql)).rejects.toMatchObject({ code: '23001' });
    }
    await work();
  });

  /** The entries of one market also meet at its row; these two tests are about the snapshot's own lock. */
  it('an allocation waits for the one before it, and then sees it', async () => {
    const { m, snapshot, orders } = await twoWithout();
    const book = { snapshotId: snapshot, marketId: m, outcomeId: 'yes' };
    const order = {
      side: 'BUY',
      timeInForce: 'IOC',
      limitPrice: dec('0.95'),
      quantity: dec('8'),
    } as const;
    const [first, second] = [await t.db.connect(), await t.db.connect()];
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      const share = async (tx: typeof first) =>
        allocateLevels((await lockRemaining(tx, 'BUY', book, dec('1'))).left, order);
      const one = await share(first);
      const two = share(second);
      await waitingForLocks(1);
      await insertAllocation(first, 'BUY', orders[0], snapshot, one);
      await first.query('COMMIT');
      expect([one, await two]).toEqual([[lv('0.4', '8')], [lv('0.4', '2')]]);
    } finally {
      for (const c of [first, second]) {
        await c.query('ROLLBACK');
        c.release();
      }
    }
    await work();
  });

  it('the database adds up allocations one after the other, even without the application’s lock', async () => {
    const { snapshot, orders } = await twoWithout();
    const [first, second] = [await t.db.connect(), await t.db.connect()];
    try {
      await first.query('BEGIN');
      await insertAllocation(first, 'BUY', orders[0], snapshot, [lv('0.4', '8')]);
      const two = insertAllocation(second, 'BUY', orders[1], snapshot, [lv('0.4', '8')]).catch(
        (e: { code: string }) => e.code,
      );
      await waitingForLocks(1);
      await first.query('COMMIT');
      expect(await two).toBe('23514');
    } finally {
      await first.query('ROLLBACK');
      first.release();
      second.release();
    }
    expect(await taken(snapshot)).toBe('8');
    await work();
  });

  const queuedSix = async () => {
    const m = nextMarket();
    const a = await trader();
    const snapshot = setAsks(m, [lv('0.40', '10')]);
    const x = await buy(a.queued, m, '6');
    return { m, a, snapshot, orderId: x.orderId as string };
  };

  it('a result that buys more than the allocation is never recorded', async () => {
    const { a, snapshot, orderId } = await queuedSix();
    beforeRecording = async (sim) => ({
      ...sim,
      fills: sim.fills.map((f) => ({ ...f, quantity: dec('10') })),
    });
    await work();
    expect((await orderOf(orderId)).slice(0, 2)).toEqual(['AUTHORIZED', '0']);
    expect([await bought(snapshot), await held(a.userId)]).toEqual([[], '0']);
    beforeRecording = async (sim) => sim;
    wait(6_000);
    await work();
    expect(await bought(snapshot)).toEqual([['0.4', '6']]);
  });

  it('an entry authorized by the version before is not executed, and its money is free', async () => {
    const { m, a, snapshot, orderId } = await queuedSix();
    await admin.query(`UPDATE jobs SET payload = payload - 'asksAllocated' WHERE dedupe_key = $1`, [
      `paper-exec:${orderId}`,
    ]);
    await work();
    expect(await orderOf(orderId)).toEqual(['EXPIRED', '0', 'NO_ASKS_ALLOCATED', 'CANCELLED', '0']);
    expect([await bought(snapshot), await taken(snapshot), await cashOf(a)]).toEqual([
      [],
      '0',
      '10000',
    ]);
    expect(outcomeOf(await buy(a.c, m))).toEqual(FILLED);
  });

  it('what earlier fill models bought counts as taken, even where it was too much', async () => {
    const { m, snapshot, orderId } = await queuedSix();
    await work();
    const db = await admin.connect();
    try {
      // Fixture only: a purchase as v2 recorded it, without an allocation, on an offer already used.
      await db.query('SET session_replication_role = replica');
      await db.query(
        `INSERT INTO fills (order_id, report_id, user_id, sequence, side, price, quantity, liquidity, fees,
                            fee_total, simulated, fill_model_version, book_snapshot_id)
         SELECT order_id, report_id, user_id, 99, side, price, 10, liquidity, '[]', 0, true,
                'paper-book-walk-v2', book_snapshot_id FROM fills WHERE order_id = $1`,
        [orderId],
      );
      expect(await taken(snapshot)).toBe('16');
      expect(outcomeOf(await buy((await trader()).c, m))).toEqual(SOLD_OUT);
    } finally {
      await db.query(`DELETE FROM fills WHERE order_id = $1 AND sequence = 99`, [orderId]);
      await db.query('RESET session_replication_role');
      db.release();
    }
  });
});

describe('generated books', () => {
  const rng = (seed: number) => {
    let a = seed >>> 0;
    return (n: number) => {
      a = (a + 0x6d2b79f5) >>> 0;
      let x = Math.imul(a ^ (a >>> 15), a | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n);
    };
  };
  it('30 books, with entries at once and queued, workers that die and entries that expire', async () => {
    const seen = { contested: 0, expired: 0, died: 0, partial: 0, refused: 0 };
    const users = await Promise.all([trader(), trader(), trader()]);
    for (let seed = 1; seed <= 30; seed += 1) {
      setClock(FIXED_NOW);
      const r = rng(seed);
      const m = nextMarket();
      const asks: BookLevel[] = [];
      for (let p = 30 + r(9), k = 0, n = 1 + r(3); k < n; k += 1, p += 1 + r(8))
        asks.push(lv(`0.${p}`, String(1 + r(12))));
      const snapshot = setAsks(m, asks, r(2) ? 'yes' : 'no');
      const outcomeId = books.has(`${m}:yes`) ? 'yes' : 'no';
      const depth = asks.reduce((a, b) => a + Number(b.quantity), 0);
      const wants = Array.from({ length: 3 + r(3) }, () => 2 + r(9));
      if (wants.reduce((a, b) => a + b, 0) > depth) seen.contested += 1;
      // Drawn before the race: afterwards the draws depend on who won it.
      const expires = r(2) === 0;
      const results = await Promise.all(
        wants.map((q, k) => {
          const u = users[k % 3]!;
          return buy(r(2) && !(expires && k === 0) ? u.c : u.queued, m, String(q), { outcomeId });
        }),
      );
      const queued = results.filter((x) => x.execution === 'QUEUED').map((x) => x.orderId);
      for (const id of queued) if (r(3) === 0 && ++seen.died) await claim(id);
      wait(expires ? 61_000 : 6_000);
      if (expires && queued.length > 0) seen.expired += 1;
      await work();
      const total = async () =>
        (await bought(snapshot)).reduce((a, [, q]) => a.plus(q!), dec('0')).toFixed();
      expect(await taken(snapshot), `seed ${seed}`).toBe(await total());
      for (const [k, x] of results.entries()) {
        if (x.error) seen.refused += 1;
        else {
          const filled = Number((await orderOf(x.orderId))[1]);
          if (filled > 0 && filled < wants[k]!) seen.partial += 1;
        }
      }
      // One more entry on the same book asks for more than there is: it gets exactly the rest.
      setClock(FIXED_NOW);
      const before = Number(await total());
      const last = await buy(users[0]!.c, m, '60', { outcomeId });
      expect(last.error ? 0 : Number(last.order.filledQuantity), `seed ${seed}`).toBe(
        depth - before,
      );
      expect(await bought(snapshot), `seed ${seed}`).toEqual(
        asks.map((a) => [dec(a.price).toFixed(), a.quantity]),
      );
    }
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(3);
  }, 120_000);
});

describe('everything this file recorded', () => {
  it('no offer of any snapshot was bought beyond its size, and all books balance', async () => {
    const { rows: over } = await admin.query(
      `SELECT s.snapshot_id, l.price, l.quantity, x.bought
         FROM (SELECT book_snapshot_id, price, SUM(quantity) AS bought FROM fills
                WHERE side = 'BUY' GROUP BY 1, 2) x
         JOIN market_snapshots s ON s.snapshot_id = x.book_snapshot_id
         LEFT JOIN LATERAL jsonb_to_recordset(s.book -> 'asks') AS l (price numeric, quantity numeric)
           ON l.price = x.price
        WHERE l.quantity IS NULL OR x.bought > l.quantity`,
    );
    expect(over).toEqual([]);
    const purchases = await count(admin, `SELECT count(*) AS n FROM fills WHERE side = 'BUY'`);
    expect(purchases).toBeGreaterThan(120);
    // Every executed entry bought exactly what it was allocated, at those prices, within its limit.
    const { rows: differs } = await admin.query(
      `SELECT * FROM (SELECT order_id, book_snapshot_id AS snapshot_id, price, SUM(quantity) AS q
                        FROM fills WHERE side = 'BUY' GROUP BY 1, 2, 3) f
         FULL JOIN (SELECT a.order_id, a.snapshot_id, a.price, a.quantity AS q
                      FROM entry_ask_allocations a JOIN orders o ON o.id = a.order_id
                     WHERE o.status IN ('FILLED', 'CANCELLED') AND o.id <> ALL ($1)) a USING (order_id, snapshot_id, price)
        WHERE f.q IS DISTINCT FROM a.q`,
      [byHand],
    );
    expect(differs).toEqual([]);
    expect(
      await count(
        admin,
        `SELECT count(*) AS n FROM fills f JOIN orders o ON o.id = f.order_id
          WHERE f.side = 'BUY' AND f.price > o.limit_price`,
      ),
    ).toBe(0);
    // Positions, ledger and the offers consumed agree, per report and in total.
    const { rows: off } = await admin.query(
      `SELECT p.report_id
         FROM positions p
         JOIN (SELECT report_id, SUM(CASE side WHEN 'BUY' THEN quantity ELSE -quantity END) AS quantity
                 FROM fills GROUP BY 1) f USING (report_id)
         JOIN (SELECT report_id, SUM(realized_pnl) AS realized, SUM(amount) AS cash
                 FROM ledger_entries GROUP BY 1) l USING (report_id)
        WHERE p.quantity <> f.quantity OR p.realized_pnl <> l.realized
           OR p.realized_pnl <> l.cash + p.cost_basis`,
    );
    expect(off).toEqual([]);
    const { rows: sums } = await admin.query(
      `SELECT (SELECT SUM(quantity) FROM positions)
              = (SELECT SUM(CASE side WHEN 'BUY' THEN quantity ELSE -quantity END) FROM fills) AS same,
              (SELECT count(*)::int FROM orders WHERE status = 'AUTHORIZED') AS unfinished,
              (SELECT COALESCE(SUM(reserved_amount), 0) FROM orders)::text::numeric::int AS reserved`,
    );
    expect(sums).toEqual([{ same: true, unfinished: 0, reserved: 0 }]);
  });

  it('every portfolio shows the cash and the cost of exactly the liquidity it consumed', async () => {
    // From the allocations of executed orders and the fees, not from the fills or the ledger.
    const { rows } = await admin.query<Record<'user_id' | 'spent' | 'fees' | 'held', string>>(
      `SELECT u.id AS user_id,
              COALESCE((SELECT SUM(a.price * a.quantity) FROM entry_ask_allocations a JOIN orders o ON o.id = a.order_id
                         WHERE o.user_id = u.id AND o.status IN ('FILLED', 'CANCELLED') AND o.id <> ALL ($1)), 0)
            - COALESCE((SELECT SUM(a.price * a.quantity) FROM exit_bid_allocations a JOIN orders o ON o.id = a.order_id
                         WHERE o.user_id = u.id AND o.status IN ('FILLED', 'CANCELLED')), 0) AS spent,
              COALESCE((SELECT SUM(a.quantity) FROM entry_ask_allocations a JOIN orders o ON o.id = a.order_id
                         WHERE o.user_id = u.id AND o.status IN ('FILLED', 'CANCELLED') AND o.id <> ALL ($1)), 0)
            - COALESCE((SELECT SUM(a.quantity) FROM exit_bid_allocations a JOIN orders o ON o.id = a.order_id
                         WHERE o.user_id = u.id AND o.status IN ('FILLED', 'CANCELLED')), 0) AS held,
              COALESCE((SELECT SUM(fee_total) FROM fills WHERE user_id = u.id), 0) AS fees
         FROM users u`,
      [byHand],
    );
    const consumed = new Map(rows.map((r) => [r.user_id, r]));
    expect(everyone.length).toBeGreaterThan(60);
    let cost = dec('0');
    for (const u of everyone) {
      const p = (await u.c.get('/portfolio')).json();
      const own = consumed.get(u.userId)!;
      expect(dec(p.cash).toFixed()).toBe(dec('10000').minus(own.spent).minus(own.fees).toFixed());
      const open = (p.positions as Body[]).reduce((a, x) => a.plus(x.quantity), dec('0'));
      expect(open.toFixed()).toBe(dec(own.held).toFixed());
      const basis = (p.positions as Body[]).reduce((a, x) => a.plus(x.cost_basis), dec('0'));
      // Equity identity: what was paid and is not in open positions has been realized.
      expect(dec(p.realizedPnl).toFixed()).toBe(dec(p.cash).plus(basis).minus('10000').toFixed());
      cost = cost.plus(basis);
    }
    expect(cost.greaterThan(0)).toBe(true);
  }, 60_000);
});
