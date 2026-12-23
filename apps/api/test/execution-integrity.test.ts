import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dec,
  PAPER_FILL_MODEL_VERSION,
  type BookLevel,
  type OrderBookSnapshot,
} from '@synodos/domain';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import { claimJobs, runWorkerOnce } from '../src/intel/jobs';
import { PaperTradingService } from '../src/trading/paperService';
import { reconcileStaleOrders } from '../src/trading/reconciler';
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
 * What must hold for entries and exits alike: a repeated request gets its first result, the database
 * refuses what the application must not do, and buyers and sellers are never used twice, whoever trades,
 * on whichever side, and whatever fails.
 */
type Body = any;
const DATABASE_URL = isolatedUrl(TEST_DATABASE_URL, 'integrity');
const synthetic = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
const books = new Map<string, Partial<OrderBookSnapshot>>();
/** The next read of this market's book waits here, or fails. */
const gates = new Map<string, { reached: () => void; open: Promise<void> }>();
/** Everything anybody has asked the venue for. */
let venueReads = 0;
const provider = new Proxy(synthetic, {
  get(target, prop) {
    if (typeof prop === 'string' && prop.startsWith('get')) venueReads += 1;
    if (prop === 'getOrderBook')
      return async (m: string, o: string): Promise<OrderBookSnapshot> => {
        const gate = o === 'yes' ? gates.get(m) : undefined;
        const book = { ...(await target.getOrderBook(m, o)), ...books.get(`${m}:${o}`) };
        if (gate) {
          gates.delete(m);
          gate.reached();
          await gate.open;
        }
        return book;
      };
    const v = Reflect.get(target, prop, target) as unknown;
    return typeof v === 'function' ? v.bind(target) : v;
  },
}) as MarketDataProvider;

/** `t` executes at once in the API process; `w` only queues, as with a separate worker. Same database. */
let t: TestContext;
let w: TestContext;
let admin: Db;
beforeAll(async () => {
  t = await makeApp({ now, provider, env: { DATABASE_URL } });
  w = await makeApp({ now, provider, env: { DATABASE_URL, INTEL_PIPELINE_MODE: 'worker' } });
  admin = createPool(
    testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'integrity') }),
  );
}, 60_000);
beforeEach(() => {
  books.clear();
  gates.clear();
  setClock(FIXED_NOW);
});
afterAll(async () => {
  await t?.close();
  await w?.close();
  await admin?.end();
});

const lv = (price: string, quantity: string) => ({ price, quantity });
const setBook = (
  m: string,
  asks: BookLevel[],
  bids: BookLevel[] = [lv(dec(asks[0]!.price).minus('0.01').toFixed(), '1000')],
  snapshotId = `test:${randomUUID()}`,
) => {
  books.set(`${m}:yes`, { asks, bids, snapshotId });
  return snapshotId;
};
interface Trader {
  c: Client;
  queued: Client;
  userId: string;
}
const trader = async (): Promise<Trader> => {
  const { client: c, userId } = await registeredClient(t.app);
  const { policyId: _p, version: _v, ...policy } = (await c.get('/settings')).json().riskPolicy;
  await c.put('/settings/risk-policy', { ...policy, minFillRatio: '0.01' });
  const queued = new Client(w.app);
  queued.cookie = c.cookie;
  return { c, queued, userId };
};
const entryBody = (marketId: string, quantity = '10', extra: Record<string, unknown> = {}) =>
  probabilityEntry({
    marketId,
    quantity,
    limitPrice: '0.95',
    probability: {
      value: '0.98',
      source: 'USER_ESTIMATE',
      uncertaintyLow: '0.97',
      uncertaintyHigh: '0.99',
    },
    ...extra,
  });
const wait = (ms: number) => setClock(new Date(now().getTime() + ms));
const work = async () => {
  for (let i = 0; i < 50; i += 1) {
    const r = await runWorkerOnce(w.db, w.app.intel.handlers, now(), {
      limit: 50,
      concurrency: 4,
      kinds: ['EXECUTE_PAPER_ORDER'],
      clock: now,
    });
    if (r.claimed === 0) return;
  }
};
const ordersOf = (userId: string) =>
  count(admin, 'SELECT count(*) AS n FROM orders WHERE user_id = $1', [userId]);
