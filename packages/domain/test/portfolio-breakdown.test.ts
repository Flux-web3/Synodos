import { describe, expect, it } from 'vitest';
import {
  applyFill,
  computePortfolio,
  dec,
  EMPTY_POSITION,
  markToExecutableBid,
  PortfolioInvariantError,
  settle,
  toDecimalString,
  tradeResult,
  valueSharedPositions,
  ZERO,
  type Decimal,
  type FeeSchedule,
  type FigureSet,
  type PortfolioInput,
  type PositionState,
  type PositionValuation,
  type ReportFacts,
} from '../src';
import { feeBps100, noFees } from './fixtures';

type OneArgs = [
  PositionState,
  { bids: { price: string; quantity: string }[]; receivedAt: string },
  FeeSchedule,
  { now: Date; maxQuoteAgeMs: number },
];
/** One position alone in its outcome. */
const valueOne = (pos: OneArgs[0], quote: OneArgs[1], fees: OneArgs[2], ctx: OneArgs[3]) =>
  valueSharedPositions([{ id: 'x', quantity: pos.quantity }], quote, fees, ctx).get('x')!;

const NOW = new Date('2026-11-22T12:00:00Z');
const RECEIVED = '2026-11-22T11:59:50Z';

/** mulberry32: a fixed seed makes every generated portfolio reproducible. */
function rng(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
}

const [V1, V3] = ['paper-book-walk-v1', 'paper-book-walk-v3'] as const;
const facts = (o: Partial<ReportFacts> & { reportId: string }): ReportFacts => ({
  status: 'OPEN',
  venueId: 'v1',
  marketId: 'm1',
  marketLabel: 'Market 1',
  strategyId: 's1',
  strategyVersion: '1',
  executionModel: 'paper-book-walk-v3',
  ledgerAmount: ZERO,
  ledgerRealized: ZERO,
  ledgerFees: ZERO,
  corrections: ZERO,
  position: null,
  ...o,
});
const open = (id: string, cost: string, o: Partial<ReportFacts> = {}) =>
  facts({
    reportId: id,
    ledgerAmount: dec(cost).negated(),
    position: { quantity: dec('10'), costBasis: dec(cost), realizedPnl: ZERO, feesPaid: ZERO },
    ...o,
  });
const priced = (v: string, partial = false): PositionValuation => ({
  kind: 'PRICED',
  saleValue: dec(v),
  partial,
});
const noPrice: PositionValuation = { kind: 'UNAVAILABLE', reason: 'PRICE_UNAVAILABLE' };

function input(
  reports: ReportFacts[],
  valuations: Record<string, PositionValuation> = {},
  startingCash = '10000',
): PortfolioInput {
  const add = (f: (r: ReportFacts) => Decimal) => reports.reduce((a, r) => a.plus(f(r)), ZERO);
  return {
    startingCash: dec(startingCash),
    ledger: {
      cash: dec(startingCash).plus(add((r) => r.ledgerAmount)),
      realized: add((r) => r.ledgerRealized),
      fees: add((r) => r.ledgerFees),
    },
    unattributed: { rows: 0, amount: ZERO, realized: ZERO, fees: ZERO },
    reports,
    valuations: new Map(Object.entries(valuations)),
  };
}

