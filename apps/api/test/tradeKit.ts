import { randomUUID } from 'node:crypto';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import { runWorkerOnce } from '../src/intel/jobs';
import { createIntelUniverse } from '../src/intel/universe';
import { appendResolutionEvent } from '../src/loop/resolution';
import { TEST_DATABASE_URL, isolatedUrl, testConfig, type ISOLATED_DATABASES } from './env';
import { FIXED_NOW, exitRequest, probabilityEntry, type Client, type TestContext } from './helpers';

/** Shared by the portfolio and history tests: real trades, exits, settlements and corrections. */
let clock = FIXED_NOW;
export const now = () => clock;
/** For one test file: call it before the first use of anything below. */
export const setClock = (at: Date) => (clock = at);
export const universe = createIntelUniverse('medium');
let markets: string[] | null = null;
/** The markets that `nextMarket` hands out. A test may resolve them; nothing else may count on them being open. */
export const openMarkets = () =>
  universe.seeds.mock
    .filter(
      (m) =>
        m.id.startsWith('u-mock-') &&
        m.status === 'OPEN' &&
        m.baseYesTicks >= 30 &&
        m.baseYesTicks <= 70 &&
        m.halfSpreadTicks <= 2 &&
        (m.depthScale ?? 1) === 1 &&
        !m.quoteLagMs &&
        Date.parse(m.closeTime) > now().getTime() + 7 * 86_400_000,
    )
    .map((m) => m.id);
export const nextMarket = () => {
  markets ??= openMarkets();
  const m = markets.shift();
  if (!m) throw new Error('no unused market left');
  return m;
};

/** Market data whose book or fee schedule can be made to fail per market, or per `market:outcome`. */
export type Fault =
  | 'ERROR'
  | 'HANG'
  | 'NO_BIDS'
  | 'NO_ASKS'
  | 'THIN'
  | 'STALE'
  | 'FUTURE'
  | 'WRONG_BOOK'
  | 'MALFORMED'
  | 'FEES_UNKNOWN';
export const faults = new Map<string, Fault>();
export const inner = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
export const provider = new Proxy(inner, {
  get(target, prop) {
    if (prop === 'getOrderBook')
      return async (m: string, o: string) => {
        const f = faults.get(`${m}:${o}`) ?? faults.get(m);
        if (f === 'ERROR') throw new Error('venue down');
        if (f === 'HANG') return new Promise(() => undefined);
        const book = await target.getOrderBook(m, o);
        if (f === 'NO_BIDS') return { ...book, bids: [] };
        if (f === 'NO_ASKS') return { ...book, asks: [] };
        if (f === 'WRONG_BOOK') return { ...book, outcomeId: 'someone-else' };
        if (f === 'MALFORMED') return { ...book, asks: [{ price: 'NaN', quantity: '1' }] };
        // A different book is a different snapshot: what was sold on the real one is not taken from it.
        if (f === 'THIN')
          return {
            ...book,
            snapshotId: `${book.snapshotId}:thin`,
            bids: [{ price: book.bids[0]!.price, quantity: '1' }],
          };
        const shift = f === 'STALE' ? -30_001 : f === 'FUTURE' ? 1 : 0;
        const receivedAt = new Date(now().getTime() + shift).toISOString();
        return shift ? { ...book, provenance: { ...book.provenance, receivedAt } } : book;
      };
    if (prop === 'getFeeSchedule')
      return async (m: string) => {
        const s = await target.getFeeSchedule(m);
        return faults.get(m) === 'FEES_UNKNOWN' ? { ...s, status: 'UNKNOWN' } : s;
      };
    const v = Reflect.get(target, prop, target) as unknown;
    return typeof v === 'function' ? v.bind(target) : v;
  },
}) as MarketDataProvider;

export const settle = async (t: TestContext) => {
  for (let i = 0; i < 50; i += 1) {
    const r = await runWorkerOnce(t.db, t.app.intel.handlers, now(), {
      limit: 50,
      kinds: ['SETTLE_MARKET'],
      clock: now,
    });
    if (r.claimed === 0) return;
  }
};
export async function resolve(
  t: TestContext,
  marketId: string,
  status: 'RESOLVED' | 'VOID' | 'DISPUTED',
  outcomeId: string | null,
  supersedes: string | null = null,
) {
  const { event } = await appendResolutionEvent(
    t.db,
    {
      marketId,
      status,
      outcomeId,
      source: 'SYNTHETIC_FIXTURE',
      evidenceRef: `test-fixture:${marketId}`,
      supersedesEventId: supersedes,
      dedupeKey: `test:${randomUUID()}`,
      recordedBy: 'test',
      resolvedAt: now(),
    },
    now(),
  );
  return event.event_id;
}
export const buy = async (c: Client, marketId: string, extra: Record<string, unknown> = {}) => {
  const r = await c.post(
    '/paper/entries',
    probabilityEntry({
      marketId,
      quantity: '10',
      limitPrice: '0.95',
      probability: {
        value: '0.98',
        source: 'USER_ESTIMATE',
        uncertaintyLow: '0.97',
        uncertaintyHigh: '0.99',
      },
      ...extra,
    }),
  );
  if (r.statusCode !== 201) throw new Error(`entry failed: ${r.body}`);
  return r.json().reportId as string;
};
export const exit = async (c: Client, reportId: string, quantity: string | null = null) => {
  const r = await c.post(`/paper/reports/${reportId}/exit`, exitRequest({ quantity }));
  if (r.json().order?.status !== 'FILLED') throw new Error(`exit failed: ${r.body}`);
};

/** A runtime pool that runs `hook` once, after the first query of the next database snapshot. */
export function pausingDb(name: (typeof ISOLATED_DATABASES)[number]) {
  let atFirstRead: (() => Promise<void>) | null = null;
  const pool = createPool(testConfig({ DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, name) }));
  const db = new Proxy(pool, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target) as unknown;
      if (prop !== 'connect') return typeof v === 'function' ? v.bind(target) : v;
      return async () => {
        const client = await target.connect();
        const original = client.query;
        const query = original.bind(client);
        // The connection goes back to the pool: without this, later requests would run the hook too.
        const release = client.release.bind(client);
        client.release = (err) => {
          client.query = original;
          release(err);
        };
        let inSnapshot = false;
        client.query = (async (...args: Parameters<typeof query>) => {
          const r = await query(...args);
          const sql = String(args[0]);
          if (sql.includes('REPEATABLE READ')) inSnapshot = true;
          else if (inSnapshot && atFirstRead) {
            const hook = atFirstRead;
            atFirstRead = null;
            await hook();
          }
          return r;
        }) as typeof client.query;
        return client;
      };
    },
  }) as Db;
  return {
    db,
    pauseOnce: (hook: () => Promise<void>) => (atFirstRead = hook),
    end: () => pool.end(),
  };
}