const sum = async (view: 'taken_asks' | 'taken_bids', snapshotId: string) => {
  const { rows } = await admin.query<{ q: string }>(
    `SELECT COALESCE(SUM(quantity), 0) AS q FROM ${view} WHERE snapshot_id = $1`,
    [snapshotId],
  );
  return dec(rows[0]!.q).toFixed();
};
/** An open position of `quantity`. */
const holding = async (m: string, quantity = '10', x?: Trader) => {
  const a = x ?? (await trader());
  setBook(m, [lv('0.40', '1000')]);
  const r = await a.c.post('/paper/entries', entryBody(m, quantity));
  expect(r.statusCode, r.body).toBe(201);
  return { ...a, id: r.json().reportId as string };
};
/**
 * Two requests with the same body, the second overtaking the first: the first has passed the check for a
 * repetition and is waiting for the order book while the second runs to its end.
 */
const overtaken = async (m: string, send: () => Promise<Body>, meanwhile = () => {}) => {
  let open!: () => void;
  const reached = new Promise<void>((resolve) => {
    gates.set(m, { reached: resolve, open: new Promise((o) => (open = o)) });
  });
  const slow = send();
  await reached;
  const fast = await send();
  meanwhile();
  open();
  return [fast, await slow] as [Body, Body];
};
const same = (first: Body, again: Body) => {
  expect(again.statusCode, again.body).toBe(200);
  expect(again.json()).toEqual({ ...first.json(), replayed: true });
};