describe('computePortfolio: definitions', () => {
  it('net = realized + unrealized; fees are reported but never subtracted again', () => {
    const b = applyFill(EMPTY_POSITION, {
      side: 'BUY',
      price: dec('0.40'),
      quantity: dec('100'),
      fees: dec('0.40'),
    });
    const s = applyFill(b.position, {
      side: 'SELL',
      price: dec('0.50'),
      quantity: dec('40'),
      fees: dec('0.20'),
    });
    const r = facts({
      reportId: 'r',
      ledgerAmount: b.cashDelta.plus(s.cashDelta),
      ledgerRealized: s.realizedPnlDelta,
      ledgerFees: s.position.feesPaid,
      position: s.position,
    });
    const { totals } = computePortfolio(input([r], { r: priced('30') }));
    expect(toDecimalString(totals.realized)).toBe('3.64');
    expect(toDecimalString(totals.openCostBasis)).toBe('24.24');
    expect(toDecimalString(totals.unrealized!)).toBe('5.76');
    expect(toDecimalString(totals.net!)).toBe('9.4');
    expect(toDecimalString(totals.fees)).toBe('0.6');
  });

  it('a void after a partial exit refunds the rest of the cost: net is only what the exit realized', () => {
    const b = applyFill(EMPTY_POSITION, {
      side: 'BUY',
      price: dec('0.40'),
      quantity: dec('100'),
      fees: dec('0.40'),
    });
    const s = applyFill(b.position, {
      side: 'SELL',
      price: dec('0.50'),
      quantity: dec('40'),
      fees: dec('0.20'),
    });
    const refund = s.position.costBasis;
    const r = facts({
      reportId: 'r',
      status: 'SETTLED',
      ledgerAmount: b.cashDelta.plus(s.cashDelta).plus(refund),
      ledgerRealized: s.realizedPnlDelta,
      ledgerFees: s.position.feesPaid,
      position: { ...s.position, quantity: ZERO, costBasis: ZERO },
    });
    const { totals } = computePortfolio(input([r]));
    expect(toDecimalString(totals.net!)).toBe('3.64');
    expect(toDecimalString(totals.fees)).toBe('0.6');
  });

  it('a settlement correction is inside realized P&L and also shown separately', () => {
    const r = facts({
      reportId: 'r',
      status: 'SETTLED',
      ledgerAmount: dec('-4'),
      ledgerRealized: dec('-4'),
      corrections: dec('-10'),
      position: { quantity: ZERO, costBasis: ZERO, realizedPnl: dec('6'), feesPaid: ZERO },
    });
    const { totals } = computePortfolio(input([r]));
    expect(toDecimalString(totals.realized)).toBe('-4');
    expect(toDecimalString(totals.corrections)).toBe('-10');
  });

  it('with no open position unrealized is exactly zero, not unavailable', () => {
    const { totals, venue } = computePortfolio(input([]));
    expect(totals.unrealized!.isZero()).toBe(true);
    expect(venue).toEqual([]);
  });
});

describe('computePortfolio: missing and partial prices', () => {
  const reports = [
    open('a', '4', { venueId: 'v1', marketId: 'm1' }),
    open('b', '5', { venueId: 'v2', marketId: 'm2', strategyVersion: '2' }),
  ];
  it('one missing price makes its groups and the portfolio unavailable, and no other group', () => {
    const p = computePortfolio(input(reports, { a: priced('6'), b: noPrice }));
    expect(p.totals.unrealized).toBeNull();
    expect(p.totals.net).toBeNull();
    expect(p.totals.unpriced).toBe(1);
    expect(p.totals.openPositions).toBe(2);
    const v = Object.fromEntries(p.venue.map((g) => [g.key, g]));
    expect(toDecimalString(v.v1!.unrealized!)).toBe('2');
    expect(v.v2!.unrealized).toBeNull();
    expect(p.strategy[0]!.unrealized).toBeNull();
    expect(p.strategy[0]!.versions.map((x) => x.unrealized === null)).toEqual([false, true]);
    // Independent of prices.
    expect(toDecimalString(p.totals.openCostBasis)).toBe('9');
  });
  it('an open position without any valuation is missing, never zero', () => {
    expect(computePortfolio(input(reports, { a: priced('6') })).totals.unrealized).toBeNull();
  });
  it('a partial valuation is counted at every level that contains it', () => {
    const p = computePortfolio(input(reports, { a: priced('1', true), b: priced('5') }));
    expect(toDecimalString(p.totals.unrealized!)).toBe('-3');
    expect(p.totals.partiallyPriced).toBe(1);
    expect(p.venue.map((g) => g.partiallyPriced)).toEqual([1, 0]);
  });
});

