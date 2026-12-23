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
  registeredClient,
  type TestContext,
} from './helpers';
import { buy, nextMarket, now, pausingDb, setClock, universe } from './tradeKit';

/**
 * Exits that compete for the same buyers. A bid of one order book is sold to once, whoever sells, in
 * whatever order the exits are requested or executed, and whatever fails on the way.
 */
type Body = any;
const DB = 'buyers' as const;
const DATABASE_URL = isolatedUrl(TEST_DATABASE_URL, DB);
const synthetic = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
/** Bids of one `market:outcome`, under the id of the snapshot they belong to. */
const books = new Map<string, { bids: BookLevel[]; snapshotId: string }>();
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
const setBids = (market: string, bids: BookLevel[], outcome = 'yes') => {
  const snapshotId = `test:${randomUUID()}`;
  books.set(`${market}:${outcome}`, { bids, snapshotId });
  return snapshotId;
};
interface Holding {
  c: Client;
  /** The same user, talking to the API that only queues. */
  queued: Client;
  id: string;
  userId: string;
}
const trader = async () => {
  const { client: c, userId } = await registeredClient(t.app);
  const queued = new Client(w.app);
  queued.cookie = c.cookie;
  return { c, queued, userId };
};
const holding = async (
  market: string,
  quantity = '10',
  who?: Awaited<ReturnType<typeof trader>>,
  outcomeId = 'yes',
): Promise<Holding> => {
  const owner = who ?? (await trader());
  // Bought on the venue's own book: only the sales are tested here.
  const own = books.get(`${market}:${outcomeId}`);
  books.delete(`${market}:${outcomeId}`);
  const id = await buy(owner.c, market, { quantity, outcomeId });
  if (own) books.set(`${market}:${outcomeId}`, own);
  return { ...owner, id };
};
const sell = async (c: Client, id: string, extra: Record<string, unknown> = {}): Promise<Body> => {
  const r = await c.post(`/paper/reports/${id}/exit`, exitRequest(extra));
  expect([200, 201, 202], r.body).toContain(r.statusCode);
  return r.json();
};
const outcomeOf = (x: Body) => [
  x.order.status,
  x.order.filledQuantity,
  x.order.cancelReason,
  x.reportStatus,
];
const SOLD_OUT = ['CANCELLED', '0', 'BIDS_TAKEN_BY_OTHER_EXITS', 'OPEN'];
/** What was sold on one snapshot, by price. */
const sold = async (snapshotId: string) => {
  const { rows } = await admin.query<{ price: string; quantity: string }>(
    `SELECT price, SUM(quantity) AS quantity FROM fills
      WHERE side = 'SELL' AND book_snapshot_id = $1 GROUP BY price ORDER BY price DESC`,
    [snapshotId],
  );
  return rows.map((r) => [dec(r.price).toFixed(), dec(r.quantity).toFixed()]);
};
const taken = async (snapshotId: string) => {
  const { rows } = await admin.query<{ quantity: string }>(
    'SELECT COALESCE(SUM(quantity), 0) AS quantity FROM taken_bids WHERE snapshot_id = $1',
    [snapshotId],
  );
  return dec(rows[0]!.quantity).toFixed();
};
const orderOf = async (orderId: string) => {
  const { rows } = await admin.query<{ status: string; filled: string; reason: string | null }>(
    'SELECT status, filled_quantity AS filled, cancel_reason AS reason FROM orders WHERE id = $1',
    [orderId],
  );
  return [rows[0]!.status, dec(rows[0]!.filled).toFixed(), rows[0]!.reason];
};
const held = async (id: string) => {
  const { rows } = await admin.query<{ quantity: string }>(
    'SELECT quantity FROM positions WHERE report_id = $1',
    [id],
  );
  return dec(rows[0]!.quantity).toFixed();
};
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
/** Until at least n backends of this database wait for a lock (pg_locks: readable by any owner role). */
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

