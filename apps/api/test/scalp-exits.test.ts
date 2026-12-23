import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dec, type OrderBookSnapshot, type SignalVenueActionPlan } from '@synodos/domain';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import { monitorPaperExits } from '../src/intel/signalPaper';
import { createIntelUniverse } from '../src/intel/universe';
import { DEFAULT_PAPER_ASSUMPTIONS, PaperExecutionEngine } from '../src/trading/execution';
import { PaperTradingService } from '../src/trading/paperService';
import { TradeReportRepository } from '../src/trading/repository';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  count,
  exitRequest,
  makeApp,
  probabilityEntry,
  registeredClient,
  type Client,
  type TestContext,
} from './helpers';
import { buy, now, resolve, setClock, settle } from './tradeKit';

/**
 * Signal scalps from signal to exit: the stop is not already reached when a position opens, and a report
 * explains an exit with the position's own venue and recorded prices. The clock and universe are those of
 * the 23 December review, so the same 15 scalps are offered (packages/domain/test/data).
 */
type Json = Record<string, unknown>;
type Body = any;
const START = new Date('2026-12-23T05:00:08.223Z');
setClock(START);
const minutes = (n: number) => setClock(new Date(now().getTime() + n * 60_000));
const captured = JSON.parse(
  readFileSync(
    new URL('../../../packages/domain/test/data/scalp-stop-defect.json', import.meta.url),
    'utf8',
  ),
) as { scenarios: { at: string; marketId: string; outcomeId: string; v1: { stop: string } }[] };

const universe = createIntelUniverse('small');
const synthetic = createSyntheticMarketData({ now, universeSeeds: universe.seeds });
/** Replaces the book of one `market:outcome`. */
const books = new Map<string, (b: OrderBookSnapshot) => OrderBookSnapshot>();
const provider = new Proxy(synthetic, {
  get(target, prop) {
    if (prop === 'getOrderBook')
      return async (m: string, o: string) => {
        const book = await target.getOrderBook(m, o);
        return books.get(`${m}:${o}`)?.(book) ?? book;
      };
    const v = Reflect.get(target, prop, target) as unknown;
    return typeof v === 'function' ? v.bind(target) : v;
  },
}) as MarketDataProvider;

let t: TestContext;
let admin: Db;
let trading: PaperTradingService;
interface Offer {
  signal_id: string;
  action_id: string;
  plan: SignalVenueActionPlan;
  content: Body;
  state: string;
}
const offers = async (): Promise<Offer[]> =>
  (
    await admin.query<Offer>(
      `SELECT a.signal_id, a.action_id, a.plan, v.content, s.state
         FROM signal_venue_actions a
         JOIN signals s ON s.signal_id = a.signal_id AND s.current_version = a.version
         JOIN signal_versions v ON v.signal_id = a.signal_id AND v.version = a.version
        WHERE s.strategy = 'PRICE_SCALP' AND a.status = 'ACTIONABLE'
        ORDER BY v.content->>'generatedAt', a.plan#>>'{listing,marketId}'`,
    )
  ).rows;
const trader = async () => {
  const { client } = await registeredClient(t.app);
  const {
    policyId: _p,
    version: _v,
    ...policy
  } = (await client.get('/settings')).json().riskPolicy;
  const r = await client.put('/settings/risk-policy', { ...policy, scalpEntriesEnabled: true });
  expect(r.statusCode, r.body).toBe(200);
  return client;
};
const enter = (c: Client, o: Offer) =>
  c.post(`/signals/${o.signal_id}/actions/${o.action_id}/paper-entry`, {
    idempotencyKey: randomUUID(),
  });
const opened = async (c: Client, o: Offer, asOffered = false): Promise<string> => {
  if (asOffered) setBook(o, [lv(bidOf(o))], o.plan.entry.bestAskAtGeneration!);
  const r = await enter(c, o);
  expect(r.statusCode, r.body).toBe(201);
  return r.json().reportId;
};
const report = async (c: Client, id: string): Promise<Body> => {
  const r = await c.get(`/reports/${id}`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};
const monitor = () =>
  monitorPaperExits({ db: t.db, trading, provider, providerTimeoutMs: 500, now });
const keyOf = (o: Offer) => `${o.plan.listing.marketId}:${o.plan.listing.outcomeId}`;
const lv = (price: string, quantity = '1000') => ({ price, quantity });
const setBook = (o: Offer, bids: { price: string; quantity: string }[], ask?: string) => {
  // A different book is a different snapshot; the stored one is found by its id.
  const snapshotId = `test:${randomUUID()}`;
  books.set(keyOf(o), (b) => ({
    ...b,
    bids,
    asks: ask ? [lv(ask)] : b.asks,
    snapshotId,
  }));
};
const lower = (price: string, by: string) => dec(price).minus(by).toFixed();
const exitFacts = (r: Body): string[] =>
  r.postTrade.analysis.filter((f: string) => /^(Exit on|Settled on|Settlement on)/.test(f));

const all: Offer[] = [];
/** Offers still open for entry after the first test; entered on the book they were made on. */
let ready: Offer[];
const bidOf = (o: Offer) => o.plan.exit.bestBidAtGeneration!;
beforeAll(async () => {
  t = await makeApp({
    now,
    provider,
    universe,
    env: { DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, 'scalp'), INTEL_UNIVERSE: 'small' },
  });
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
  admin = createPool(testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'scalp') }));
}, 60_000);
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