describe('one position', () => {
  const pos = { quantity: dec('10'), costBasis: dec('4'), realizedPnl: ZERO, feesPaid: ZERO };
  const quote = (bids: { price: string; quantity: string }[], receivedAt = RECEIVED) => ({
    bids,
    receivedAt,
  });
  const ctx = { now: NOW, maxQuoteAgeMs: 30_000 };
  const bids = [{ price: '0.50', quantity: '10' }];

  it('prices a fully sellable position', () => {
    expect(valueOne(pos, quote(bids), noFees, ctx)).toMatchObject({
      kind: 'PRICED',
      partial: false,
    });
  });
  it('thin bids: the unsold part is worth zero and the valuation is partial', () => {
    const v = valueOne(pos, quote([{ price: '0.50', quantity: '4' }]), noFees, ctx);
    expect(v).toMatchObject({ kind: 'PRICED', partial: true });
    expect(v.kind === 'PRICED' && toDecimalString(v.saleValue)).toBe('2');
  });
  it.each([
    ['no bids', quote([]), noFees, 'NO_BIDS'],
    ['a stale price', quote(bids, '2026-11-22T11:59:29.999Z'), noFees, 'PRICE_STALE'],
    ['a price from the future', quote(bids, '2026-11-22T12:00:00.001Z'), noFees, 'PRICE_STALE'],
    ['an unreadable time', quote(bids, 'nonsense'), noFees, 'PRICE_STALE'],
    [
      'an unknown fee schedule',
      quote(bids),
      { ...noFees, status: 'UNKNOWN' as const },
      'FEES_UNKNOWN',
    ],
  ])('%s makes the price unavailable', (_n, q, fees, reason) => {
    expect(valueOne(pos, q, fees, ctx)).toEqual({ kind: 'UNAVAILABLE', reason });
  });
  it('accepts a price exactly at the age limit', () => {
    expect(valueOne(pos, quote(bids, '2026-11-22T11:59:30Z'), noFees, ctx).kind).toBe('PRICED');
  });
  it('rounds a sale value once to the accounting scale, so sums stay exact', () => {
    const m = markToExecutableBid(
      { ...pos, quantity: dec('0.3333333333') },
      [{ price: '0.3333333333', quantity: '1' }],
      noFees,
    );
    expect(m.liquidationValue.toFixed()).toBe('0.1111111111');
  });
});