describe('the reported defect: bids for 10, two exits of 10', () => {
  it.each(['one portfolio', 'two portfolios'])('%s: 10 are sold, not 20', async (who) => {
    const m = nextMarket();
    const a = await holding(m);
    const b = await holding(m, '10', who === 'one portfolio' ? a : undefined);
    const snapshot = setBids(m, [lv('0.23', '10')]);
    const x = await sell(a.c, a.id);
    const y = await sell(b.c, b.id);
    expect(await sold(snapshot)).toEqual([['0.23', '10']]);
    expect(outcomeOf(x)).toEqual(['FILLED', '10', null, 'CLOSED']);
    expect(outcomeOf(y)).toEqual(SOLD_OUT);

    // Nothing is realized on the exit that sold nothing, and the report says so.
    const report = (await b.c.get(`/reports/${b.id}`)).json();
    expect(report.postTrade.realizedPnl).toBe('0');
    expect(report.postTrade.position.quantity).toBe('10.0000000000');
    const events = report.timeline.map((e: Body) => [e.event_type, e.payload]);
    const requested = events.find((e: Body) => e[0] === 'TradeReportExitRequested')[1];
    expect(requested.bids).toEqual({
      snapshotId: snapshot,
      displayedQuantity: '10',
      allocatedQuantity: '0',
    });
    const updated = events.findLast((e: Body) => e[0] === 'TradeReportOrderUpdated')[1];
    expect([updated.status, updated.filledQuantity, updated.remainingQuantity]).toEqual([
      'CANCELLED',
      '0',
      '10',
    ]);
    expect(events.map((e: Body) => e[0])).not.toContain('TradeReportPartialExit');
    const decision = (await b.c.get(`/decisions/${y.decisionId}`)).json();
    expect(JSON.stringify(decision)).toContain('"expectedExitQuantity":"0"');

    // The next order book has buyers of its own.
    const later = setBids(m, [lv('0.22', '10')]);
    expect(outcomeOf(await sell(b.c, b.id))).toEqual(['FILLED', '10', null, 'CLOSED']);
    expect(await sold(later)).toEqual([['0.22', '10']]);
  });
});

describe('several levels, partial fills and the order of requests', () => {
  const BIDS = [lv('0.40', '5'), lv('0.38', '6'), lv('0.20', '3')];
  const permutations = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  /** Who sells what, worked out by hand: requests of 4, 7 and 9 for 14 contracts. */
  const EXPECTED: Record<string, string[][]> = {
    '0,1,2': [['0.4x4'], ['0.4x1', '0.38x6'], ['0.2x3']],
    '0,2,1': [['0.4x4'], ['0.4x1', '0.38x6', '0.2x2'], ['0.2x1']],
    '1,0,2': [['0.4x5', '0.38x2'], ['0.38x4'], ['0.2x3']],
    '1,2,0': [['0.4x5', '0.38x2'], ['0.38x4', '0.2x3'], []],
    '2,0,1': [['0.4x5', '0.38x4'], ['0.38x2', '0.2x2'], ['0.2x1']],
    '2,1,0': [['0.4x5', '0.38x4'], ['0.38x2', '0.2x3'], []],
  };
  it.each(permutations)('requested in the order %i, %i, %i', async (...order) => {
    const m = nextMarket();
    const owner = await trader();
    const holdings = [
      await holding(m, '4', owner),
      await holding(m, '7'),
      await holding(m, '9', owner),
    ];
    const snapshot = setBids(m, BIDS);
    const results: string[][] = [];
    for (const k of order) {
      const h = holdings[k]!;
      const x = await sell(h.c, h.id);
      const { rows } = await admin.query<{ price: string; quantity: string }>(
        'SELECT price, quantity FROM fills WHERE order_id = $1 ORDER BY sequence',
        [x.orderId],
      );
      results.push(rows.map((f) => `${dec(f.price).toFixed()}x${dec(f.quantity).toFixed()}`));
      const filled = rows.reduce((a, f) => a + Number(f.quantity), 0);
      expect(Number(x.order.filledQuantity)).toBe(filled);
      expect(Number(await held(h.id))).toBe([4, 7, 9][k]! - filled);
    }
    expect(results).toEqual(EXPECTED[order.join()]);
    expect(await sold(snapshot)).toEqual([
      ['0.4', '5'],
      ['0.38', '6'],
      ['0.2', '3'],
    ]);
  });

  it('a limit and all-or-nothing keep their meaning on what is left', async () => {
    const m = nextMarket();
    const a = await holding(m, '4');
    const b = await holding(m, '20');
    setBids(m, BIDS);
    await sell(a.c, a.id);
    const full = await sell(b.c, b.id, { quantity: '8', limitPrice: '0.30', timeInForce: 'FOK' });
    expect(outcomeOf(full)).toEqual(SOLD_OUT); // 7 left at 0.30 or better, 11 on the book
    const never = await sell(b.c, b.id, { quantity: '15', timeInForce: 'FOK' });
    expect(outcomeOf(never)).toEqual(['CANCELLED', '0', 'FOK_NOT_FULLY_FILLABLE', 'OPEN']);
    const seven = await sell(b.c, b.id, { quantity: '7', limitPrice: '0.30', timeInForce: 'FOK' });
    expect(outcomeOf(seven)).toEqual(['FILLED', '7', null, 'OPEN']);
    const high = await sell(b.c, b.id, { limitPrice: '0.41' });
    expect(outcomeOf(high)).toEqual(['CANCELLED', '0', 'NO_LIQUIDITY_WITHIN_LIMIT', 'OPEN']);
    const rest = await sell(b.c, b.id);
    expect(outcomeOf(rest)).toEqual(['CANCELLED', '3', 'IOC_REMAINDER_CANCELLED', 'OPEN']);
    expect(await held(b.id)).toBe('10');
  });

  it('YES and NO, and different markets, each have their own buyers', async () => {
    const [m, other] = [nextMarket(), nextMarket()];
    const owner = await trader();
    const yes = await holding(m, '10', owner);
    const no = await holding(m, '10', owner, 'no');
    const elsewhere = await holding(other, '10', owner);
    const more = await holding(m, '10', owner, 'no');
    const s = [
      setBids(m, [lv('0.23', '10')]),
      setBids(m, [lv('0.23', '10')], 'no'),
      setBids(other, [lv('0.23', '10')]),
    ];
    for (const h of [yes, no, elsewhere])
      expect(outcomeOf(await sell(h.c, h.id))).toEqual(['FILLED', '10', null, 'CLOSED']);
    expect(outcomeOf(await sell(more.c, more.id))).toEqual(SOLD_OUT);
    for (const id of s) expect(await sold(id)).toEqual([['0.23', '10']]);
  });
});