describe('the stop when a position opens', () => {
  it('the 15 scalps of the review open, and the monitor leaves all of them alone', async () => {
    const seen = new Set<string>();
    const positions: { c: Client; id: string; offer: Offer }[] = [];
    for (let i = 0; i < 5; i += 1) {
      if (i) minutes(1);
      await t.app.intel.runNow();
      for (const offer of await offers()) {
        if (seen.has(offer.action_id)) continue;
        seen.add(offer.action_id);
        all.push(offer);
        const c = await trader();
        // A signal that has already told its holders to leave takes no new position.
        if (offer.state !== 'ENTRY_TRIGGERED') {
          const r = await enter(c, offer);
          expect(r.statusCode, r.body).toBe(409);
          expect(r.json().error.details.reasonCodes).toEqual([`SIGNAL_${offer.state}`]);
          continue;
        }
        const id = await opened(c, offer);
        // Same clock, so the same book as the entry: this is what used to sell at once.
        const m = await monitor();
        expect(m.errors).toEqual([]);
        expect(m.exited.filter((x) => x.reportId === id)).toEqual([]);
        positions.push({ c, id, offer });
      }
    }
    // 12 can be entered; the other three signals had already turned. Their plans are checked below too.
    expect(positions).toHaveLength(12);
    const name = (at: string, m: string, o: string) => `${at} ${m} ${o}`;
    expect(
      all
        .map((o) => name(o.content.generatedAt, o.plan.listing.marketId, o.plan.listing.outcomeId))
        .sort(),
    ).toEqual(captured.scenarios.map((s) => name(s.at, s.marketId, s.outcomeId)).sort());
    for (const o of all) expect(o.plan.stop.price).toBe(lower(bidOf(o), '0.02'));
    for (const { c, id, offer } of positions) {
      const pre = (await report(c, id)).preTrade;
      const bid = pre.liquidity.bestBid as string;
      expect(pre.conditions.stopLossPrice).toBe(offer.plan.stop.price);
      expect(dec(bid).minus(pre.conditions.stopLossPrice).greaterThanOrEqualTo('0.02')).toBe(true);
      expect(pre.versions.strategy).toMatch(/price-scalp/);
      expect(pre.signal.signalContent.strategyVersion).toBe('price-scalp-momentum-v2');
    }
    ready = (await offers()).filter((o) => o.state === 'ENTRY_TRIGGERED');
    expect(ready.length).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('an entry is refused, and nothing is ordered, when the bid has moved to the stop or is too thin', async () => {
    const o = ready[0]!;
    const c = await trader();
    const orders = () => count(admin, 'SELECT count(*) AS n FROM orders');
    const before = await orders();
    const bid = bidOf(o);
    const refused = async (code: string) => {
      const r = await enter(c, o);
      expect(r.statusCode, r.body).toBe(422);
      expect(r.json().error.details.reasonCodes).toContain(code);
    };
    for (const by of ['0.01', '0.02', '0.03']) {
      setBook(o, [lv(lower(bid, by))], lower(o.plan.entry.bestAskAtGeneration!, by));
      await refused('STOP_BELOW_BID');
    }
    setBook(o, []);
    await refused('STOP_BELOW_BID');
    setBook(o, [lv(bid, '4'), lv(lower(bid, '0.05'))]);
    await refused('EXIT_DEPTH_SUFFICIENT');
    books.clear();
    expect(await orders()).toBe(before);
    await opened(c, o, true); // the original book is accepted again
  });

  it('a manual scalp needs one tick below the bid, a signal scalp the two of its strategy', async () => {
    const o = ready[0]!;
    const c = await trader();
    const stop = o.plan.stop.price!;
    const manual = (bid: string) => {
      setBook(o, [lv(bid)], o.plan.entry.bestAskAtGeneration!);
      return c.post(
        '/paper/entries',
        probabilityEntry({
          engine: 'SCALP',
          tradeType: 'SCALP_MOMENTUM',
          marketId: o.plan.listing.marketId,
          outcomeId: o.plan.listing.outcomeId,
          quantity: '10',
          limitPrice: o.plan.entry.limitPrice,
          probability: null,
          scalp: {
            targetExitPrice: o.plan.exit.targetPrice,
            stopExitPrice: stop,
            maxHoldSeconds: 1800,
            assumedTargetProbability: null,
            finalOutcomeProbability: null,
            signalDescription: 'the same levels, chosen by a user',
          },
        }),
      );
    };
    const reached = await manual(stop);
    expect([reached.statusCode, reached.json().error.details.reasonCodes]).toEqual([
      422,
      ['STOP_BELOW_BID'],
    ]);
    // The same stop, one tick under the same bid: the signal's plan has lost half of its distance.
    const bid = dec(stop).plus('0.01').toFixed();
    const signal = await trader();
    setBook(o, [lv(bid)], o.plan.entry.bestAskAtGeneration!);
    const r = await enter(signal, o);
    expect([r.statusCode, r.json().error.details.reasonCodes]).toEqual([422, ['STOP_BELOW_BID']]);
    const ok = await manual(bid);
    expect(ok.statusCode, ok.body).toBe(201);
    // Nothing monitors a manual stop: only its owner sells.
    setBook(o, [lv(lower(stop, '0.01'))]);
    const { exited } = await monitor();
    expect(exited.map((x) => x.reportId)).not.toContain(ok.json().reportId);
    books.clear();
  });
});

describe('sellers shared with other users', () => {
  it('one scalp signal, three users: its offers are bought once, at the price of the plan', async () => {
    const o = ready[0]!;
    const quantity = Number(o.plan.liquidity.plannedQuantity);
    const users = await Promise.all([trader(), trader(), trader()]);
    setBook(o, [lv(bidOf(o))]);
    const key = keyOf(o);
    const change = books.get(key)!;
    const ask = o.plan.entry.bestAskAtGeneration!;
    books.set(key, (b) => ({ ...change(b), asks: [lv(ask, String(quantity * 1.6))] }));
    const answers = await Promise.all(users.map((c) => enter(c, o)));
    const filled = answers.map((r) => Number(r.json().order?.filledQuantity ?? 0));
    expect(filled.sort((a, b) => b - a)).toEqual([quantity, quantity * 0.6, 0]);
    const refused = answers.find((r) => r.statusCode === 422)!;
    expect(refused.json().error.details.reasonCodes).toContain('DEPTH_SUFFICIENT');
    books.clear();
  });
});

describe('leaving a position', () => {
  it('ignores a wider spread and a one-tick dip, sells two ticks down, and says so', async () => {
    const o = ready[0]!;
    const c = await trader();
    const id = await opened(c, o, true);
    const mine = async () => (await monitor()).exited.filter((x) => x.reportId === id);
    const bid = bidOf(o);
    const stop = lower(bid, '0.02');
    setBook(o, [lv(bid)], '0.99');
    expect(await mine()).toEqual([]);
    setBook(o, [lv(lower(bid, '0.01'))], '0.99');
    expect(await mine()).toEqual([]);
    setBook(o, []);
    expect(await mine()).toEqual([]);
    expect(exitFacts(await report(c, id))).toEqual([]);
    setBook(o, [lv(stop)]);
    expect(await mine()).toEqual([{ reportId: id, reason: 'STOP_LOSS', status: 'CLOSED' }]);
    books.clear();
    const r = await report(c, id);
    expect(exitFacts(r)).toEqual([
      `Exit on ${o.plan.listing.venueId} (STOP_LOSS): sold 10 of 10 at an average of ${stop}; planned stop ${stop}.`,
    ]);
    const request = r.timeline.find((e: Json) => e.event_type === 'TradeReportExitRequested');
    expect(request.payload.note).toBe(
      `Automated paper exit on ${o.plan.listing.venueId} by the signal exit monitor: bid ${stop} ≤ stop ${stop}`,
    );
  });

  it('a gap through the stop reports the price obtained, not the price planned', async () => {
    const o = ready[0]!;
    const c = await trader();
    const id = await opened(c, o, true);
    const stop = o.plan.stop.price!;
    const gap = lower(stop, '0.04');
    setBook(o, [lv(gap)]);
    await monitor();
    books.clear();
    expect(exitFacts(await report(c, id))).toEqual([
      `Exit on ${o.plan.listing.venueId} (STOP_LOSS): sold 10 of 10 at an average of ${gap}; planned stop ${stop}.`,
    ]);
  });

  it('partial exits are listed one by one, each with its own quantity and price', async () => {
    const o = ready[0]!;
    const c = await trader();
    const id = await opened(c, o, true);
    const target = o.plan.exit.targetPrice!;
    const higher = dec(target).plus('0.01').toFixed();
    setBook(o, [lv(target, '4')]);
    expect((await monitor()).exited).toContainEqual({
      reportId: id,
      reason: 'TAKE_PROFIT',
      status: 'OPEN',
    });
    const line = (sold: string, of: string, at: string, reason: string, plan: string) =>
      `Exit on ${o.plan.listing.venueId} (${reason}): sold ${sold} of ${of} at an average of ${at}${plan}.`;
    const first = line('4', '10', target, 'TAKE_PROFIT', `; planned target ${target}`);
    expect(exitFacts(await report(c, id))).toEqual([first]);
    setBook(o, [lv(higher)]);
    const by = await c.post(`/paper/reports/${id}/exit`, exitRequest({ quantity: null }));
    expect(by.statusCode, by.body).toBeLessThan(300);
    books.clear();
    const r = await report(c, id);
    expect(r.report.status).toBe('CLOSED');
    expect(exitFacts(r)).toEqual([first, line('6', '6', higher, 'USER_ACTION', '')]);
  });

  it('a settlement and its correction are explained with the venue and the payout of each', async () => {
    const o = ready[0]!;
    const c = await trader();
    const id = await opened(c, o, true);
    const { marketId, outcomeId, venueId } = o.plan.listing;
    const lost = outcomeId === 'yes' ? 'no' : 'yes';
    const first = await resolve(t, marketId, 'RESOLVED', outcomeId);
    await settle(t);
    const won = `Settled on ${venueId} as WON: simulated payout 10.`;
    expect(exitFacts(await report(c, id))).toEqual([won]);
    await resolve(t, marketId, 'RESOLVED', lost, first);
    await settle(t);
    const r = await report(c, id);
    expect(exitFacts(r)).toEqual([
      won,
      `Settlement on ${venueId} corrected to LOST: simulated payout now 0, adjustment -10.`,
    ]);
    expect(r.postTrade.settlement.correctionsRealizedPnl).toBe('-10');
  });
});

describe('the words belong to the venue of the position', () => {
  it('a position on another venue than the signal’s anchor shows its own venue and levels', async () => {
    const o = all.find((x) => /on mock_alt/.test(x.content.entry[0].text))!;
    expect(o.plan.listing.venueId).toBe('mock');
    const { rows } = await admin.query<{ id: string; user_id: string; snapshot: Body }>(
      `SELECT r.id, v.snapshot FROM signal_paper_links l JOIN trade_reports r ON r.id = l.report_id
         JOIN trade_report_versions v ON v.report_id = r.id WHERE l.action_id = $1`,
      [o.action_id],
    );
    expect(rows).toHaveLength(1);
    const s = rows[0]!.snapshot;
    const { entry, exit, stop } = s.conditions;
    expect(entry).toContain(`Buy YES on mock at or below ${o.plan.entry.limitPrice}`);
    expect(exit).toContain(`the mock bid reaches ${o.plan.exit.targetPrice}`);
    expect(stop).toContain(`the mock bid falls to ${o.plan.stop.price}`);
    // The anchor's words stay in the frozen signal; nothing written for the position repeats them.
    expect(JSON.stringify([s.conditions, s.rationale])).not.toContain('mock_alt');
    // The venues really differ, so repeating the anchor's levels would have been wrong.
    expect(o.content.exit[0].value).not.toBe(o.plan.exit.targetPrice);
  });

  it('every scalp position is described with the venue and prices of its own plan', async () => {
    const { rows } = await admin.query<{ snapshot: Body; plan: SignalVenueActionPlan }>(
      `SELECT v.snapshot, a.plan FROM signal_paper_links l
         JOIN signal_venue_actions a ON a.action_id = l.action_id
         JOIN trade_report_versions v ON v.report_id = l.report_id`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(17);
    for (const { snapshot: s, plan } of rows) {
      expect(s.market.venue).toBe(plan.listing.venueId);
      const venues = [...JSON.stringify(s.conditions).matchAll(/(?:on|the) (mock\w*)/g)];
      expect(venues.length).toBeGreaterThanOrEqual(3);
      for (const v of venues) expect(v[1]).toBe(plan.listing.venueId);
      expect(s.conditions.stop).toContain(` ${plan.stop.price}`);
      expect(s.conditions.exit).toContain(` ${plan.exit.targetPrice}`);
    }
  });

  it('a probability report gets none of these lines', async () => {
    const { client } = await registeredClient(t.app);
    const m = universe.seeds.mock.find(
      (x) =>
        x.status === 'OPEN' &&
        x.baseYesTicks > 30 &&
        x.baseYesTicks < 70 &&
        x.halfSpreadTicks <= 1 &&
        !x.quoteLagMs,
    )!;
    const id = await buy(client, m.id);
    const r = await client.post(`/paper/reports/${id}/exit`, exitRequest());
    expect(r.statusCode, r.body).toBeLessThan(300);
    expect(exitFacts(await report(client, id))).toEqual([]);
  });
});
