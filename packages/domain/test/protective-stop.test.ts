import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  dec,
  decidePaperExit,
  DEFAULT_SCALP_PARAMS,
  evaluateRisk,
  evaluateScalpOnBook,
  exitDepthRatio,
  noTradeThresholds,
  protectiveStop,
  scalpConditions,
  type BookLevel,
  type FeeSchedule,
  type RiskInput,
} from '../src/index';
import { feeBps100, policy } from './fixtures';

/** v1 measured the stop from the ask, so with a two-tick spread it was the bid itself. */
const tick = dec('0.01');
const D = DEFAULT_SCALP_PARAMS.stopTicks;
const at = (ticks: number) => tick.times(ticks).toFixed();
const stopOf = (bid: string | null, ask: string | null, distanceTicks = D) =>
  protectiveStop({
    bestBid: bid === null ? null : dec(bid),
    bestAsk: ask === null ? null : dec(ask),
    tickSize: tick,
    distanceTicks,
  });
const T0 = new Date('2026-12-23T05:00:00Z');
const monitor = (stop: string, target: string, bestBid: string | null, minutes = 0) =>
  decidePaperExit({
    strategy: 'PRICE_SCALP',
    signalState: 'ENTRY_TRIGGERED',
    killSwitch: false,
    plan: { exit: { targetPrice: target }, stop: { price: stop }, maxHoldSeconds: 1800 },
    entryPrice: null,
    bestBid,
    openedAt: T0,
    now: new Date(T0.getTime() + minutes * 60_000),
  });

describe('protective stop of a long position', () => {
  it('is two ticks below the bid, whatever the spread (original defect: ask − 2 ticks = bid)', () => {
    expect(stopOf('0.45', '0.47').price!.toFixed()).toBe('0.43');
    for (const ask of ['0.46', '0.47', '0.55', '0.99', null])
      expect(stopOf('0.45', ask).price!.toFixed()).toBe('0.43');
  });
  it('uses the lower side of a locked or crossed book', () => {
    expect(stopOf('0.45', '0.45').price!.toFixed()).toBe('0.43');
    expect(stopOf('0.47', '0.45').price!.toFixed()).toBe('0.43');
  });
  it('gives no stop, never a clamped one, when there is no room above zero', () => {
    expect(stopOf('0.03', '0.05')).toMatchObject({ reason: null });
    expect(stopOf('0.03', '0.05').price!.toFixed()).toBe('0.01');
    for (const bid of ['0.02', '0.01'])
      expect(stopOf(bid, '0.04')).toEqual({ price: null, reason: 'NO_ROOM_FOR_STOP' });
  });
  it('gives no stop without a bid', () => {
    expect(stopOf(null, '0.47')).toEqual({ price: null, reason: 'NO_BID_DEPTH' });
  });
  it('rounds an off-tick price down, so the distance is never shorter than asked for', () => {
    expect(stopOf('0.4599', '0.47').price!.toFixed()).toBe('0.43');
    expect(
      protectiveStop({
        bestBid: dec('0.4512'),
        bestAsk: null,
        tickSize: dec('0.005'),
        distanceTicks: 2,
      }).price!.toFixed(),
    ).toBe('0.44');
  });
  it('refuses a distance that protects nothing', () => {
    for (const d of [0, -1, 1.5]) expect(() => stopOf('0.45', '0.47', d)).toThrow(RangeError);
  });
  it('is never reached at entry and is below every possible fill, for every bid and ask', () => {
    for (let bid = 1; bid <= 98; bid += 1)
      for (let ask = 1; ask <= 99; ask += 1) {
        const r = stopOf(at(bid), at(ask));
        const lower = Math.min(bid, ask);
        if (lower < D + 1) {
          expect(r.reason).toBe('NO_ROOM_FOR_STOP');
          continue;
        }
        const stop = r.price!;
        if (
          !dec(at(bid)).minus(stop).greaterThanOrEqualTo(tick.times(D)) ||
          !stop.lessThan(at(ask)) ||
          !stop.greaterThanOrEqualTo(tick) ||
          monitor(stop.toFixed(), '1', at(bid)).exit
        )
          throw new Error(`bid ${at(bid)} ask ${at(ask)} stop ${stop.toFixed()}`);
      }
  });
  it('reacts to the bid only: one tick down holds, two ticks down sells, a wider ask does nothing', () => {
    const stop = stopOf('0.45', '0.47').price!.toFixed();
    expect(monitor(stop, '0.5', '0.45').exit).toBe(false);
    expect(monitor(stop, '0.5', '0.44').exit).toBe(false);
    expect(monitor(stop, '0.5', '0.43')).toMatchObject({ exit: true, reason: 'STOP_LOSS' });
    expect(monitor(stop, '0.5', '0.30')).toMatchObject({ exit: true, reason: 'STOP_LOSS' });
    expect(monitor(stop, '0.5', null).exit).toBe(false); // nobody to sell to
  });
});