describe('positions in the same outcome share one order book', () => {
  const ctx = { now: NOW, maxQuoteAgeMs: 30_000 };
  const quote = (...levels: [string, string][]) => ({
    bids: levels.map(([price, quantity]) => ({ price, quantity })),
    receivedAt: RECEIVED,
  });
  const p = (id: string, q: string) => ({ id, quantity: dec(q) });
  const sale = (v: PositionValuation | undefined) => {
    if (v?.kind !== 'PRICED') throw new Error('expected a price');
    return v.saleValue;
  };
  const strings = (m: ReadonlyMap<string, PositionValuation>) =>
    Object.fromEntries(
      [...m]
        .map(([k, v]) => [
          k,
          `${sale(v).toFixed()}${v.kind === 'PRICED' && v.partial ? ' partial' : ''}`,
        ])
        .sort(),
    );

  it('the reported defect: 10 bids are not sold twice', () => {
    const m = valueSharedPositions(
      [p('a', '10'), p('b', '10')],
      quote(['0.50', '10']),
      noFees,
      ctx,
    );
    expect(strings(m)).toEqual({ a: '2.5 partial', b: '2.5 partial' });
  });

  it('every position gets the same average price, not the best level for whoever comes first', () => {
    const m = valueSharedPositions(
      [p('a', '10'), p('b', '30')],
      quote(['0.60', '10'], ['0.40', '30']),
      noFees,
      ctx,
    );
    // 6 + 12 = 18 for 40 contracts, 0.45 each.
    expect(strings(m)).toEqual({ a: '4.5', b: '13.5' });
  });

  it('charges exit fees on the shared sale once', () => {
    const m = valueSharedPositions(
      [p('a', '10'), p('b', '30')],
      quote(['0.50', '40']),
      feeBps100,
      ctx,
    );
    // 20 − 0.20
    expect(strings(m)).toEqual({ a: '4.95', b: '14.85' });
  });

  it('an indivisible amount is split exactly; the last unit goes by remainder, then by id', () => {
    const three = [p('c', '1'), p('a', '1'), p('b', '1')];
    expect(strings(valueSharedPositions(three, quote(['1', '1']), noFees, ctx))).toEqual({
      a: '0.3333333334 partial',
      b: '0.3333333333 partial',
      c: '0.3333333333 partial',
    });
    const uneven = [p('a', '1'), p('b', '2')];
    expect(strings(valueSharedPositions(uneven, quote(['1', '1']), noFees, ctx))).toEqual({
      a: '0.3333333333 partial',
      b: '0.6666666667 partial',
    });
  });

  it.each([
    ['no bids', quote(), noFees, 'NO_BIDS'],
    [
      'stale',
      { ...quote(['0.5', '1']), receivedAt: '2026-11-22T11:59:29Z' },
      noFees,
      'PRICE_STALE',
    ],
    [
      'unknown fees',
      quote(['0.5', '1']),
      { ...noFees, status: 'UNKNOWN' as const },
      'FEES_UNKNOWN',
    ],
  ])('%s: every position in the outcome is unavailable', (_n, q, fees, reason) => {
    const m = valueSharedPositions([p('a', '1'), p('b', '2')], q, fees, ctx);
    expect([...m.values()]).toEqual([
      { kind: 'UNAVAILABLE', reason },
      { kind: 'UNAVAILABLE', reason },
    ]);
  });

  it('fees above the proceeds are split exactly too', () => {
    const perContract: FeeSchedule = {
      ...feeBps100,
      components: [
        {
          type: 'VENUE_TAKER',
          appliesTo: 'TAKER',
          model: { kind: 'PER_CONTRACT', amount: '0.02' },
          rounding: { dp: 2, mode: 'UP' },
        },
      ],
    };
    const m = valueSharedPositions(
      [p('a', '1'), p('b', '2')],
      quote(['0.01', '2']),
      perContract,
      ctx,
    );
    expect(strings(m)).toEqual({ a: '-0.0066666667 partial', b: '-0.0133333333 partial' });
  });

  it('refuses a duplicate id and a position without quantity', () => {
    expect(() =>
      valueSharedPositions([p('a', '1'), p('a', '1')], quote(['1', '1']), noFees, ctx),
    ).toThrow();
    expect(() => valueSharedPositions([p('a', '0')], quote(['1', '1']), noFees, ctx)).toThrow();
  });

  it('property: 2,000 books; the parts equal ONE sale of the combined quantity, in any order', () => {
    const seen = { short: 0, exact: 0, deep: 0 };
    for (let seed = 1; seed <= 2000; seed += 1) {
      const r = rng(seed);
      const positions = Array.from({ length: 2 + r(7) }, (_, k) =>
        p(
          `p${k}`,
          r(2) ? String(1 + r(400)) : `${r(50)}.${String(1 + r(999_999_999)).padStart(10, '0')}`,
        ),
      );
      const levels: [string, string][] = [];
      for (let price = 9000 - r(3000), k = 0, n = 1 + r(5); k < n; k += 1, price -= 1 + r(900))
        levels.push([`0.${String(price).padStart(4, '0')}`, String(1 + r(300))]);
      const total = positions.reduce((a, x) => a.plus(x.quantity), ZERO);
      const depth = levels.reduce((a, [, q]) => a.plus(dec(q)), ZERO);
      seen[depth.lessThan(total) ? 'short' : depth.equals(total) ? 'exact' : 'deep'] += 1;
      const q = quote(...levels);
      const m = valueSharedPositions(positions, q, feeBps100, ctx);
      const whole = markToExecutableBid({ ...EMPTY_POSITION, quantity: total }, q.bids, feeBps100);
      const parts = [...m.values()].map(sale).reduce((a, x) => a.plus(x), ZERO);
      expect(parts.equals(whole.liquidationValue), `seed ${seed}`).toBe(true);
      for (const x of positions) {
        const v = m.get(x.id)!;
        expect(v.kind === 'PRICED' && v.partial, `seed ${seed}`).toBe(depth.lessThan(total));
        // Never further than one unit of the last decimal from the exact share.
        const share = whole.liquidationValue.times(x.quantity).dividedBy(total);
        expect(sale(v).minus(share).abs().lessThan(dec('0.0000000001')), `seed ${seed}`).toBe(true);
      }
      const shuffled = positions
        .map((x) => ({ x, k: r(1e6) }))
        .sort((a, b) => a.k - b.k)
        .map((a) => a.x);
      expect(strings(valueSharedPositions(shuffled, q, feeBps100, ctx))).toEqual(strings(m));
      expect(strings(valueSharedPositions([...positions].reverse(), q, feeBps100, ctx))).toEqual(
        strings(m),
      );
    }
    expect(seen.short).toBeGreaterThan(200);
    expect(seen.deep).toBeGreaterThan(200);
  });

  it('mixed venues, strategies and versions still add up to one sale at every level', () => {
    const reports = [
      open('a', '4', { strategyId: 's1', strategyVersion: '1' }),
      open('b', '5', { strategyId: 's1', strategyVersion: '2' }),
      open('c', '6', { strategyId: 's2', strategyVersion: '1', venueId: 'v2' }),
    ];
    const v = valueSharedPositions(
      reports.map((r) => ({ id: r.reportId, quantity: r.position!.quantity })),
      quote(['0.70', '7'], ['0.60', '4']),
      feeBps100,
      ctx,
    );
    const result = computePortfolio({ ...input(reports), valuations: v });
    // 4.90 − 0.05 + 2.40 − 0.03 = 7.22
    expect(toDecimalString(result.totals.saleValue!)).toBe('7.22');
    expect(toDecimalString(result.totals.unrealized!)).toBe('-7.78');
    for (const d of [
      result.venue,
      result.market,
      result.strategy,
      result.strategy.flatMap((s) => s.versions),
    ]) {
      expect(toDecimalString(resum(d).unrealized!)).toBe('-7.78');
      expect(d.reduce((n, g) => n + g.partiallyPriced, 0)).toBe(3);
    }
    const again = computePortfolio({ ...input([...reports].reverse()), valuations: v });
    expect(plain({ ...again.totals })).toEqual(plain({ ...result.totals }));
  });
});