describe('exits at the same time', () => {
  it.each(['executed at once', 'executed by racing workers'])(
    '12 exits for 120 contracts, bids for 55 (%s)',
    async (how) => {
      const m = nextMarket();
      const owners = [await trader(), await trader(), await trader(), await trader()];
      const holdings: Holding[] = [];
      for (let k = 0; k < 12; k += 1) holdings.push(await holding(m, '10', owners[k % 4]));
      const snapshot = setBids(m, [lv('0.40', '25'), lv('0.38', '30')]);
      // All of them are inside their authorization, stopped at the snapshot, before the first may go on.
      const gate = await admin.connect();
      try {
        await gate.query('BEGIN');
        await gate.query(`SELECT pg_advisory_xact_lock(hashtextextended('bids:' || $1, 0))`, [
          snapshot,
        ]);
        const queued = how !== 'executed at once';
        const exits = holdings.map((h) => sell(queued ? h.queued : h.c, h.id));
        await waitingForLocks(5);
        await gate.query('COMMIT');
        await Promise.all(exits);
        if (queued)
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
        await work();
      } finally {
        gate.release();
      }
      expect(await sold(snapshot)).toEqual([
        ['0.4', '25'],
        ['0.38', '30'],
      ]);
      const left = await Promise.all(holdings.map(async (h) => Number(await held(h.id))));
      expect(left.reduce((a, b) => a + b, 0)).toBe(120 - 55);
      // Exactly one exit is served in part; the others get everything or nothing.
      expect(left.filter((q) => q !== 0 && q !== 10)).toEqual([5]);
    },
    60_000,
  );

  it('who comes first is decided when the exits are authorized, not when they are executed', async () => {
    for (const reversed of [false, true]) {
      const m = nextMarket();
      const [a, b] = [await holding(m), await holding(m)];
      const snapshot = setBids(m, [lv('0.40', '6'), lv('0.30', '7')]);
      const x = await sell(a.queued, a.id);
      const y = await sell(b.queued, b.id);
      expect(await taken(snapshot)).toBe('13');
      for (const o of reversed ? [y, x] : [x, y]) expect(await runOne(o.orderId)).toBe('SUCCEEDED');
      expect(await orderOf(x.orderId)).toEqual(['FILLED', '10', null]);
      expect(await orderOf(y.orderId)).toEqual(['CANCELLED', '3', 'IOC_REMAINDER_CANCELLED']);
      expect(await sold(snapshot)).toEqual([
        ['0.4', '6'],
        ['0.3', '7'],
      ]);
    }
  });

  it('two requests with the same key are one exit', async () => {
    const m = nextMarket();
    const [a, b] = [await holding(m), await holding(m)];
    const snapshot = setBids(m, [lv('0.40', '15')]);
    const idempotencyKey = randomUUID();
    const twice = await Promise.all(
      [1, 2, 3].map(() =>
        a.queued.post(`/paper/reports/${a.id}/exit`, {
          ...exitRequest({ quantity: '7' }),
          idempotencyKey,
        }),
      ),
    );
    const answers = twice.filter((r) => r.statusCode < 300).map((r) => r.json().orderId);
    expect(new Set(answers).size).toBe(1);
    expect(await taken(snapshot)).toBe('7');
    await work();
    const again = await sell(a.queued, a.id, { quantity: '7', idempotencyKey });
    expect([again.replayed, again.orderId]).toEqual([true, answers[0]]);
    expect(await sold(snapshot)).toEqual([['0.4', '7']]);
    expect(outcomeOf(await sell(b.c, b.id))).toEqual([
      'CANCELLED',
      '8',
      'IOC_REMAINDER_CANCELLED',
      'OPEN',
    ]);
  });
});