describe('what the bids can absorb at the stop', () => {
  const bids: BookLevel[] = [
    { price: '0.45', quantity: '3' },
    { price: '0.43', quantity: '2' },
    { price: '0.42', quantity: '100' },
  ];
  it('counts bids at or above the stop only', () => {
    expect(exitDepthRatio(bids, dec('10'), dec('0.43')).toFixed()).toBe('0.5');
    expect(exitDepthRatio(bids, dec('10'), dec('0.44')).toFixed()).toBe('0.3');
    expect(exitDepthRatio(bids, dec('4'), dec('0.43')).toFixed()).toBe('1');
    expect(exitDepthRatio([], dec('10'), dec('0.43')).toFixed()).toBe('0');
    expect(exitDepthRatio(bids, dec('0'), dec('0.43')).toFixed()).toBe('0');
  });
});

const params = { ...DEFAULT_SCALP_PARAMS, plannedQuantity: dec('10'), tickSize: tick };
type Side = { asks: BookLevel[]; bids: BookLevel[] };
const lv = (price: string, quantity = '1000') => ({ price, quantity });
const other: Side = { asks: [lv('0.6')], bids: [lv('0.4')] };
/** Rising YES mids buy YES; falling YES mids buy NO, on the NO token's own book. */
const evaluate = (outcome: 'yes' | 'no', book: Side, feeSchedule: FeeSchedule = feeBps100) =>
  evaluateScalpOnBook({
    yesHistory: Array.from({ length: 11 }, (_, i) => {
      const mid = 40 + (outcome === 'yes' ? i : -i);
      return {
        timestamp: new Date(T0.getTime() + i * 60_000).toISOString(),
        bestBid: at(mid - 1),
        bestAsk: at(mid + 1),
        lastTrade: null,
      };
    }),
    outcomeBooks: outcome === 'yes' ? { yes: book, no: other } : { yes: other, no: book },
    feeSchedule,
    secondsToResolution: 86_400,
    params,
  });

describe.each(['yes', 'no'] as const)('scalp evaluation, buying %s', (outcome) => {
  it('sets the stop from the bought token’s own bid', () => {
    const e = evaluate(outcome, { asks: [lv('0.47')], bids: [lv('0.45')] });
    expect(e.reasonCodes).toEqual([]);
    expect([e.outcomeId, e.ok, e.stopExitPrice!.toFixed(), e.targetExitPrice!.toFixed()]).toEqual([
      outcome,
      true,
      '0.43',
      '0.5',
    ]);
    // The planned loss is the one an exit at the stop really makes: spread + 2 ticks + fees.
    expect(e.netAtStop!.lessThan(dec('-0.4'))).toBe(true);
  });
  it('refuses a missing bid, a bid too low for a stop, a wide spread and thin exit depth', () => {
    const codes = (asks: BookLevel[], bids: BookLevel[]) => {
      const e = evaluate(outcome, { asks, bids });
      expect(e.ok).toBe(false);
      return e;
    };
    const none = codes([lv('0.47')], []);
    expect(none.reasonCodes).toEqual(['SPREAD_TOO_WIDE', 'NO_BID_DEPTH']);
    expect(none.stopExitPrice).toBeNull();
    const low = codes([lv('0.04')], [lv('0.02')]);
    expect(low.reasonCodes).toEqual(['NO_ROOM_FOR_STOP']);
    expect(low.stopExitPrice).toBeNull();
    const wide = codes([lv('0.5')], [lv('0.45')]);
    expect(wide.reasonCodes).toEqual(['SPREAD_TOO_WIDE']);
    expect(wide.stopExitPrice!.toFixed()).toBe('0.43');
    expect(codes([lv('0.47')], [lv('0.45', '4'), lv('0.42')]).reasonCodes).toEqual([
      'INSUFFICIENT_EXIT_DEPTH',
    ]);
    expect(evaluate(outcome, { asks: [lv('0.47')], bids: [lv('0.45', '5')] }).ok).toBe(true);
  });
});