describe('tradeResult', () => {
  const p = (q: string) => ({ quantity: dec(q) });
  it.each([
    ['UNFILLED', null, '0', 'NO_FILL'],
    ['CANCELLED', null, '0', 'NO_FILL'],
    ['FAILED', null, '0', 'NO_FILL'],
    ['PENDING_EXECUTION', null, '0', 'PENDING'],
    ['RECONCILIATION_REQUIRED', null, '0', 'PENDING'],
    ['OPEN', p('1'), '50', 'OPEN'],
    ['RESOLUTION_REVIEW', p('1'), '50', 'OPEN'],
    ['CLOSED', p('0'), '0.0000000001', 'WIN'],
    ['SETTLED', p('0'), '-0.0000000001', 'LOSS'],
    ['SETTLED', p('0'), '0', 'BREAK_EVEN'],
  ])('%s with position %o and realized %s is %s', (status, position, realized, expected) => {
    expect(tradeResult(status, position, dec(realized))).toBe(expected);
  });
});

describe('computePortfolio: a broken invariant is an error, never adjusted', () => {
  const ok = () => input([open('a', '4')], { a: priced('5') });
  const fails = (i: PortfolioInput, id: string) => {
    try {
      computePortfolio(i);
    } catch (e) {
      expect(e).toBeInstanceOf(PortfolioInvariantError);
      expect((e as PortfolioInvariantError).invariant).toBe(id);
      return;
    }
    throw new Error('expected a failure');
  };
  it('I1: ledger realized differs from position + corrections', () => {
    const i = ok();
    i.reports[0]!.corrections = dec('1');
    fails(i, 'I1');
  });
  it('I2: ledger cash differs from realized − cost basis', () => {
    const i = ok();
    i.reports[0]!.ledgerAmount = dec('-3');
    fails(i, 'I2');
  });
  it('I3: ledger fees differ from the position', () => {
    const i = ok();
    i.reports[0]!.ledgerFees = dec('0.01');
    fails(i, 'I3');
  });
  it('I4: portfolio cash differs', () => {
    const i = ok();
    i.ledger.cash = i.ledger.cash.plus(dec('0.0000000001'));
    fails(i, 'I4');
  });
  it('I6: a report missing from the groups is noticed through the ledger totals', () => {
    const i = ok();
    i.ledger.realized = dec('1');
    fails(i, 'I6');
  });
});

