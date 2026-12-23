import { describe, expect, it } from 'vitest';
import {
  dec,
  evaluateAlternativeSide,
  evaluateRisk,
  exitBufferOf,
  noTradeThresholds,
  type CanonicalMarket,
  type OrderBookSnapshot,
  type RiskInput,
} from '../src';
import { feeBps100, noFees, policy } from './fixtures';

const now = new Date('2026-11-22T12:00:00Z');
const provenance = {
  source: 'test',
  dataClass: 'SYNTHETIC' as const,
  sourceTimestamp: now.toISOString(),
  receivedAt: now.toISOString(),
};
const outcome = (outcomeId: string) => ({ outcomeId, label: outcomeId, payoutIfTrue: '1' });
const market = {
  marketId: 'm',
  instrumentFamily: 'BINARY_OUTCOME',
  outcomes: [outcome('yes'), outcome('no')],
} as unknown as CanonicalMarket;
const book = (over: Partial<OrderBookSnapshot> = {}): OrderBookSnapshot => ({
  snapshotId: 'b-no',
  marketId: 'm',
  outcomeId: 'no',
  bids: [{ price: '0.50', quantity: '10' }],
  asks: [
    { price: '0.54', quantity: '60' },
    { price: '0.55', quantity: '100' },
  ],
  provenance,
  ...over,
});
const side = (over: Partial<Parameters<typeof evaluateAlternativeSide>[0]> = {}) =>
  evaluateAlternativeSide({
    market,
    selectedOutcomeId: 'yes',
    book: book(),
    takenAsks: [],
    quantity: dec('100'),
    probability: null,
    feeSchedule: noFees,
    depthHaircut: dec('1'),
    now,
    maxQuoteAgeMs: 30_000,
    ...over,
  });

describe('the other outcome', () => {
  it('walks its own book and leaves EV out without a recorded probability', () => {
    const r = side();
    expect(r.reason).toBeNull();
    expect(r.side).toMatchObject({
      outcomeId: 'no',
      bookSnapshotId: 'b-no',
      bestBid: '0.50',
      bestAsk: '0.54',
      executableQuantity: '100',
      executableAveragePrice: '0.544', // (60 × 0.54 + 40 × 0.55) / 100
      expectedFees: '0',
      probability: null,
      netEv: null,
      netEvPerUnit: null,
    });
  });
  it('charges fees and values the other side with its own probability', () => {
    const r = side({ feeSchedule: feeBps100, probability: { value: dec('0.4'), basis: '1 − x' } });
    // 40.00 expected payout − 54.40 paid − 0.55 fees (1% rounded up per level: 0.33 + 0.22).
    expect(r.side).toMatchObject({
      expectedFees: '0.55',
      netEv: '-14.95',
      netEvPerUnit: '-0.1495',
    });
  });
  it('says so when the book holds less than was asked for', () => {
    expect(side({ quantity: dec('500') }).side).toMatchObject({
      requestedQuantity: '500',
      executableQuantity: '160',
    });
  });
  it('leaves out what earlier entries already bought of it', () => {
    const r = side({ takenAsks: [{ price: '0.54', quantity: '50' }] });
    expect(r.side).toMatchObject({
      bestAsk: '0.54',
      executableQuantity: '100',
      executableAveragePrice: '0.549', // 10 × 0.54 + 90 × 0.55
    });
  });
  it.each<[string, Parameters<typeof side>[0], RegExp]>([
    ['bought up by earlier entries', { takenAsks: book().asks }, /already taken every offer/],
    ['not read', { book: null }, /could not be read/],
    ['of another outcome', { book: book({ outcomeId: 'yes' }) }, /different outcome/],
    ['of another market', { book: book({ marketId: 'x' }) }, /different outcome/],
    ['too old', { now: new Date(now.getTime() + 30_001) }, /too old/],
    ['from the future', { now: new Date(now.getTime() - 1) }, /too old/],
    ['without offers', { book: book({ asks: [] }) }, /Nobody was offering/],
    [
      'malformed',
      { book: book({ asks: [{ price: 'NaN', quantity: '1' }] }) },
      /not valid|could not be evaluated/,
    ],
    [
      'unsorted',
      { book: book({ asks: [...book().asks].reverse() }) },
      /not valid|could not be evaluated/,
    ],
  ])('gives a reason and no numbers when the book is %s', (_n, over, reason) => {
    const r = side(over);
    expect(r.side).toBeNull();
    expect(r.reason).toMatch(reason);
  });
  it('is not guessed for markets with more than two outcomes, or of another family', () => {
    const three = {
      ...market,
      outcomes: [...market.outcomes, outcome('draw')],
    } as unknown as CanonicalMarket;
    expect(side({ market: three }).reason).toMatch(/exactly two outcomes/);
    const other = { ...market, instrumentFamily: 'SCALAR' } as unknown as CanonicalMarket;
    expect(side({ market: other }).reason).toMatch(/exactly two outcomes/);
  });
});