describe('entry check on the book the entry fills on', () => {
  const now = T0;
  const input = (stop: string, bid: string | null, min = '0.02', depth: string | null = '1') =>
    ({
      mode: 'PAPER',
      engine: 'SCALP',
      now,
      market: {
        status: 'OPEN',
        instrumentFamily: 'BINARY_OUTCOME',
        closeTime: new Date(now.getTime() + 30 * 86_400_000),
      },
      bookReceivedAt: now,
      dataRights: { outcome: 'ALLOW', reasonCodes: [], policyVersion: 'v', policyId: 'p' },
      capability: { ok: true, violations: [] },
      feeScheduleKnown: true,
      evaluation: {
        requestedQuantity: dec('10'),
        expectedFillQuantity: dec('10'),
        expectedCost: dec('5'),
        maxLoss: dec('5'),
        spread: dec('0.02'),
        netEvPerFilledUnit: null,
      },
      exitPlan: {
        thesisInvalidation: 'x',
        takeProfit: dec('0.5'),
        stopLoss: dec(stop),
        maxHoldSeconds: 1800,
        protection: {
          bestBid: bid === null ? null : dec(bid),
          minStopDistance: dec(min),
          exitDepthRatio: depth === null ? null : dec(depth),
        },
      },
      account: { availableCash: dec('1000'), marketExposure: dec('0'), realizedPnlToday: dec('0') },
    }) as unknown as RiskInput;
  const p = { ...policy, scalpEntriesEnabled: true };
  const codes = (i: RiskInput) => evaluateRisk(i, p).reasonCodes;

  it('accepts the full distance and refuses anything less, equal or above the bid', () => {
    expect(codes(input('0.43', '0.45'))).toEqual([]);
    for (const stop of ['0.44', '0.45', '0.46'])
      expect(codes(input(stop, '0.45'))).toEqual(['STOP_BELOW_BID']);
    // A manual stop needs one tick.
    expect(codes(input('0.44', '0.45', '0.01', null))).toEqual([]);
    expect(codes(input('0.45', '0.45', '0.01', null))).toEqual(['STOP_BELOW_BID']);
  });
  it('fails closed without a bid, without the data, or with a zero distance', () => {
    expect(codes(input('0.43', null))).toContain('STOP_BELOW_BID');
    expect(codes(input('0.45', '0.45', '0'))).toEqual(['STOP_BELOW_BID']);
    const i = input('0.43', '0.45');
    delete i.exitPlan.protection;
    expect(codes(i)).toEqual(['STOP_BELOW_BID']);
  });
  it('refuses thin exit depth, and both limits are listed with what was left', () => {
    expect(codes(input('0.43', '0.45', '0.02', '0.4999'))).toEqual(['EXIT_DEPTH_SUFFICIENT']);
    expect(codes(input('0.43', '0.45', '0.02', '0.5'))).toEqual([]);
    const t = noTradeThresholds(input('0.42', '0.45', '0.02', '0.8'), p);
    const of = (code: string) => t.find((x) => x.code === code);
    expect(of('STOP_BELOW_BID')).toMatchObject({
      actual: '0.03',
      threshold: '0.02',
      margin: '0.01',
    });
    expect(of('EXIT_DEPTH_SUFFICIENT')).toMatchObject({ actual: '0.8', threshold: '0.5' });
  });
  it('adds nothing to a probability trade without a monitored stop', () => {
    const i = { ...input('0.45', '0.45'), engine: 'PROBABILITY' as const };
    delete i.exitPlan.protection;
    const seen = evaluateRisk(i, p).checks.map((c) => c.code);
    expect(seen).not.toContain('STOP_BELOW_BID');
    expect(seen).not.toContain('EXIT_DEPTH_SUFFICIENT');
    expect(noTradeThresholds(i, p).map((x) => x.code)).not.toContain('STOP_BELOW_BID');
  });
});