describe('a repeated request gets its first result', () => {
  it('an entry that is evaluated after its twin took the offers', async () => {
    const m = nextMarket();
    const a = await trader();
    const snapshot = setBook(m, [lv('0.40', '10')]);
    const body = entryBody(m);
    const [fast, slow] = await overtaken(m, () => a.c.post('/paper/entries', body));
    expect([fast.statusCode, fast.json().order.status]).toEqual([201, 'FILLED']);
    same(fast, slow);
    expect(await ordersOf(a.userId)).toBe(1);
    expect(await sum('taken_asks', snapshot)).toBe('10');
    // Nor does it leave a refusal behind that never applied to anything.
    const decisions = 'SELECT count(*) AS n FROM trade_decisions WHERE user_id = $1';
    expect(await count(admin, decisions, [a.userId])).toBe(1);
  });

  it.each([
    ['executed at once: the position is closed', 'c', null, 'CLOSED'],
    ['queued: the position is closing', 'queued', null, 'CLOSING'],
    ['a part, executed at once: the position is open again', 'c', '4', 'OPEN'],
  ] as const)('an exit, %s', async (_name, via, quantity, status) => {
    const m = nextMarket();
    const a = await holding(m);
    const snapshot = setBook(m, [lv('0.41', '10')], [lv('0.40', '10')]);
    const body = exitRequest({ quantity });
    const [fast, slow] = await overtaken(m, () => a[via].post(`/paper/reports/${a.id}/exit`, body));
    expect(fast.statusCode, fast.body).toBe(via === 'c' ? 201 : 202);
    expect(fast.json().reportStatus).toBe(status);
    same(fast, slow);
    expect(await ordersOf(a.userId)).toBe(2);
    expect(await sum('taken_bids', snapshot)).toBe(quantity ?? '10');
    await work();
  });

  it('an exit that has become inadmissible since: the book it reads is too old by now', async () => {
    const m = nextMarket();
    const a = await holding(m);
    setBook(m, [lv('0.41', '10')], [lv('0.40', '10')]);
    const body = exitRequest({ quantity: '4' });
    const [fast, slow] = await overtaken(
      m,
      () => a.c.post(`/paper/reports/${a.id}/exit`, body),
      () => wait(3_600_000),
    );
    expect(fast.statusCode, fast.body).toBe(201);
    same(fast, slow);
    const events = `SELECT count(*) AS n FROM trade_report_events
                     WHERE report_id = $1 AND event_type = 'TradeReportRiskEvent'`;
    expect(await count(admin, events, [a.id])).toBe(0);
  });

  it('an exit whose twin commits right after the check for a repetition', async () => {
    const m = nextMarket();
    const a = await holding(m);
    setBook(m, [lv('0.41', '10')], [lv('0.40', '10')]);
    const body = exitRequest();
    const first = await a.c.post(`/paper/reports/${a.id}/exit`, body);
    const spy = vi
      .spyOn(
        PaperTradingService.prototype as unknown as { findReplay: () => unknown },
        'findReplay',
      )
      .mockResolvedValueOnce(null);
    const again = await a.c.post(`/paper/reports/${a.id}/exit`, body);
    spy.mockRestore();
    same(first, again);
  });

  // A twin that has committed is found under the lock, not by running into its traces: that would write a
  // false alarm to the audit trail, and give the right answer only if one more look at the database works.
  it.each(['entry', 'exit'] as const)(
    'an overtaken %s is answered without a failure on the way',
    async (side) => {
      const m = nextMarket();
      const a = side === 'exit' ? await holding(m) : { ...(await trader()), id: '' };
      // Enough for both, so nothing but the key stands in the way of the second one.
      setBook(m, [lv('0.41', '100')], [lv('0.40', '100')]);
      const url = side === 'exit' ? `/paper/reports/${a.id}/exit` : '/paper/entries';
      const body = side === 'exit' ? exitRequest({ quantity: '4' }) : entryBody(m);
      const service = PaperTradingService.prototype as unknown as {
        findReplay: (...args: unknown[]) => Promise<unknown>;
      };
      const real = service.findReplay;
      const spy = vi.spyOn(service, 'findReplay');
      try {
        const [fast, slow] = await overtaken(
          m,
          () => a.c.post(url, body),
          () =>
            spy.mockImplementation(function (this: unknown, ...args) {
              // Under the lock it is given the transaction. Outside, the database is not reachable any more.
              return args[4] ? real.apply(this, args) : Promise.reject(new Error('unreachable'));
            }),
        );
        expect(fast.statusCode, fast.body).toBe(201);
        same(fast, slow);
      } finally {
        spy.mockRestore();
      }
      const alarms = `SELECT count(*) AS n FROM audit_events
                       WHERE subject_user_id = $1 AND action = 'trade.report_persistence_failed'`;
      expect(await count(admin, alarms, [a.userId])).toBe(0);
      expect(await ordersOf(a.userId)).toBe(side === 'exit' ? 2 : 1);
    },
  );

  // The answer alone does not show this: later checks find the first order too, but only after the venue was
  // asked again. Repeated requests must not use up its limits, wait for it, or lock anything.
  it.each(['at once', 'by a worker'])(
    'without asking the venue or writing anything, executed %s',
    async (how) => {
      const m = nextMarket();
      const a = await trader();
      const c = how === 'at once' ? a.c : a.queued;
      const written = async () => {
        const n: number[] = [];
        for (const table of ['trade_decisions', 'orders', 'order_events', 'market_snapshots'])
          n.push(await count(admin, `SELECT count(*) AS n FROM ${table}`));
        const locks = `SELECT xmin::text || ' ' || xmax::text AS v FROM portfolios WHERE user_id = $1`;
        return [n, (await admin.query(locks, [a.userId])).rows];
      };
      const repeat = async (url: string, body: unknown) => {
        const first = await c.post(url, body);
        expect([201, 202], first.body).toContain(first.statusCode);
        const before = [venueReads, await written()];
        for (let i = 0; i < 3; i += 1) same(first, await c.post(url, body));
        const other = { ...(body as object), limitPrice: '0.13' };
        expect((await c.post(url, other)).statusCode).toBe(409);
        expect([venueReads, await written()]).toEqual(before);
        await work();
        return first.json().reportId as string;
      };
      setBook(m, [lv('0.40', '10')]);
      const id = await repeat('/paper/entries', entryBody(m));
      setBook(m, [lv('0.41', '10')], [lv('0.40', '10')]);
      await repeat(`/paper/reports/${id}/exit`, exitRequest());
      expect(await ordersOf(a.userId)).toBe(2);
    },
  );

  it('while the venue is down', async () => {
    const m = nextMarket();
    const a = await trader();
    setBook(m, [lv('0.40', '10')]);
    const body = entryBody(m);
    const [fast, slow] = await overtaken(
      m,
      () => a.c.post('/paper/entries', body),
      () => gates.clear(),
    );
    same(fast, slow);
    books.set(`${m}:yes`, { asks: null as never });
    same(fast, await a.c.post('/paper/entries', body));
  });

  it('after a partial fill, and first queued and then executed', async () => {
    const m = nextMarket();
    const a = await trader();
    setBook(m, [lv('0.40', '3'), lv('0.41', '4')]);
    const body = entryBody(m);
    const first = await a.queued.post('/paper/entries', body);
    expect([first.statusCode, first.json().execution]).toEqual([202, 'QUEUED']);
    same(first, await a.queued.post('/paper/entries', body));
    await work();
    const done = (await a.c.post('/paper/entries', body)).json();
    expect(done).toEqual({
      ...first.json(),
      replayed: true,
      execution: 'COMPLETED',
      reportStatus: 'OPEN',
      order: {
        status: 'CANCELLED',
        filledQuantity: '7',
        averageFillPrice: '0.4057142857',
        cancelReason: 'IOC_REMAINDER_CANCELLED',
      },
    });
    expect(await ordersOf(a.userId)).toBe(1);
  });

  it('many at once on both sides: one order each, and no answer is an error', async () => {
    const m = nextMarket();
    const a = await trader();
    const asks = setBook(m, [lv('0.40', '10')]);
    const entry = entryBody(m);
    const entries = await Promise.all(
      Array.from({ length: 8 }, (_, i) => a[i % 2 ? 'c' : 'queued'].post('/paper/entries', entry)),
    );
    expect(entries.filter((r) => r.statusCode >= 300).map((r) => r.body)).toEqual([]);
    expect(new Set(entries.map((r) => r.json().orderId)).size).toBe(1);
    await work();
    const { reportId } = entries[0]!.json();
    const bids = setBook(m, [lv('0.41', '10')], [lv('0.40', '10')]);
    const exit = exitRequest();
    const exits = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        a[i % 2 ? 'c' : 'queued'].post(`/paper/reports/${reportId}/exit`, exit),
      ),
    );
    expect(exits.filter((r) => r.statusCode >= 300).map((r) => r.body)).toEqual([]);
    expect(new Set(exits.map((r) => r.json().orderId)).size).toBe(1);
    await work();
    expect([await sum('taken_asks', asks), await sum('taken_bids', bids)]).toEqual(['10', '10']);
    expect(await ordersOf(a.userId)).toBe(2);
  });

  it('a different request with the same key, or another exit while one runs, is still a conflict', async () => {
    const m = nextMarket();
    const a = await holding(m);
    setBook(m, [lv('0.41', '10')], [lv('0.40', '10')]);
    const body = exitRequest({ quantity: '4' });
    const url = `/paper/reports/${a.id}/exit`;
    expect((await a.queued.post(url, body)).statusCode).toBe(202);
    expect((await a.queued.post(url, { ...body, quantity: '5' })).statusCode).toBe(409);
    expect((await a.queued.post(url, exitRequest())).statusCode).toBe(409);
    await work();
    // The key of another user is not taken by this one.
    const b = await holding(nextMarket());
    const r = await b.c.post(`/paper/reports/${b.id}/exit`, body);
    expect([r.statusCode, r.json().replayed]).toEqual([201, false]);
  });

  it('a refused request made no order, so repeating it is a new attempt', async () => {
    const m = nextMarket();
    const [a, b] = [await trader(), await trader()];
    setBook(m, [lv('0.40', '10')]);
    await b.c.post('/paper/entries', entryBody(m));
    const body = entryBody(m);
    expect((await a.c.post('/paper/entries', body)).statusCode).toBe(422);
    setBook(m, [lv('0.40', '10')]);
    const r = await a.c.post('/paper/entries', body);
    expect([r.statusCode, r.json().order.status]).toEqual([201, 'FILLED']);
    expect(await ordersOf(a.userId)).toBe(1);
  });
});