describe('unattributed amounts', () => {
  it('stay visible as their own group and still reconcile', () => {
    const i = input([open('a', '4')], { a: priced('5') });
    i.unattributed = { rows: 1, amount: dec('2'), realized: dec('2'), fees: ZERO };
    i.ledger.cash = i.ledger.cash.plus(dec('2'));
    i.ledger.realized = dec('2');
    const p = computePortfolio(i);
    for (const d of [p.venue, p.market, p.strategy]) {
      const u = d.find((g) => g.key === null)!;
      expect(toDecimalString(u.realized)).toBe('2');
      expect(u.reports).toBe(0);
    }
  });
  it('a report without a strategy goes to the unattributed group, not to another strategy', () => {
    const p = computePortfolio(
      input([open('a', '4', { strategyId: null, strategyVersion: null }), open('b', '1')]),
    );
    expect(p.strategy.map((g) => g.key)).toEqual(['s1', null]);
  });
});

describe('execution models', () => {
  it('a trade that was never filled has no result, so its model makes nothing incomparable', () => {
    const p = computePortfolio(
      input([
        open('a', '1', { executionModel: V3 }),
        facts({ reportId: 'b', status: 'UNFILLED', executionModel: V1 }),
      ]),
    );
    expect(p.executionModels.comparable).toBe(true);
    expect(p.venue[0]!.executionModels).toEqual([V3]);
    expect(p.executionModel.map((g) => [g.key, g.reports, g.executionModels])).toEqual([
      [V1, 1, []],
      [V3, 1, [V3]],
    ]);
  });
});

describe('versions', () => {
  it('the same version text in two strategies stays separate', () => {
    const p = computePortfolio(
      input([
        open('a', '1', { strategyId: 's1', strategyVersion: '1' }),
        open('b', '2', { strategyId: 's1', strategyVersion: '2' }),
        open('c', '4', { strategyId: 's2', strategyVersion: '1' }),
      ]),
    );
    const cost = p.strategy.map((g) => [
      g.key,
      g.versions.map((v) => [v.key, toDecimalString(v.openCostBasis)]),
    ]);
    expect(cost).toEqual([
      [
        's1',
        [
          ['1', '1'],
          ['2', '2'],
        ],
      ],
      ['s2', [['1', '4']]],
    ]);
  });
});