describe('an exit that fails on the way', () => {
  /** a's exit holds all bids; b's request in between gets nothing. */
  const contested = async () => {
    const m = nextMarket();
    const [a, b] = [await holding(m), await holding(m)];
    const snapshot = setBids(m, [lv('0.23', '10')]);
    const { orderId } = await sell(a.queued, a.id);
    expect(await taken(snapshot)).toBe('10');
    return { a, b, snapshot, orderId };
  };

  it('worker dies before executing: the bids stay held, and the next worker sells them once', async () => {
    const { b, snapshot, orderId } = await contested();
    await claim(orderId); // and the worker is gone
    expect(outcomeOf(await sell(b.c, b.id))).toEqual(SOLD_OUT);
    wait(6_000);
    await work();
    expect([await orderOf(orderId), (await jobOf(orderId)).attempts]).toEqual([
      ['FILLED', '10', null],
      2,
    ]);
    expect([await sold(snapshot), await taken(snapshot)]).toEqual([[['0.23', '10']], '10']);
  });

  it('the connection is cut while the fills are being written: nothing of it remains, then once', async () => {
    const { a, b, snapshot, orderId } = await contested();
    const blocker = await admin.connect();
    try {
      // The order is already marked FILLED in the open transaction when it needs the position.
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM positions WHERE report_id = $1 FOR UPDATE', [a.id]);
      const running = runOne(orderId);
      await waitingForLocks(1);
      expect(await taken(snapshot)).toBe('10');
      const { rowCount } = await t.db.query(
        `SELECT pg_terminate_backend(l.pid) FROM pg_locks l JOIN pg_stat_activity s USING (pid)
          WHERE NOT l.granted AND s.datname = current_database()`,
      );
      expect(rowCount).toBe(1);
      expect(await running).not.toBe('SUCCEEDED');
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    expect(await orderOf(orderId)).toEqual(['AUTHORIZED', '0', null]);
    expect([await sold(snapshot), await taken(snapshot)]).toEqual([[], '10']);
    expect(outcomeOf(await sell(b.c, b.id))).toEqual(SOLD_OUT);
    wait(6_000);
    await work();
    expect([await sold(snapshot), await taken(snapshot)]).toEqual([[['0.23', '10']], '10']);
  });

  it('worker dies after the commit: the job is delivered again and sells nothing more', async () => {
    const { a, b, snapshot, orderId } = await contested();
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
    wait(6_000);
    await work();
    expect(await jobOf(orderId)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect([await sold(snapshot), await taken(snapshot)]).toEqual([[['0.23', '10']], '10']);
    expect(await held(a.id)).toBe('0');
    expect(outcomeOf(await sell(b.c, b.id))).toEqual(SOLD_OUT);
  });

  it('never executed: the bids are free again, once, and a late worker cannot use them', async () => {
    const { a, b, snapshot, orderId } = await contested();
    const stale = await claim(orderId);
    wait(61_000);
    await work(); // past the deadline: expired
    expect(await orderOf(orderId)).toEqual(['EXPIRED', '0', 'EXECUTION_DEADLINE_PASSED']);
    expect(await taken(snapshot)).toBe('0');
    const at = { authorizedTtlMs: 0, unknownTtlMs: 0, now: new Date(Date.now() + 3_600_000) };
    await reconcileStaleOrders(w.db, at);
    // The quote is as fresh as before for the exits that follow; only the order was too old.
    expect(outcomeOf(await sell(b.c, b.id))).toEqual(['FILLED', '10', null, 'CLOSED']);
    expect(
      await runClaimedJob(w.db, w.app.intel.handlers, stale, 'a-worker', now, 5_000, 1_000),
    ).toBe('STALE');
    await reconcileStaleOrders(w.db, at);
    expect(outcomeOf(await sell(a.c, a.id))).toEqual(SOLD_OUT);
    expect([await sold(snapshot), await taken(snapshot)]).toEqual([[['0.23', '10']], '10']);
  });

  it('left behind by every worker: the reconciler ends the order and the bids are free', async () => {
    const { a, snapshot, orderId } = await contested();
    const r = await reconcileStaleOrders(w.db, {
      now: new Date(Date.now() + 120_000),
      authorizedTtlMs: 60_000,
      unknownTtlMs: 60_000,
    });
    expect(r.expired).toContain(orderId);
    expect(await taken(snapshot)).toBe('0');
    expect(outcomeOf(await sell(a.c, a.id))).toEqual(['FILLED', '10', null, 'CLOSED']);
    await work(); // the job of the first exit is still there
    expect([await sold(snapshot), await taken(snapshot)]).toEqual([[['0.23', '10']], '10']);
  });

  it('the simulator fails: the order is FAILED, and the bids are free', async () => {
    const { b, snapshot, orderId } = await contested();
    beforeRecording = async () => {
      throw new Error('broken');
    };
    await work();
    expect(await orderOf(orderId)).toEqual(['FAILED', '0', 'SIMULATION_ERROR']);
    expect(await taken(snapshot)).toBe('0');
    expect(outcomeOf(await sell(b.c, b.id))).toEqual(['FILLED', '10', null, 'CLOSED']);
  });

  it('the authorization is rolled back after the bids were allocated: nothing is held', async () => {
    const m = nextMarket();
    const [a, b] = [await holding(m), await holding(m)];
    const snapshot = setBids(m, [lv('0.23', '10')]);
    await admin.query(
      `CREATE FUNCTION test_fault() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF (SELECT count(*) FROM exit_bid_allocations WHERE snapshot_id = '${snapshot}') <> 1
           THEN RAISE EXCEPTION 'not allocated yet'; END IF;
         RAISE EXCEPTION 'fault after the allocation';
       END $$`,
    );
    await admin.query(
      `CREATE TRIGGER test_fault BEFORE UPDATE ON trade_reports FOR EACH ROW
         WHEN (NEW.id = '${a.id}' AND NEW.status = 'CLOSING') EXECUTE FUNCTION test_fault()`,
    );
    const failed = await a.c.post(`/paper/reports/${a.id}/exit`, exitRequest());
    await admin.query('DROP TRIGGER test_fault ON trade_reports');
    await admin.query('DROP FUNCTION test_fault');
    expect([failed.statusCode, failed.json().error.code]).toEqual([
      503,
      'REPORT_PERSISTENCE_FAILED',
    ]);
    expect(
      await count(admin, 'SELECT count(*) AS n FROM exit_bid_allocations WHERE snapshot_id = $1', [
        snapshot,
      ]),
    ).toBe(0);
    expect(outcomeOf(await sell(b.c, b.id))).toEqual(['FILLED', '10', null, 'CLOSED']);
    expect(outcomeOf(await sell(a.c, a.id))).toEqual(SOLD_OUT);
    expect(await sold(snapshot)).toEqual([['0.23', '10']]);
  });
});

describe('below the application', () => {
  const contested = async () => {
    const m = nextMarket();
    const [a, b] = [await holding(m), await holding(m)];
    const snapshot = setBids(m, [lv('0.23', '10')]);
    const x = await sell(a.queued, a.id, { quantity: '6' });
    return { m, a, b, snapshot, x };
  };
  const allocate = (orderId: string, snapshot: string, price: string, quantity: string) =>
    w.db.query(
      'INSERT INTO exit_bid_allocations (order_id, snapshot_id, price, quantity) VALUES ($1,$2,$3,$4)',
      [orderId, snapshot, price, quantity],
    );

  it('the database refuses an allocation beyond the bid, and changing one', async () => {
    const { b, snapshot } = await contested();
    const y = await sell(b.queued, b.id, { quantity: '1' }); // 7 of 10 are taken
    const refused = { code: '23514' };
    const other = await contested();
    await expect(allocate(y.orderId, snapshot, '0.22', '1')).rejects.toMatchObject(refused);
    await expect(allocate(y.orderId, other.snapshot, '0.23', '1')).rejects.toMatchObject(refused);
    const z = await contested();
    const zero = await sell(z.b.queued, z.b.id, { timeInForce: 'FOK' }); // allocated nothing
    await expect(allocate(zero.orderId, z.snapshot, '0.23', '5')).rejects.toMatchObject(refused);
    await allocate(zero.orderId, z.snapshot, '0.23', '4');
    for (const sql of [
      'UPDATE exit_bid_allocations SET quantity = quantity',
      'DELETE FROM exit_bid_allocations',
      'TRUNCATE exit_bid_allocations',
    ]) {
      await expect(w.db.query(sql)).rejects.toMatchObject({ code: '42501' });
      await expect(admin.query(sql)).rejects.toMatchObject({ code: '23001' });
    }
    await work();
  });

  /** Two exits that are authorized but were allocated nothing, and a bid for 10 where each wants 15 or none. */
  const twoWithout = async () => {
    const m = nextMarket();
    const [a, b] = [await holding(m, '15'), await holding(m, '15')];
    const snapshot = setBids(m, [lv('0.23', '10')]);
    const x = await sell(a.queued, a.id, { timeInForce: 'FOK' });
    const y = await sell(b.queued, b.id, { timeInForce: 'FOK' });
    return { m, snapshot, orders: [x.orderId as string, y.orderId as string] as const };
  };
  /** The exits of one market also meet at its row; these two tests are about the snapshot's own lock. */
  it('an allocation waits for the one before it, and then sees it', async () => {
    const { m, snapshot, orders } = await twoWithout();
    const book = { snapshotId: snapshot, marketId: m, outcomeId: 'yes' };
    const order = {
      side: 'SELL',
      orderType: 'LIMIT',
      timeInForce: 'IOC',
      limitPrice: dec('0.01'),
      quantity: dec('8'),
      instrumentFamily: 'BINARY_OUTCOME',
    } as const;
    const [first, second] = [await t.db.connect(), await t.db.connect()];
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      const allocate = async (tx: typeof first) =>
        allocateLevels((await lockRemaining(tx, 'SELL', book, dec('1'))).left, order);
      const one = await allocate(first);
      const two = allocate(second);
      await waitingForLocks(1);
      await insertAllocation(first, 'SELL', orders[0], snapshot, one);
      await first.query('COMMIT');
      expect([one, await two]).toEqual([[lv('0.23', '8')], [lv('0.23', '2')]]);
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
      await insertAllocation(first, 'SELL', orders[0], snapshot, [lv('0.23', '8')]);
      const two = insertAllocation(second, 'SELL', orders[1], snapshot, [lv('0.23', '8')]).catch(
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

  it('a result that sells more than the allocation is never recorded', async () => {
    const { a, snapshot, x } = await contested();
    beforeRecording = async (sim) => ({
      ...sim,
      fills: sim.fills.map((f) => ({ ...f, quantity: dec('10') })),
    });
    await work();
    expect(await orderOf(x.orderId)).toEqual(['AUTHORIZED', '0', null]);
    expect([await sold(snapshot), await held(a.id)]).toEqual([[], '10']);
    beforeRecording = async (sim) => sim;
    wait(6_000);
    await work();
    expect(await sold(snapshot)).toEqual([['0.23', '6']]);
  });

  it('an exit authorized by the version before is not executed, and the position stays', async () => {
    const { a, snapshot, x } = await contested();
    await admin.query(`UPDATE jobs SET payload = payload - 'bidsAllocated' WHERE dedupe_key = $1`, [
      `paper-exec:${x.orderId}`,
    ]);
    await work();
    expect(await orderOf(x.orderId)).toEqual(['EXPIRED', '0', 'NO_BIDS_ALLOCATED']);
    expect([await sold(snapshot), await taken(snapshot), await held(a.id)]).toEqual([
      [],
      '0',
      '10',
    ]);
    expect(outcomeOf(await sell(a.c, a.id))).toEqual(['FILLED', '10', null, 'CLOSED']);
  });

  it('what fill model v1 sold counts as taken, even where it sold too much', async () => {
    const { b, snapshot, x } = await contested();
    await work();
    const db = await admin.connect();
    try {
      // Fixture only: a sale as v1 recorded it, without an allocation, on a bid that was already used.
      await db.query('SET session_replication_role = replica');
      await db.query(
        `INSERT INTO fills (order_id, report_id, user_id, sequence, side, price, quantity, liquidity, fees,
                            fee_total, simulated, fill_model_version, book_snapshot_id)
         SELECT order_id, report_id, user_id, 99, side, price, 10, liquidity, '[]', 0, true,
                'paper-book-walk-v1', book_snapshot_id FROM fills WHERE order_id = $1`,
        [x.orderId],
      );
      expect(await taken(snapshot)).toBe('16');
      expect(outcomeOf(await sell(b.c, b.id))).toEqual(SOLD_OUT);
    } finally {
      await db.query(`DELETE FROM fills WHERE order_id = $1 AND sequence = 99`, [x.orderId]);
      await db.query('RESET session_replication_role');
      db.release();
    }
  });
});

describe('the valuation of what is still held', () => {
  const markOf = async (h: Holding) => (await h.c.get(`/reports/${h.id}`)).json().postTrade.mark;
  const inPortfolio = async (h: Holding) => {
    const p = (await h.c.get('/portfolio')).json();
    return p.positions.find((x: Body) => x.report_id === h.id)?.mark;
  };

  it('counts only the buyers that are left, and is what the next exit gets', async () => {
    const m = nextMarket();
    const [a, b] = [await holding(m), await holding(m)];
    setBids(m, [lv('0.40', '12'), lv('0.30', '4')]);
    const before = await markOf(b);
    expect([before.kind, before.fullyLiquidatable]).toEqual(['ESTIMATE', true]);
    await sell(a.c, a.id);
    const mark = await markOf(b);
    expect([mark.kind, mark.fullyLiquidatable]).toEqual(['ESTIMATE', false]);
    expect(await inPortfolio(b)).toEqual(mark);
    const x = await sell(b.c, b.id); // 2 at 0.40, 4 at 0.30
    expect(x.order.filledQuantity).toBe('6');
    const { rows } = await admin.query<{ proceeds: string }>(
      'SELECT SUM(amount) AS proceeds FROM ledger_entries WHERE order_id = $1',
      [x.orderId],
    );
    expect(dec(mark.liquidationValue).equals(dec(rows[0]!.proceeds))).toBe(true);
    expect(await markOf(b)).toEqual({ kind: 'UNAVAILABLE', reason: 'NO_BIDS' });
    setBids(m, [lv('0.35', '50')]);
    expect((await markOf(b)).fullyLiquidatable).toBe(true);
  });

  it('bids held for an exit still count for the contracts it will sell, and for nobody else', async () => {
    const m = nextMarket();
    const [a, b] = [await holding(m), await holding(m)];
    const snapshot = setBids(m, [lv('0.40', '12')]);
    const own = await markOf(a);
    await sell(a.queued, a.id);
    expect(await taken(snapshot)).toBe('10');
    expect(await markOf(a)).toEqual(own);
    expect((await markOf(b)).fullyLiquidatable).toBe(false);
    await work();
    expect(await held(a.id)).toBe('0');
  });

  it('an exit recorded during the read is in both the positions and the bids, or in neither', async () => {
    const paused = pausingDb(DB);
    const p = await makeApp({ now, provider, db: paused.db, env: { DATABASE_URL } });
    try {
      const m = nextMarket();
      const a = await holding(m);
      setBids(m, [lv('0.40', '10')]);
      const reader = new Client(p.app);
      reader.cookie = a.c.cookie;
      const before = (await reader.get('/portfolio')).json().positions[0].mark;
      expect(before.fullyLiquidatable).toBe(true);
      paused.pauseOnce(async () => {
        await sell(a.c, a.id, { quantity: '4' });
      });
      const during = (await reader.get('/portfolio')).json().positions[0];
      expect([during.quantity, during.mark]).toEqual(['10.0000000000', before]);
      const after = (await reader.get('/portfolio')).json().positions[0];
      expect([after.quantity, after.mark.fullyLiquidatable]).toEqual(['6.0000000000', true]);
    } finally {
      await p.close();
      await paused.end();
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
  it('24 books, with exits at once and queued, workers that die and exits that expire', async () => {
    const seen = { contested: 0, expired: 0, died: 0, partial: 0 };
    const owners = [await trader(), await trader(), await trader()];
    for (let seed = 1; seed <= 24; seed += 1) {
      setClock(FIXED_NOW);
      const r = rng(seed);
      const m = nextMarket();
      const holdings: Holding[] = [];
      for (let k = 0; k < 3 + r(2); k += 1)
        holdings.push(await holding(m, String(2 + r(9)), owners[k % 3]));
      const bids: BookLevel[] = [];
      for (let p = 40 - r(9), k = 0; k < 1 + r(3); k += 1, p -= 1 + r(8))
        bids.push(lv(`0.${p}`, String(1 + r(9))));
      const snapshot = setBids(m, bids);
      const depth = bids.reduce((a, b) => a + Number(b.quantity), 0);
      const start = await Promise.all(holdings.map(async (h) => Number(await held(h.id))));
      const total = start.reduce((a, b) => a + b, 0);
      if (total > depth) seen.contested += 1;
      const results = await Promise.all(
        holdings.map(async (h) => sell(r(2) ? h.c : h.queued, h.id)),
      );
      const queued: string[] = results
        .filter((x) => x.execution === 'QUEUED')
        .map((x) => x.orderId);
      for (const id of queued) if (r(3) === 0 && ++seen.died) await claim(id);
      const expires = r(3) === 0 && queued.length > 0;
      wait(expires ? 61_000 : 6_000);
      if (expires) seen.expired += 1;
      await work();
      expect(await taken(snapshot)).toBe(
        (await sold(snapshot)).reduce((a, [, q]) => a.plus(q!), dec('0')).toFixed(),
      );
      // Whatever was not sold is asked for once more, on the same book.
      setClock(FIXED_NOW);
      for (const h of holdings) if ((await held(h.id)) !== '0') await sell(h.c, h.id);
      const bySnapshot = new Map((await sold(snapshot)).map(([p, q]) => [p, Number(q)]));
      let all = 0;
      for (const b of bids) {
        const q = bySnapshot.get(dec(b.price).toFixed()) ?? 0;
        expect(q <= Number(b.quantity), `seed ${seed} ${b.price}`).toBe(true);
        all += q;
      }
      expect(all, `seed ${seed}`).toBe(Math.min(depth, total));
      const left = await Promise.all(holdings.map(async (h) => Number(await held(h.id))));
      expect(
        left.reduce((a, b) => a + b, 0),
        `seed ${seed}`,
      ).toBe(total - all);
      if (left.some((q, k) => q > 0 && q < start[k]!)) seen.partial += 1;
    }
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(3);
  }, 120_000);
});

describe('everything this file recorded', () => {
  it('no bid of any snapshot was sold beyond its size, and all books balance', async () => {
    const { rows: over } = await admin.query(
      `SELECT s.snapshot_id, l.price, l.quantity, x.sold
         FROM market_snapshots s
        CROSS JOIN LATERAL jsonb_to_recordset(s.book -> 'bids') AS l (price numeric, quantity numeric)
         JOIN (SELECT book_snapshot_id, price, SUM(quantity) AS sold FROM fills
                WHERE side = 'SELL' GROUP BY 1, 2) x ON x.book_snapshot_id = s.snapshot_id AND x.price = l.price
        WHERE x.sold > l.quantity`,
    );
    expect(over).toEqual([]);
    const sales = await count(admin, `SELECT count(*) AS n FROM fills WHERE side = 'SELL'`);
    expect(sales).toBeGreaterThan(80);
    // Every sale is on a bid of its own snapshot, by an order that was allocated at least as much.
    expect(
      await count(
        admin,
        `SELECT count(*) AS n FROM fills f JOIN exit_bid_allocations a
             ON a.order_id = f.order_id AND a.snapshot_id = f.book_snapshot_id AND a.price = f.price
          WHERE f.side = 'SELL' AND f.quantity <= a.quantity`,
      ),
    ).toBe(sales);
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
    // No exit is still under way, so nothing is still held.
    expect(
      await count(
        admin,
        'SELECT count(*) AS n FROM taken_bids WHERE held_for_portfolio_id IS NOT NULL',
      ),
    ).toBe(0);
  });
});