describe('below the application', () => {
  const refused = { code: '23514' };
  const allocate = (table: string, orderId: string, snapshot: string, ...levels: BookLevel[]) =>
    w.db.query(
      `INSERT INTO ${table} (order_id, snapshot_id, price, quantity)
       SELECT $1, $2, * FROM unnest($3::numeric[], $4::numeric[])`,
      [orderId, snapshot, levels.map((l) => l.price), levels.map((l) => l.quantity)],
    );
  /** All or nothing for more than there is within the limit: authorized, and allocated nothing. */
  const emptyExit = async () => {
    const m = nextMarket();
    const a = await holding(m, '8');
    const snapshot = setBook(
      m,
      [lv('0.45', '9')],
      [lv('0.40', '3'), lv('0.39', '4'), lv('0.38', '50')],
    );
    const r = await a.queued.post(
      `/paper/reports/${a.id}/exit`,
      exitRequest({ limitPrice: '0.39', timeInForce: 'FOK' }),
    );
    expect(r.statusCode, r.body).toBe(202);
    return { a, m, snapshot, orderId: r.json().orderId as string };
  };
  const emptyEntry = async () => {
    const m = nextMarket();
    const a = await trader();
    const snapshot = setBook(m, [lv('0.40', '3'), lv('0.41', '4'), lv('0.42', '50')]);
    const r = await a.queued.post(
      '/paper/entries',
      entryBody(m, '8', { limitPrice: '0.41', timeInForce: 'FOK' }),
    );
    expect(r.statusCode, r.body).toBe(202);
    return { a, m, snapshot, orderId: r.json().orderId as string };
  };

  /** Another stored book, with the same levels on both sides; of the same outcome unless named. */
  const anotherBook = async (
    snapshot: string,
    levels: BookLevel[],
    of: { market_id?: string; outcome_id?: string } = {},
  ) => {
    const id = `test:${randomUUID()}`;
    await admin.query(
      `INSERT INTO market_snapshots SELECT (jsonb_populate_record(s, jsonb_build_object('snapshot_id', $2::text,
           'book', jsonb_set(jsonb_set(s.book, '{asks}', $3), '{bids}', $3)) || $4)).* FROM market_snapshots s WHERE snapshot_id = $1`,
      [snapshot, id, JSON.stringify(levels), JSON.stringify(of)],
    );
    return id;
  };

  it('no exit is given a bid below its limit', async () => {
    const { snapshot, orderId } = await emptyExit();
    await expect(
      allocate('exit_bid_allocations', orderId, snapshot, lv('0.38', '1')),
    ).rejects.toMatchObject(refused);
    await allocate('exit_bid_allocations', orderId, snapshot, lv('0.39', '1'));
    await work();
  });

  it.each(['exit', 'entry'] as const)('no %s is given more than it asked for', async (side) => {
    const x = side === 'exit' ? await emptyExit() : await emptyEntry();
    const table = side === 'exit' ? 'exit_bid_allocations' : 'entry_ask_allocations';
    const [best, next] = side === 'exit' ? ['0.40', '0.39'] : ['0.40', '0.41'];
    // 8 were asked for. A second book of the same outcome offers more than that.
    const deep = await anotherBook(x.snapshot, [lv(best!, '6'), lv(next!, '6')]);
    const give = (snapshot: string, ...l: BookLevel[]) =>
      allocate(table, x.orderId, snapshot, ...l);
    await expect(give(deep, lv(best!, '6'), lv(next!, '3'))).rejects.toMatchObject(refused);
    await give(deep, lv(best!, '6'));
    await expect(give(deep, lv(next!, '2.1'))).rejects.toMatchObject(refused);
    // And everything from one book: an order is executed on one snapshot.
    await expect(give(x.snapshot, lv(next!, '1'))).rejects.toMatchObject(refused);
    await give(deep, lv(next!, '2'));
    await work();
  });

  it.each(['exit', 'entry'] as const)(
    'no %s is given anything of another book, of the other side, or once it is finished',
    async (side) => {
      const x = side === 'exit' ? await emptyExit() : await emptyEntry();
      const tables = ['exit_bid_allocations', 'entry_ask_allocations'];
      const [own, others] = side === 'exit' ? tables : [...tables].reverse();
      // At the limit price: allowed on either side, so the price is not what is refused.
      const level = lv(side === 'exit' ? '0.39' : '0.41', '1');
      const other = nextMarket();
      await holding(other);
      for (const of of [{ outcome_id: 'no' }, { market_id: other }]) {
        const elsewhere = await anotherBook(x.snapshot, [level], of);
        await expect(allocate(own!, x.orderId, elsewhere, level)).rejects.toMatchObject(refused);
      }
      const both = await anotherBook(x.snapshot, [level]);
      await expect(allocate(others!, x.orderId, both, level)).rejects.toMatchObject(refused);

      await work();
      const done = 'SELECT status, filled_quantity AS filled FROM orders WHERE id = $1';
      const { rows } = await admin.query(done, [x.orderId]);
      expect(rows).toEqual([{ status: 'CANCELLED', filled: '0.0000000000' }]);
      await expect(allocate(own!, x.orderId, both, level)).rejects.toMatchObject(refused);
    },
  );

  it('two connections cannot give one order more than it asked for either', async () => {
    const { snapshot, orderId } = await emptyExit();
    const other = await anotherBook(snapshot, [lv('0.40', '6')]);
    const give = `INSERT INTO exit_bid_allocations (order_id, snapshot_id, price, quantity) VALUES ($1,$2,$3,$4)`;
    const [first, second] = [await t.db.connect(), await t.db.connect()];
    try {
      await first.query('BEGIN');
      await first.query(give, [orderId, snapshot, '0.39', '4']);
      // Another snapshot, so the lock of the first one does not hold it up: the order itself does.
      const late = second.query(give, [orderId, other, '0.40', '6']).then(
        () => 'given',
        (e: { code: string }) => e.code,
      );
      await new Promise((r) => setTimeout(r, 200));
      await first.query('COMMIT');
      expect(await late).toBe('23514');
    } finally {
      await first.query('ROLLBACK');
      first.release();
      second.release();
    }
    await work();
  });

  it('one user has one order per idempotency key, whoever writes it', async () => {
    const { a, orderId } = await emptyEntry();
    await work();
    const copy = (change: object) =>
      admin.query(
        `INSERT INTO orders SELECT (jsonb_populate_record(o, $2)).* FROM orders o WHERE id = $1`,
        [orderId, JSON.stringify({ id: randomUUID(), status: 'CREATED', ...change })],
      );
    await expect(copy({})).rejects.toMatchObject({
      code: '23505',
      constraint: 'orders_user_id_idempotency_key_key',
    });
    // The key is all that stands in its way.
    await copy({ idempotency_key: randomUUID() });
    await admin.query(
      `UPDATE orders SET status = 'FAILED' WHERE user_id = $1 AND status = 'CREATED'`,
      [a.userId],
    );
  });

  it('every order names the execution model it was authorized under, for good', async () => {
    const { a, orderId } = await emptyEntry();
    const { rows } = await admin.query(`SELECT * FROM orders WHERE id = $1`, [orderId]);
    expect(rows[0].fill_model_version).toBe(PAPER_FILL_MODEL_VERSION);
    const copy = (model: string | null) =>
      admin.query(
        `INSERT INTO orders SELECT (jsonb_populate_record(o, jsonb_build_object('id', $2::text,
             'idempotency_key', $3::text, 'fill_model_version', $4::text))).* FROM orders o WHERE id = $1`,
        [orderId, randomUUID(), randomUUID(), model],
      );
    await expect(copy(null)).rejects.toMatchObject(refused);
    await expect(copy('')).rejects.toMatchObject(refused);
    for (const db of [w.db, admin])
      await expect(
        db.query(`UPDATE orders SET fill_model_version = 'paper-book-walk-v1' WHERE id = $1`, [
          orderId,
        ]),
      ).rejects.toMatchObject({ code: expect.stringMatching(/42501|23001/) });
    expect(await ordersOf(a.userId)).toBe(1);
    await work();
  });

  it('a fill by another model than the order was authorized under is refused', async () => {
    const m = nextMarket();
    const a = await trader();
    setBook(m, [lv('0.40', '10')]);
    const { orderId, reportId } = (await a.queued.post('/paper/entries', entryBody(m))).json();
    const fill = (model: string) =>
      w.db.query(
        `INSERT INTO fills (order_id, report_id, user_id, sequence, side, price, quantity, liquidity, fees,
                            fee_total, simulated, fill_model_version, book_snapshot_id)
         SELECT $1, $2, $3, 1, 'BUY', price, quantity, 'TAKER', '[]', 0, true, $4, snapshot_id
           FROM entry_ask_allocations WHERE order_id = $1`,
        [orderId, reportId, a.userId, model],
      );
    await expect(fill('paper-book-walk-v1')).rejects.toMatchObject(refused);
    await work();
    const { rows } = await admin.query(
      'SELECT fill_model_version AS v FROM fills WHERE order_id = $1',
      [orderId],
    );
    expect(rows).toEqual([{ v: PAPER_FILL_MODEL_VERSION }]);
  });

  it.each(['entry', 'exit'] as const)(
    'an %s authorized under another model is not executed by this one',
    async (side) => {
      const m = nextMarket();
      const a = side === 'exit' ? await holding(m) : { ...(await trader()), id: '' };
      const snapshot = setBook(m, [lv('0.41', '10')], [lv('0.40', '10')]);
      const url = side === 'exit' ? `/paper/reports/${a.id}/exit` : '/paper/entries';
      const body = side === 'exit' ? exitRequest() : entryBody(m);
      const { orderId } = (await a.queued.post(url, body)).json();
      // Fixture only: as if the version running when it was authorized had been a different one.
      await admin.query('ALTER TABLE orders DISABLE TRIGGER USER');
      await admin.query(
        `UPDATE orders SET fill_model_version = 'paper-book-walk-v9' WHERE id = $1`,
        [orderId],
      );
      await admin.query('ALTER TABLE orders ENABLE TRIGGER USER');
      await work();
      const { rows } = await admin.query(
        'SELECT status, cancel_reason, filled_quantity::float FROM orders WHERE id = $1',
        [orderId],
      );
      expect(rows).toEqual([
        { status: 'EXPIRED', cancel_reason: 'EXECUTION_MODEL_CHANGED', filled_quantity: 0 },
      ]);
      expect(await sum(side === 'exit' ? 'taken_bids' : 'taken_asks', snapshot)).toBe('0');
    },
  );
});

