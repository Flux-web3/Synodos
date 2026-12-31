import { describe, expect, it } from 'vitest';
import {
  dec,
  decidePaperExit,
  entryLossStop,
  evaluateRisk,
  evaluateValueOnBook,
  exitDepthRatio,
  noTradeThresholds,
  VALUE_STOP,
  walkBook,
  type BookLevel,
  type RiskInput,
} from '../src/index';
import { feeBps100, policy } from './fixtures';

const T0 = new Date('2026-12-23T04:40:00Z');
const tick = dec('0.01');
const cents = (n: number) => tick.times(n).toFixed();
const lv = (price: string, quantity = '1000'): BookLevel => ({ price, quantity });
const stopOf = (entry: string, tickSize = '0.01') => {
  const s = entryLossStop({
    averageEntryPrice: dec(entry),
    distance: dec(VALUE_STOP.distance),
    tickSize: dec(tickSize),
  });
  return s.price ? s.price.toFixed() : s.reason;
};
const monitor = (stop: string, bestBid: string | null) =>
  decidePaperExit({
    strategy: 'PROBABILITY_VALUE',
    signalState: 'ENTRY_TRIGGERED',
    killSwitch: false,
    plan: { exit: { targetPrice: '1' }, stop: { price: stop }, maxHoldSeconds: 86_400 },
    entryPrice: null,
    bestBid,
    openedAt: T0,
    now: T0,
  });
const evaluate = (
  outcomeId: 'yes' | 'no',
  asks: BookLevel[],
  bids: BookLevel[],
  p = { pYes: '0.6', low: '0.55', high: '0.65' },
  tickSize = '0.01',
) =>
  evaluateValueOnBook({
    estimate: {
      pYes: dec(p.pYes),
      low: dec(p.low),
      high: dec(p.high),
      method: 'm',
      experimental: true,
    },
    outcomeId,
    asks,
    bids,
    feeSchedule: feeBps100,
    secondsToResolution: 30 * 86_400,
    sampleSize: 288,
    params: {
      minEdgePerUnit: dec('0.02'),
      maxSpread: dec('0.05'),
      plannedQuantity: dec('10'),
      minFillRatio: dec('0.5'),
      minSecondsToResolution: 86_400,
      minSampleSize: 48,
      tickSize: dec(tickSize),
    },
  });

describe('stop of a probability signal', () => {
  it('is 0.10 below the average entry price, rounded down to a tick', () => {
    expect(['0.42', '0.425', '0.4299', '0.12', '0.11'].map((x) => stopOf(x))).toEqual([
      '0.32',
      '0.32',
      '0.32',
      '0.02',
      '0.01',
    ]);
    expect(stopOf('0.4235', '0.001')).toBe('0.323');
  });
  it('does not exist under one tick, and is never raised to one', () => {
    for (const x of ['0.1099', '0.10', '0.05', '0.01'])
      expect(stopOf(x), x).toBe('NO_ROOM_FOR_STOP');
    expect(stopOf('0.1009', '0.001')).toBe('NO_ROOM_FOR_STOP');
    expect(() =>
      entryLossStop({ averageEntryPrice: dec('0.5'), distance: dec('0'), tickSize: tick }),
    ).toThrow(RangeError);
  });
});