const input: RiskInput = {
  mode: 'PAPER',
  engine: 'PROBABILITY',
  now,
  market: {
    status: 'OPEN',
    instrumentFamily: 'BINARY_OUTCOME',
    closeTime: new Date('2026-11-23T12:00:00Z'),
  },
  bookReceivedAt: new Date(now.getTime() - 1000),
  dataRights: { outcome: 'ALLOW', reasonCodes: [], policyId: 'x', policyVersion: '1' },
  capability: { ok: true, violations: [] },
  feeScheduleKnown: true,
  evaluation: {
    requestedQuantity: dec('150'),
    expectedFillQuantity: dec('100'),
    expectedCost: dec('61.61'),
    maxLoss: dec('61.61'),
    spread: dec('0.02'),
    netEvPerFilledUnit: dec('0.139'),
  },
  exitPlan: { thesisInvalidation: 'x', takeProfit: null, stopLoss: null, maxHoldSeconds: null },
  account: { availableCash: dec('70'), marketExposure: dec('100'), realizedPnlToday: dec('-50') },
};
const scalp: RiskInput = {
  ...input,
  engine: 'SCALP',
  evaluation: { ...input.evaluation!, netEvPerFilledUnit: null },
  exitPlan: {
    thesisInvalidation: 'x',
    takeProfit: dec('0.5'),
    stopLoss: dec('0.3'),
    maxHoldSeconds: 1800,
  },
};
const scalpPolicy = { ...policy, scalpEntriesEnabled: true };