describe('both sides, several users, portfolios and workers at once', () => {
  it.each(['entry', 'exit'] as const)(
    'eight users, two processes and one %s book that is already stored: each contract goes to one of them',
    async (side) => {
      const m = nextMarket();
      const users = await Promise.all(Array.from({ length: 9 }, trader));
      const open: Record<string, string> = {};
      for (const u of users) open[u.userId] = (await holding(m, '10', u)).id;
      const snapshot = setBook(m, [lv('0.41', '26')], [lv('0.40', '26')]);
      const send = (u: Trader, quantity: string, via: Client) =>
        side === 'entry'
          ? via.post('/paper/entries', entryBody(m, quantity))
          : via.post(`/paper/reports/${open[u.userId]}/exit`, exitRequest({ quantity }));
      // Whoever stores a new snapshot makes the others wait for that alone. So it is stored first.
      expect((await send(users[8]!, '1', users[8]!.c)).statusCode).toBe(201);
      // Each authorization is stopped after it has read what is left and before it commits. Three things keep
      // the others from reading the same 25 meanwhile, and each is enough: the lock on the snapshot, the sum
      // check of the database, and the row of the market, which every authorization updates first.
      const gate = await admin.connect();
      try {
        await gate.query('BEGIN');
        await gate.query('LOCK TABLE trade_decisions IN SHARE MODE');
        const sent = users.slice(0, 8).map((u, k) => send(u, '10', k % 2 ? u.c : u.queued));
        for (let i = 0; ; i += 1) {
          const waiting = await count(
            admin,
            `SELECT count(DISTINCT l.pid) AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid)
              WHERE NOT l.granted AND a.datname = current_database()`,
          );
          if (waiting >= 8) break;
          if (i > 200) throw new Error(`only ${waiting} of 8 came to wait`);
          await new Promise((r) => setTimeout(r, 20));
        }
        await gate.query('COMMIT');
        await Promise.all(sent);
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
      }
      await Promise.all([work(), work()]);
      const { rows } = await admin.query<{ user_id: string; q: string }>(
        `SELECT user_id, SUM(quantity)::text AS q FROM fills WHERE book_snapshot_id = $1 AND side = $2 GROUP BY 1`,
        [snapshot, side === 'entry' ? 'BUY' : 'SELL'],
      );
      expect(rows.map((x) => dec(x.q).toFixed()).sort()).toEqual(['1', '10', '10', '5']);
      expect(await sum(side === 'entry' ? 'taken_asks' : 'taken_bids', snapshot)).toBe('26');
    },
    60_000,
  );

  it('nothing is bought or sold twice, however requests repeat, workers die and orders expire', async () => {
    const users = await Promise.all([trader(), trader(), trader()]);
    let seed = 7;
    const r = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * n);
    };
    const seen = { entries: 0, exits: 0, repeated: 0, died: 0, expired: 0 };
    for (let round = 0; round < 10; round += 1) {
      setClock(FIXED_NOW);
      const m = nextMarket();
      const open: { u: Trader; id: string }[] = [];
      for (const u of users) open.push({ u, id: (await holding(m, '6', u)).id });
      const snapshot = setBook(
        m,
        [lv('0.40', String(3 + r(6))), lv('0.42', String(3 + r(6)))],
        [lv('0.39', String(2 + r(5))), lv('0.37', String(2 + r(5)))],
      );
      const wanted = [
        ...users.map((u) => ({ u, url: '/paper/entries', body: entryBody(m, String(3 + r(5))) })),
        ...open.map(({ u, id }) => ({
          u,
          url: `/paper/reports/${id}/exit`,
          body: exitRequest({ quantity: r(2) ? '6' : '3' }),
        })),
      ];
      const answers = await Promise.all(
        wanted.flatMap(({ u, url, body }) =>
          Array.from({ length: 1 + r(3) }, () => (r(2) ? u.c : u.queued).post(url, body)),
        ),
      );
      const done = answers.filter((a) => a.statusCode < 300).map((a) => a.json());
      seen.repeated += done.filter((d) => d.replayed).length;
      // Two requests never disagree about the same order, and an exit never conflicts with itself.
      expect(answers.filter((a) => ![200, 201, 202, 422].includes(a.statusCode))).toEqual([]);
      const queued = [
        ...new Set(done.filter((d) => d.execution === 'QUEUED').map((d) => d.orderId)),
      ];
      if (r(3)) {
        // One that is still waiting: "queued" is also the answer while another process executes the order.
        const { rows } = await admin.query<{ id: string }>(
          `SELECT id::text FROM jobs WHERE dedupe_key = ANY ($1) AND status = 'QUEUED' LIMIT 1`,
          [queued.map((id) => `paper-exec:${id}`)],
        );
        const ids = rows.map((x) => x.id);
        if (ids.length)
          seen.died += (
            await claimJobs(w.db, 'a-worker', 1, now(), { ids, leaseMs: 5_000 })
          ).length;
      }
      const expires = r(3) === 0;
      if (expires) seen.expired += 1;
      wait(expires ? 61_000 : 6_000);
      await Promise.all([
        work(),
        work(),
        // The reconciler goes by the database's clock. In these rounds it races with the workers.
        ...(expires
          ? [
              reconcileStaleOrders(w.db, {
                now: new Date(Date.now() + 1_000),
                authorizedTtlMs: 0,
                unknownTtlMs: 0,
              }),
            ]
          : []),
      ]);
      await work();
      const { rows: over } = await admin.query(
        `SELECT x.side, x.price FROM (
           SELECT side, price, SUM(quantity) AS q FROM fills WHERE book_snapshot_id = $1 GROUP BY 1, 2) x
          WHERE x.q > (SELECT SUM((l ->> 'quantity')::numeric) FROM market_snapshots s,
                              jsonb_array_elements(s.book -> CASE x.side WHEN 'BUY' THEN 'asks' ELSE 'bids' END) l
                        WHERE s.snapshot_id = $1 AND (l ->> 'price')::numeric = x.price)`,
        [snapshot],
      );
      expect(over, `round ${round}`).toEqual([]);
    }
    const { rows } = await admin.query<Record<string, number>>(
      `SELECT count(*) FILTER (WHERE side = 'BUY')::int AS entries, count(*) FILTER (WHERE side = 'SELL')::int AS exits,
              count(*) FILTER (WHERE status IN ('AUTHORIZED', 'SUBMITTING', 'UNKNOWN') OR reserved_amount <> 0)::int AS unfinished
         FROM orders WHERE user_id = ANY ($1)`,
      [users.map((u) => u.userId)],
    );
    Object.assign(seen, { entries: rows[0]!.entries, exits: rows[0]!.exits });
    expect(rows[0]!.unfinished).toBe(0);
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(1);
  }, 120_000);
});