describe('a plan on one book', () => {
  // The SYNTHETIC books and estimates of the three plans that v1 gave a raised stop (medium universe).
  it.each([
    ['u-mock-u0486: stop 0.01 = bid 0.01', '0.01', '0.05', ['0.374047', '0.341575', '0.406414']],
    ['u-mock-u0042: stop 0.01, bid 0.05', '0.05', '0.07', ['0.666732', '0.627455', '0.706573']],
    ['u-mock-u0411: stop 0.01, bid 0.08', '0.08', '0.1', ['0.254991', '0.220261', '0.289205']],
  ])('the reported defect is no trade: %s', (name, bid, ask, [pYes, low, high]) => {
    // What v1 offered: in the first case the monitor sells at the price of the entry itself.
    expect(monitor('0.01', bid).exit).toBe(name.includes('u0486'));
    const e = evaluate('yes', [lv(ask)], [lv(bid)], { pYes: pYes!, low: low!, high: high! });
    expect(e.reasonCodes).toEqual(['NO_ROOM_FOR_STOP']);
    expect([e.ok, e.stopExitPrice]).toEqual([false, null]);
  });
  it.each(['yes', 'no'] as const)('%s: uses the bought token’s own book', (outcome) => {
    const at = (n: string) => (outcome === 'yes' ? n : dec(n).minus('0.2').toFixed());
    const e = evaluate(outcome, [lv(at('0.42'))], [lv(at('0.38'))]);
    expect([e.ok, e.stopExitPrice!.toFixed()]).toEqual([true, at('0.32')]);
    expect(monitor(e.stopExitPrice!.toFixed(), at('0.38')).exit).toBe(false);
  });
  it('starts at the depth-weighted price, not at the best ask', () => {
    const e = evaluate('yes', [lv('0.42', '5'), lv('0.44', '5')], [lv('0.38')]);
    expect(e.expectedAveragePrice!.toFixed()).toBe('0.43');
    expect(e.stopExitPrice!.toFixed()).toBe('0.33');
  });
  it('is refused without a bid, with too few buyers at the stop, or if a coarse tick eats the room', () => {
    expect(evaluate('yes', [lv('0.42')], []).reasonCodes).toContain('NO_BID_DEPTH');
    const thin = (n: string) =>
      evaluate('yes', [lv('0.42')], [lv('0.38', n), lv('0.31')]).reasonCodes;
    expect(thin('4.99')).toEqual(['INSUFFICIENT_EXIT_DEPTH']);
    expect(thin('5')).toEqual([]);
    // Tick 0.05: entry 0.45, stop 0.35. A bid of 0.35 is refused by the spread AND by the stop itself.
    const coarse = evaluate('yes', [lv('0.45')], [lv('0.35')], undefined, '0.05');
    expect(coarse.stopExitPrice!.toFixed()).toBe('0.35');
    expect(coarse.reasonCodes).toContain('STOP_BELOW_BID');
  });
  it('every book of up to 5 ticks spread: a tradable plan never starts at its stop', () => {
    let ok = 0;
    for (const outcome of ['yes', 'no'] as const)
      for (let ask = 2; ask <= 60; ask += 1)
        for (let spread = 0; spread <= 5; spread += 1)
          for (const deep of ['10', '5', '3']) {
            if (ask - spread < 1) continue;
            const asks = [lv(cents(ask), deep), lv(cents(ask + 2))];
            const bids = [lv(cents(ask - spread))];
            const e = evaluate(outcome, asks, bids);
            if (!e.ok) continue;
            ok += 1;
            const avg = walkBook(asks, 'BUY', dec('10'), dec(cents(ask + 2))).averagePrice!;
            const loss = avg.minus(e.stopExitPrice!);
            if (
              monitor(e.stopExitPrice!.toFixed(), bids[0]!.price).exit ||
              e.stopExitPrice!.lessThan(tick) ||
              loss.lessThan('0.10') ||
              !loss.lessThan('0.11')
            )
              throw new Error(`${outcome} ask ${ask} spread ${spread} depth ${deep}`);
          }
    expect(ok).toBeGreaterThan(500);
  });
  it('the monitor waits above the stop and sells at it, below it and after a gap', () => {
    for (const bid of ['0.38', '0.36', '0.33', null])
      expect(monitor('0.32', bid).exit, String(bid)).toBe(false);
    for (const bid of ['0.32', '0.31', '0.05'])
      expect(monitor('0.32', bid)).toMatchObject({ exit: true, reason: 'STOP_LOSS' });
  });
});