describe('not trading', () => {
  it('lists each limit, what it was measured against and what was left', () => {
    const t = Object.fromEntries(
      noTradeThresholds(input, policy).map((x) => [
        x.code,
        `${x.actual} ${x.comparison} ${x.threshold} left ${x.margin}`,
      ]),
    );
    expect(t).toEqual({
      MARKET_NOT_PAST_CLOSE: '86400 ABOVE 0 left 86400',
      QUOTE_FRESH: '1000 AT_MOST 30000 left 29000',
      DEPTH_SUFFICIENT: '0.6666666667 AT_LEAST 0.5 left 0.1666666667',
      SPREAD_WITHIN_LIMIT: '0.02 AT_MOST 0.05 left 0.03',
      POSITION_NOTIONAL_LIMIT: '61.61 AT_MOST 500 left 438.39',
      MAX_LOSS_LIMIT: '61.61 AT_MOST 500 left 438.39',
      NET_EDGE_ABOVE_FLOOR: '0.139 AT_LEAST 0.01 left 0.129',
      CAPITAL_AVAILABLE: '61.61 AT_MOST 70 left 8.39',
      MARKET_EXPOSURE_LIMIT: '161.61 AT_MOST 1000 left 838.39',
      DAILY_LOSS_LIMIT: '50 BELOW 200 left 150',
    });
  });

  /** The report must never state a limit differently from the check that decided. */
  it('agrees with the risk service on every limit, just inside, at and just outside it', () => {
    const ev = input.evaluation!;
    const acc = input.account!;
    const sev = scalp.evaluation!;
    const at = (closeInSeconds: number) => ({
      ...input.market!,
      closeTime: new Date(now.getTime() + closeInSeconds * 1000),
    });
    const cases: [string, RiskInput[]][] = [
      ['MARKET_NOT_PAST_CLOSE', [1, 0, -1].map((s) => ({ ...input, market: at(s) }))],
      [
        'QUOTE_FRESH',
        [29_999, 30_000, 30_001].map((ms) => ({
          ...input,
          bookReceivedAt: new Date(now.getTime() - ms),
        })),
      ],
      [
        'DEPTH_SUFFICIENT',
        ['76', '75', '74'].map((q) => ({
          ...input,
          evaluation: { ...ev, expectedFillQuantity: dec(q) },
        })),
      ],
      [
        'SPREAD_WITHIN_LIMIT',
        ['0.04', '0.05', '0.06'].map((s) => ({ ...input, evaluation: { ...ev, spread: dec(s) } })),
      ],
      [
        'POSITION_NOTIONAL_LIMIT',
        ['499', '500', '501'].map((c) => ({
          ...input,
          evaluation: { ...ev, expectedCost: dec(c) },
        })),
      ],
      [
        'MAX_LOSS_LIMIT',
        ['499', '500', '501'].map((c) => ({ ...input, evaluation: { ...ev, maxLoss: dec(c) } })),
      ],
      [
        'NET_EDGE_ABOVE_FLOOR',
        ['0.02', '0.01', '0.009'].map((c) => ({
          ...input,
          evaluation: { ...ev, netEvPerFilledUnit: dec(c) },
        })),
      ],
      [
        'CAPITAL_AVAILABLE',
        ['62', '61.61', '61.6'].map((c) => ({
          ...input,
          account: { ...acc, availableCash: dec(c) },
        })),
      ],
      [
        'MARKET_EXPOSURE_LIMIT',
        ['938.38', '938.39', '938.4'].map((c) => ({
          ...input,
          account: { ...acc, marketExposure: dec(c) },
        })),
      ],
      [
        'DAILY_LOSS_LIMIT',
        ['-199', '-200', '-201'].map((c) => ({
          ...input,
          account: { ...acc, realizedPnlToday: dec(c) },
        })),
      ],
      [
        'MAX_HOLD_WITHIN_LIMIT',
        [3599, 3600, 3601].map((s) => ({
          ...scalp,
          evaluation: sev,
          exitPlan: { ...scalp.exitPlan, maxHoldSeconds: s },
        })),
      ],
      ['PRE_RESOLUTION_BUFFER', [5401, 5400, 5399].map((s) => ({ ...scalp, market: at(s) }))],
    ];
    const strict = new Set(['BELOW', 'ABOVE']);
    for (const [code, inputs] of cases)
      inputs.forEach((i, n) => {
        const check = evaluateRisk(i, scalpPolicy).checks.find((c) => c.code === code)!;
        const row = noTradeThresholds(i, scalpPolicy).find((x) => x.code === code)!;
        const margin = dec(row.margin);
        const passed = strict.has(row.comparison)
          ? margin.greaterThan(0)
          : margin.greaterThanOrEqualTo(0);
        expect(passed, `${code} case ${n}: ${JSON.stringify(row)}`).toBe(check.passed);
      });
    // Every limit the module can report is in the table above.
    const reported = new Set(
      [input, scalp].flatMap((i) => noTradeThresholds(i, scalpPolicy).map((x) => x.code)),
    );
    expect([...reported].sort()).toEqual(cases.map(([c]) => c).sort());
  });
});

describe('exit buffer', () => {
  it('states seconds, policy version and the latest allowed exit separately', () => {
    expect(exitBufferOf(scalp, { ...scalpPolicy, version: 7 })).toEqual({
      seconds: 3600,
      policyId: 'p1',
      policyVersion: 7,
      marketClosesAt: '2026-11-23T12:00:00.000Z',
      latestAllowedExitAt: '2026-11-23T11:00:00.000Z',
      plannedLatestExitAt: '2026-11-22T12:30:00.000Z',
    });
  });
  it('does not exist for a trade without a maximum hold', () => {
    expect(exitBufferOf(input, policy)).toBeNull();
  });
});