/** Independent of the implementation: re-adds a list of groups. */
function resum(groups: readonly FigureSet[]) {
  const s = (f: (g: FigureSet) => Decimal) => groups.reduce((a, g) => a.plus(f(g)), ZERO);
  return {
    realized: s((g) => g.realized),
    fees: s((g) => g.fees),
    corrections: s((g) => g.corrections),
    openCostBasis: s((g) => g.openCostBasis),
    reports: groups.reduce((a, g) => a + g.reports, 0),
    openPositions: groups.reduce((a, g) => a + g.openPositions, 0),
    unpriced: groups.reduce((a, g) => a + g.unpriced, 0),
    unrealized: groups.some((g) => g.unrealized === null) ? null : s((g) => g.unrealized!),
    net: groups.some((g) => g.net === null) ? null : s((g) => g.net!),
  };
}
const plain = (x: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(x).map(([k, v]) => [
      k,
      v !== null && typeof v === 'object' ? toDecimalString(v as Decimal) : v,
    ]),
  );

describe('property: 1,000 generated portfolios reconcile exactly', () => {
  it('for every dimension, version and figure', () => {
    const seen = {
      shared: 0,
      missing: 0,
      partial: 0,
      corrected: 0,
      voided: 0,
      won: 0,
      lost: 0,
      exits: 0,
      comparable: 0,
      incomparable: 0,
    };
    for (let seed = 1; seed <= 1000; seed += 1) {
      const r = rng(seed);
      const model = rng(seed + 1_000_000);
      const old = model(3) > 0;
      const reports: ReportFacts[] = [];
      const valuations: Record<string, PositionValuation> = {};
      let expectedNet: Decimal | null = ZERO;
      for (let k = 0, n = 1 + r(12); k < n; k += 1) {
        const id = `r${k}`;
        const fees = r(3) === 0 ? ZERO : dec(`0.${String(1 + r(9999)).padStart(4, '0')}`);
        let pos = EMPTY_POSITION;
        let cash = ZERO;
        for (let f = 0, nf = 1 + r(3); f < nf; f += 1) {
          const a = applyFill(pos, {
            side: 'BUY',
            price: dec(`0.${String(1 + r(9998)).padStart(4, '0')}`),
            quantity: dec(String(1 + r(500))),
            fees,
          });
          pos = a.position;
          cash = cash.plus(a.cashDelta);
        }
        let corrections = ZERO;
        let status = 'OPEN';
        if (r(2) === 0 && pos.quantity.greaterThan(1)) {
          seen.exits += 1;
          const a = applyFill(pos, {
            side: 'SELL',
            price: dec(`0.${String(1 + r(9998)).padStart(4, '0')}`),
            quantity: dec(String(1 + r(pos.quantity.minus(1).toNumber()))),
            fees,
          });
          pos = a.position;
          cash = cash.plus(a.cashDelta);
        }
        const end = r(4);
        if (end === 1 || end === 2) {
          const won = end === 1;
          if (won) seen.won += 1;
          else seen.lost += 1;
          const held = pos.quantity;
          const a = settle(pos, won, dec('1'));
          pos = a.position;
          cash = cash.plus(a.cashDelta);
          status = 'SETTLED';
          if (r(3) === 0) {
            seen.corrected += 1;
            corrections = won ? held.negated() : held;
            cash = cash.plus(corrections);
          }
        } else if (end === 3) {
          seen.voided += 1;
          cash = cash.plus(pos.costBasis);
          pos = { ...pos, quantity: ZERO, costBasis: ZERO };
          status = 'SETTLED';
        }
        const facts0 = facts({
          reportId: id,
          status,
          venueId: `v${r(3)}`,
          marketId: `m${r(5)}`,
          strategyId: `s${r(3)}`,
          strategyVersion: `${r(3)}`,
          executionModel: old ? [V1, V3, `${V1} + ${V3}`, null][model(4)]! : V3,
          ledgerAmount: cash,
          ledgerRealized: pos.realizedPnl.plus(corrections),
          ledgerFees: pos.feesPaid,
          corrections,
          position: pos,
        });
        reports.push(facts0);
      }
      // One book per market: open positions in the same market compete for the same bids.
      for (const market of new Set(reports.map((x) => x.marketId))) {
        const held = reports.filter((x) => x.marketId === market && !x.position!.quantity.isZero());
        if (held.length === 0) continue;
        if (held.length > 1) seen.shared += 1;
        const x = r(6);
        const bids =
          x === 0
            ? []
            : [
                {
                  price: `0.${String(1 + r(9998)).padStart(4, '0')}`,
                  quantity: x < 3 ? String(1 + r(200)) : '100000',
                },
              ];
        for (const [id, v] of valueSharedPositions(
          held.map((h) => ({ id: h.reportId, quantity: h.position!.quantity })),
          { bids, receivedAt: RECEIVED },
          feeBps100,
          { now: NOW, maxQuoteAgeMs: 30_000 },
        )) {
          valuations[id] = v;
          if (v.kind === 'UNAVAILABLE') seen.missing += 1;
          else if (v.partial) seen.partial += 1;
        }
        // Oracle: net P&L is every cash movement plus ONE sale of everything held in the market.
        const total = held.reduce((q, h) => q.plus(h.position!.quantity), ZERO);
        const whole = markToExecutableBid({ ...EMPTY_POSITION, quantity: total }, bids, feeBps100);
        expectedNet =
          expectedNet === null || bids.length === 0
            ? null
            : expectedNet.plus(whole.liquidationValue);
      }
      if (expectedNet !== null)
        expectedNet = reports.reduce((n, x) => n.plus(x.ledgerAmount), expectedNet as Decimal);
      const i = input(reports, valuations);
      const p = computePortfolio(i);
      const totals = plain(resum([p.totals]));
      for (const dim of [p.venue, p.market, p.strategy, p.executionModel]) {
        expect(plain(resum(dim)), `seed ${seed}`).toEqual(totals);
      }
      // No figure of old and new results without saying so, and no result under another model's name.
      const modelsIn = (xs: ReportFacts[]) =>
        [...new Set(xs.flatMap((x) => x.executionModel?.split(' + ') ?? []))].sort();
      for (const g of p.venue)
        expect(g.executionModels).toEqual(modelsIn(reports.filter((x) => x.venueId === g.key)));
      for (const g of p.executionModel) {
        const own = reports.filter((x) => x.executionModel === g.key);
        expect([g.reports, g.executionModels]).toEqual([own.length, modelsIn(own)]);
        expect(g.realized.equals(own.reduce((n, x) => n.plus(x.ledgerRealized), ZERO))).toBe(true);
      }
      const onlyNew = reports.every((x) => x.executionModel === V3);
      expect([p.executionModels.comparable, p.executionModels.note === null]).toEqual([
        onlyNew,
        onlyNew,
      ]);
      seen[onlyNew ? 'comparable' : 'incomparable'] += 1;
      for (const s of p.strategy)
        expect(plain(resum(s.versions)), `seed ${seed} ${s.key}`).toEqual(plain(resum([s])));
      expect(p.totals.net === null, `seed ${seed}`).toBe(expectedNet === null);
      if (expectedNet) {
        expect(p.totals.net!.equals(expectedNet), `seed ${seed}`).toBe(true);
        expect(
          i.startingCash.plus(p.totals.net!).equals(i.ledger.cash.plus(p.totals.saleValue!)),
          `I5 seed ${seed}`,
        ).toBe(true);
      }
    }
    // The generator really produced every case.
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(50);
  });

  it('10,000 smallest amounts add up without loss', () => {
    const reports = Array.from({ length: 10_000 }, (_, k) => open(`r${k}`, '0.0000000001'));
    expect(toDecimalString(computePortfolio(input(reports)).totals.openCostBasis)).toBe('0.000001');
  });
});
