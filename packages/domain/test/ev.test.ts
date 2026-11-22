import { describe, expect, it } from 'vitest';
import {
  bookMetrics,
  dec,
  evaluateProbabilityEntry,
  evaluateScalpRoundTrip,
  maxQuantityWithinLimits,
  walkBook,
} from '../src';
import { feeBps100, noFees } from './fixtures';

const asks = [
  { price: '0.40', quantity: '100' },
  { price: '0.42', quantity: '100' },
  { price: '0.50', quantity: '1000' },
];
const bids = [
  { price: '0.38', quantity: '80' },
  { price: '0.37', quantity: '200' },
];

describe('walkBook', () => {
  it('walks levels up to the limit price and reports a partial fill', () => {
    const r = walkBook(asks, 'BUY', dec('500'), dec('0.45'));
    expect(r.filledQuantity.toFixed()).toBe('200');
    expect(r.notional.toFixed()).toBe('82');
    expect(r.averagePrice!.toFixed()).toBe('0.41');
  });
  it('applies a depth haircut and rejects unsorted books', () => {
    expect(
      walkBook(asks, 'BUY', dec('100'), dec('0.45'), dec('0.5')).slices.map((s) =>
        s.quantity.toFixed(),
      ),
    ).toEqual(['50', '50']);
    expect(() => walkBook([...asks].reverse(), 'BUY', dec('1'), dec('1'))).toThrow(/sorted/);
  });
  it('computes descriptive book metrics', () => {
    const m = bookMetrics(bids, asks);
    expect(m.spread!.toFixed()).toBe('0.02');
    expect(m.mid!.toFixed()).toBe('0.39');
    // (280 − 1200) / 1480
    expect(m.imbalance!.toFixed(6)).toBe('-0.621622');
  });
});

describe('evaluateProbabilityEntry', () => {
  const r = evaluateProbabilityEntry({
    probability: dec('0.55'),
    payoutIfTrue: dec('1'),
    quantity: dec('150'),
    limitPrice: dec('0.45'),
    asks,
    bids,
    feeSchedule: feeBps100,
  });
  it('uses depth-weighted executable price, not midpoint', () => {
    // 100 @ 0.40 + 50 @ 0.42 = 61.00 → q = 0.40666…
    expect(r.expectedNotional.toFixed()).toBe('61');
    expect(r.expectedAveragePrice!.toFixed(6)).toBe('0.406667');
    // fees per slice: 0.40 + 0.21
    expect(r.expectedFeesTotal.toFixed()).toBe('0.61');
  });
  it('computes gross and net EV, charging each cost exactly once', () => {
    // 0.55 × 150 − 61 = 21.5
    expect(r.grossEv.toFixed()).toBe('21.5');
    expect(r.netEv.toFixed()).toBe('20.89');
    // Spread and impact are diagnostics; net EV is NOT reduced by them a second time.
    expect(r.netEv.equals(r.grossEv.minus(r.expectedFeesTotal))).toBe(true);
    expect(r.diagnostics.spread!.toFixed()).toBe('0.02');
    expect(r.diagnostics.impactPerUnit!.toFixed(6)).toBe('0.006667');
    expect(r.diagnostics.costsChargedInNetEv).toEqual(['VENUE_TAKER']);
  });
  it('reports break-even probability, max loss and max gain', () => {
    expect(r.breakEvenProbability!.toFixed(6)).toBe('0.410733');
    expect(r.maxLoss.toFixed()).toBe('61.61');
    expect(r.maxGain.toFixed()).toBe('88.39');
  });
  it('gives no hypothetical P&L to an unfillable remainder', () => {
    const p = evaluateProbabilityEntry({
      probability: dec('0.9'),
      payoutIfTrue: dec('1'),
      quantity: dec('1000'),
      limitPrice: dec('0.41'),
      asks,
      bids,
      feeSchedule: noFees,
    });
    expect(p.expectedFillQuantity.toFixed()).toBe('100');
    expect(p.unfilledQuantity.toFixed()).toBe('900');
    expect(p.grossEv.toFixed()).toBe('50'); // 0.9×100 − 40
  });
});

describe('evaluateScalpRoundTrip', () => {
  it('shows a 50% price target can still be negative EV after round-trip execution', () => {
    const r = evaluateScalpRoundTrip({
      quantity: dec('500'),
      limitPrice: dec('0.04'),
      asks: [{ price: '0.04', quantity: '1000' }],
      bids: [{ price: '0.03', quantity: '1000' }],
      targetExitPrice: dec('0.06'),
      stopExitPrice: dec('0.03'),
      assumedTargetProbability: dec('0.3'),
      tickSize: dec('0.01'),
      feeSchedule: noFees,
    });
    expect(r.entryCost.toFixed()).toBe('20');
    expect(r.netAtTarget.toFixed()).toBe('10');
    expect(r.netAtStop.toFixed()).toBe('-5');
    expect(r.immediateExitNet!.toFixed()).toBe('-5');
    expect(r.breakEvenExitPrice!.toFixed()).toBe('0.04');
    // 0.3 × 10 + 0.7 × (−5) = −0.5
    expect(r.assumptionWeightedEv!.toFixed()).toBe('-0.5');
    expect(r.assumptions.join(' ')).toMatch(/USER ASSUMPTION/);
  });
  it('includes exit-leg fees in break-even', () => {
    const r = evaluateScalpRoundTrip({
      quantity: dec('100'),
      limitPrice: dec('0.50'),
      asks: [{ price: '0.50', quantity: '100' }],
      bids: [{ price: '0.49', quantity: '100' }],
      targetExitPrice: dec('0.60'),
      stopExitPrice: dec('0.45'),
      assumedTargetProbability: null,
      tickSize: dec('0.01'),
      feeSchedule: feeBps100,
    });
    // entry 50 + 0.50 fee = 50.50; exit at 0.51 → 51 − 0.51 = 50.49 (< 50.50); 0.52 → 52 − 0.52 = 51.48
    expect(r.breakEvenExitPrice!.toFixed()).toBe('0.52');
    expect(r.assumptionWeightedEv).toBeNull();
  });
  it('rejects a stop at or above the target', () => {
    expect(() =>
      evaluateScalpRoundTrip({
        quantity: dec('1'),
        limitPrice: dec('0.5'),
        asks,
        bids,
        targetExitPrice: dec('0.4'),
        stopExitPrice: dec('0.4'),
        assumedTargetProbability: null,
        tickSize: dec('0.01'),
        feeSchedule: noFees,
      }),
    ).toThrow(/stop/);
  });
});

describe('maxQuantityWithinLimits', () => {
  it('floors to the quantity step under the binding cap', () => {
    const r = maxQuantityWithinLimits({
      unitCost: dec('0.4107'),
      quantityStep: dec('1'),
      maxPositionNotional: dec('500'),
      maxLossPerTrade: dec('100'),
      availableCash: dec('10000'),
    });
    expect(r.bindingConstraint).toBe('MAX_LOSS_PER_TRADE');
    expect(r.maxQuantity.toFixed()).toBe('243'); // 100 / 0.4107 = 243.49
  });
});