describe('entry check on the book the entry fills on', () => {
  const input = (
    a: { stop?: string | null; bid?: string | null; entry?: string | null; depth?: string } = {},
  ) => {
    const d = (x: string | null) => (x === null ? null : dec(x));
    const { stop = '0.32', bid = '0.38', entry = '0.42', depth = '1' } = a;
    return {
      mode: 'PAPER',
      engine: 'PROBABILITY',
      now: T0,
      market: {
        status: 'OPEN',
        instrumentFamily: 'BINARY_OUTCOME',
        closeTime: new Date(T0.getTime() + 30 * 86_400_000),
      },
      bookReceivedAt: T0,
      dataRights: { outcome: 'ALLOW', reasonCodes: [], policyVersion: 'v', policyId: 'p' },
      capability: { ok: true, violations: [] },
      feeScheduleKnown: true,
      evaluation: {
        requestedQuantity: dec('10'),
        expectedFillQuantity: dec('10'),
        expectedCost: dec('4.2'),
        maxLoss: dec('4.2'),
        spread: dec('0.04'),
        netEvPerFilledUnit: dec('0.1'),
      },
      exitPlan: {
        thesisInvalidation: 'x',
        takeProfit: null,
        stopLoss: d(stop),
        maxHoldSeconds: null,
        protection: {
          bestBid: d(bid),
          minStopDistance: tick,
          exitDepthRatio: dec(depth),
          lossToStop: { averageEntryPrice: d(entry), below: dec('0.11') },
        },
      },
      account: { availableCash: dec('1000'), marketExposure: dec('0'), realizedPnlToday: dec('0') },
    } as unknown as RiskInput;
  };
  const codes = (a?: Parameters<typeof input>[0]) => evaluateRisk(input(a), policy).reasonCodes;

  it('needs a bid one tick above the stop', () => {
    expect(codes()).toEqual([]);
    expect(codes({ bid: '0.33' })).toEqual([]);
    for (const bid of ['0.3299', '0.32', '0.31', null])
      expect(codes({ bid }), String(bid)).toEqual(['STOP_BELOW_BID']);
  });
  it('refuses an entry that could lose more to the frozen stop than planned; a cheaper one is fine', () => {
    expect(codes({ entry: '0.4299' })).toEqual([]);
    expect(codes({ entry: '0.36' })).toEqual([]);
    for (const entry of ['0.43', '0.6', null])
      expect(codes({ entry }), String(entry)).toEqual(['STOP_LOSS_WITHIN_PLAN']);
  });
  it('refuses thin bids and a plan without a stop', () => {
    expect(codes({ depth: '0.4999' })).toEqual(['EXIT_DEPTH_SUFFICIENT']);
    expect(codes({ depth: '0.5' })).toEqual([]);
    expect(codes({ stop: null })).toEqual(['STOP_BELOW_BID', 'STOP_LOSS_WITHIN_PLAN']);
  });
  it('lists all three limits with what was left of them', () => {
    const t = noTradeThresholds(input(), policy);
    const of = (code: string) => t.find((x) => x.code === code);
    expect(of('STOP_BELOW_BID')).toMatchObject({ actual: '0.06', margin: '0.05' });
    expect(of('EXIT_DEPTH_SUFFICIENT')).toMatchObject({ actual: '1', margin: '0.5' });
    expect(of('STOP_LOSS_WITHIN_PLAN')).toMatchObject({
      actual: '0.1',
      comparison: 'BELOW',
      threshold: '0.11',
      margin: '0.01',
    });
  });
});

describe('buyers shared by several positions', () => {
  it('two positions are not each promised the same bids', () => {
    const bids = [lv('0.38', '8'), lv('0.31', '100')];
    const ratio = (q: string) => exitDepthRatio(bids, dec(q), dec('0.32')).toFixed();
    expect([ratio('10'), ratio('20')]).toEqual(['0.8', '0.4']);
  });
});
