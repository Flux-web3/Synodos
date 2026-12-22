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
  valueOpenPosition,
  ZERO,
  type Decimal,
  type FigureSet,
  type PortfolioInput,
  type PositionValuation,
  type ReportFacts,
} from '../src';
import { feeBps100, noFees } from './fixtures';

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

const facts = (o: Partial<ReportFacts> & { reportId: string }): ReportFacts => ({
  status: 'OPEN',
  venueId: 'v1',
  marketId: 'm1',
  marketLabel: 'Market 1',
  strategyId: 's1',
  strategyVersion: '1',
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

describe('valueOpenPosition', () => {
  const pos = { quantity: dec('10'), costBasis: dec('4'), realizedPnl: ZERO, feesPaid: ZERO };
  const quote = (bids: { price: string; quantity: string }[], receivedAt = RECEIVED) => ({
    bids,
    receivedAt,
  });
  const ctx = { now: NOW, maxQuoteAgeMs: 30_000 };
  const bids = [{ price: '0.50', quantity: '10' }];

  it('prices a fully sellable position', () => {
    expect(valueOpenPosition(pos, quote(bids), noFees, ctx)).toMatchObject({
      kind: 'PRICED',
      partial: false,
    });
  });
  it('thin bids: the unsold part is worth zero and the valuation is partial', () => {
    const v = valueOpenPosition(pos, quote([{ price: '0.50', quantity: '4' }]), noFees, ctx);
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
    expect(valueOpenPosition(pos, q, fees, ctx)).toEqual({ kind: 'UNAVAILABLE', reason });
  });
  it('accepts a price exactly at the age limit', () => {
    expect(valueOpenPosition(pos, quote(bids, '2026-11-22T11:59:30Z'), noFees, ctx).kind).toBe(
      'PRICED',
    );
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
    const seen = { missing: 0, partial: 0, corrected: 0, voided: 0, won: 0, lost: 0, exits: 0 };
    for (let seed = 1; seed <= 1000; seed += 1) {
      const r = rng(seed);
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
          ledgerAmount: cash,
          ledgerRealized: pos.realizedPnl.plus(corrections),
          ledgerFees: pos.feesPaid,
          corrections,
          position: pos,
        });
        reports.push(facts0);
        let value: Decimal | null = ZERO;
        if (!pos.quantity.isZero()) {
          const x = r(6);
          const v = valueOpenPosition(
            pos,
            {
              bids:
                x === 0
                  ? []
                  : [
                      {
                        price: `0.${String(1 + r(9998)).padStart(4, '0')}`,
                        quantity: x === 1 ? '1' : '100000',
                      },
                    ],
              receivedAt: RECEIVED,
            },
            feeBps100,
            { now: NOW, maxQuoteAgeMs: 30_000 },
          );
          valuations[id] = v;
          if (v.kind === 'UNAVAILABLE') {
            seen.missing += 1;
            value = null;
          } else {
            if (v.partial) seen.partial += 1;
            value = v.saleValue;
          }
        }
        // Oracle: net P&L of a trade is every cash movement plus what is left, with no fee term.
        expectedNet =
          expectedNet === null || value === null ? null : expectedNet.plus(cash).plus(value);
      }
      const i = input(reports, valuations);
      const p = computePortfolio(i);
      const totals = plain(resum([p.totals]));
      for (const dim of [p.venue, p.market, p.strategy]) {
        expect(plain(resum(dim)), `seed ${seed}`).toEqual(totals);
      }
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