describe('words of a scalp plan', () => {
  it('name the venue and levels they are given, and nothing for a level that is missing', () => {
    const w = scalpConditions({
      venueId: 'mock',
      outcomeId: 'yes',
      entryLimit: '0.16',
      targetPrice: '0.18',
      stopPrice: '0.11',
      momentumTicks: '3',
      maxHoldSeconds: 1800,
      reversalTicks: 2,
    });
    expect(w.entry[0]!.text).toMatch(/^Buy YES on mock at or below 0\.16 /);
    expect(w.exit.map((x) => x.text)).toEqual([
      'Take profit when the mock bid reaches 0.18',
      'Exit after 30 minutes whatever the price',
    ]);
    expect(w.invalidation[0]!.text).toBe('Stop when the mock bid falls to 0.11');
    const none = scalpConditions({
      venueId: 'mock',
      outcomeId: 'yes',
      entryLimit: null,
      targetPrice: null,
      stopPrice: null,
      momentumTicks: null,
      maxHoldSeconds: 1800,
      reversalTicks: 2,
    });
    expect(none).toEqual({ entry: [], exit: [], invalidation: [] });
  });
});

interface Scenario {
  at: string;
  marketId: string;
  outcomeId: 'yes' | 'no';
  secondsToClose: number;
  v1: { stop: string; target: string; limit: string };
  yes: Side;
  no: Side;
  history: [string, string | null, string | null][];
  laterBids: (string | null)[];
}
const captured = JSON.parse(
  readFileSync(new URL('./data/scalp-stop-defect.json', import.meta.url), 'utf8'),
) as { feeSchedule: FeeSchedule; scenarios: Scenario[] };

describe('the 15 scalps of the 23 December review (SYNTHETIC)', () => {
  it('are 15, and every one had reached its stop when it was offered', () => {
    expect(captured.scenarios).toHaveLength(15);
    for (const s of captured.scenarios)
      expect(monitor(s.v1.stop, s.v1.target, s[s.outcomeId].bids[0]!.price)).toMatchObject({
        exit: true,
        reason: 'STOP_LOSS',
      });
  });
  it.each(captured.scenarios.map((s) => [`${s.marketId} ${s.at}`, s] as const))('%s', (_n, s) => {
    const e = evaluateScalpOnBook({
      yesHistory: s.history.map(([timestamp, bestBid, bestAsk]) => ({
        timestamp,
        bestBid,
        bestAsk,
        lastTrade: null,
      })),
      outcomeBooks: { yes: s.yes, no: s.no },
      feeSchedule: captured.feeSchedule,
      secondsToResolution: s.secondsToClose,
      params,
    });
    const bid = dec(s[s.outcomeId].bids[0]!.price);
    // Still the same trade: only the stop changed.
    expect([e.ok, e.outcomeId]).toEqual([true, s.outcomeId]);
    expect(e.entryLimit!.toFixed()).toBe(s.v1.limit);
    expect(e.targetExitPrice!.toFixed()).toBe(s.v1.target);
    const stop = e.stopExitPrice!;
    expect(stop.toFixed()).toBe(bid.minus('0.02').toFixed());
    const m = (b: string | null, minutes = 0) => monitor(stop.toFixed(), s.v1.target, b, minutes);
    expect(m(bid.toFixed()).exit).toBe(false);
    expect(m(bid.minus('0.01').toFixed()).exit).toBe(false);
    expect(m(bid.minus('0.02').toFixed()).reason).toBe('STOP_LOSS');
    // On the bids that followed, it is left only at a level it really reached, or on time.
    const i = s.laterBids.findIndex((b, k) => m(b, k + 1).exit);
    const last = m(s.laterBids[i]!, i + 1);
    const b = dec(s.laterBids[i]!);
    if (last.reason === 'STOP_LOSS') expect(b.lessThanOrEqualTo(stop)).toBe(true);
    else if (last.reason === 'TAKE_PROFIT') expect(b.greaterThanOrEqualTo(s.v1.target)).toBe(true);
    else expect(last.reason).toBe('TIME_EXIT');
  });
});