describe('everything this file recorded', () => {
  it('orders, allocations, fills, positions and ledger agree on both sides', async () => {
    const none = async (sql: string) => expect((await admin.query(sql)).rows, sql).toEqual([]);
    await none(`SELECT o.id FROM orders o LEFT JOIN fills f ON f.order_id = o.id GROUP BY o.id
                 HAVING o.filled_quantity <> COALESCE(SUM(f.quantity), 0)`);
    await none(`SELECT o.id FROM orders o JOIN (SELECT * FROM exit_bid_allocations UNION ALL SELECT * FROM entry_ask_allocations) a
                    ON a.order_id = o.id GROUP BY o.id HAVING SUM(a.quantity) > o.quantity OR count(DISTINCT a.snapshot_id) > 1`);
    await none(`SELECT f.id FROM fills f JOIN orders o ON o.id = f.order_id
                 WHERE f.fill_model_version IS DISTINCT FROM o.fill_model_version OR f.side <> o.side OR f.user_id <> o.user_id
                    OR f.report_id <> o.report_id
                    OR CASE f.side WHEN 'BUY' THEN f.price > o.limit_price ELSE f.price < o.limit_price END`);
    await none(`SELECT x.* FROM (SELECT side, book_snapshot_id, price, SUM(quantity) AS q FROM fills GROUP BY 1, 2, 3) x
                 WHERE x.q > (SELECT SUM((l ->> 'quantity')::numeric) FROM market_snapshots s,
                                     jsonb_array_elements(s.book -> CASE x.side WHEN 'BUY' THEN 'asks' ELSE 'bids' END) l
                               WHERE s.snapshot_id = x.book_snapshot_id AND (l ->> 'price')::numeric = x.price)`);
    await none(`SELECT p.report_id FROM positions p
                  JOIN (SELECT report_id, SUM(CASE side WHEN 'BUY' THEN quantity ELSE -quantity END) AS q FROM fills GROUP BY 1) f USING (report_id)
                  JOIN (SELECT report_id, SUM(realized_pnl) AS realized, SUM(amount) AS cash FROM ledger_entries GROUP BY 1) l USING (report_id)
                 WHERE p.quantity <> f.q OR p.realized_pnl <> l.realized OR p.realized_pnl <> l.cash + p.cost_basis`);
    await none(`SELECT user_id, idempotency_key FROM orders GROUP BY 1, 2 HAVING count(*) > 1`);
  });
});
