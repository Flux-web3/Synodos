import { describe, expect, it } from 'vitest';
import {
  CapabilityRejectedError,
  dec,
  simulateTakerOrder,
  totalFees,
  type OrderBookSnapshot,
  type OrderRequest,
} from '../src';
import { feeBps100, paperProfile } from './fixtures';

const book: OrderBookSnapshot = {
  snapshotId: 'snap-1',
  marketId: 'm1',
  outcomeId: 'yes',
  bids: [
    { price: '0.38', quantity: '80' },
    { price: '0.37', quantity: '200' },
  ],
  asks: [
    { price: '0.40', quantity: '100' },
    { price: '0.42', quantity: '100' },
  ],
  provenance: {
    dataClass: 'SYNTHETIC',
    source: 'test',
    sourceTimestamp: '2026-11-22T00:00:00Z',
    receivedAt: '2026-11-22T00:00:00Z',
  },
};
const assumptions = { simulatedLatencyMs: 250, depthHaircut: dec('1') };
const order = (o: Partial<OrderRequest>): OrderRequest => ({
  side: 'BUY',
  orderType: 'LIMIT',
  timeInForce: 'IOC',
  limitPrice: dec('0.45'),
  quantity: dec('150'),
  instrumentFamily: 'BINARY_OUTCOME',
  ...o,
});

describe('paper simulator', () => {
  it('fills across levels with a fee per fill and records slippage', () => {
    const r = simulateTakerOrder({
      order: order({}),
      book,
      allocated: book.asks,
      profile: paperProfile,
      feeSchedule: feeBps100,
      assumptions,
    });
    expect(r.finalStatus).toBe('FILLED');
    expect(r.statusPath).toEqual(['SUBMITTING', 'PARTIALLY_FILLED', 'FILLED']);
    expect(
      r.fills.map((f) => [f.price.toFixed(), f.quantity.toFixed(), totalFees(f.fees).toFixed()]),
    ).toEqual([
      ['0.4', '100', '0.4'],
      ['0.42', '50', '0.21'],
    ]);
    expect(r.slippagePerUnit!.toFixed(6)).toBe('0.006667');
    expect(r.modelVersion).toBe('paper-book-walk-v3');
  });
  it('IOC cancels the unfillable remainder (partial fill)', () => {
    const r = simulateTakerOrder({
      order: order({ quantity: dec('300') }),
      book,
      allocated: book.asks,
      profile: paperProfile,
      feeSchedule: feeBps100,
      assumptions,
    });
    expect(r.finalStatus).toBe('CANCELLED');
    expect(r.filledQuantity.toFixed()).toBe('200');
    expect(r.remainingQuantity.toFixed()).toBe('100');
    expect(r.cancelReason).toBe('IOC_REMAINDER_CANCELLED');
  });
  it('FOK is all-or-nothing', () => {
    const r = simulateTakerOrder({
      order: order({ quantity: dec('300'), timeInForce: 'FOK' }),
      book,
      allocated: book.asks,
      profile: paperProfile,
      feeSchedule: feeBps100,
      assumptions,
    });
    expect(r.finalStatus).toBe('CANCELLED');
    expect(r.fills).toHaveLength(0);
    expect(r.cancelReason).toBe('FOK_NOT_FULLY_FILLABLE');
  });
  it('produces no fill when the limit does not cross', () => {
    const r = simulateTakerOrder({
      order: order({ limitPrice: dec('0.39') }),
      book,
      allocated: book.asks,
      profile: paperProfile,
      feeSchedule: feeBps100,
      assumptions,
    });
    expect(r.fills).toHaveLength(0);
    expect(r.cancelReason).toBe('NO_LIQUIDITY_WITHIN_LIMIT');
  });
  it('sells into bids', () => {
    const r = simulateTakerOrder({
      order: order({ side: 'SELL', limitPrice: dec('0.37'), quantity: dec('100') }),
      book,
      allocated: book.bids,
      profile: paperProfile,
      feeSchedule: feeBps100,
      assumptions,
    });
    expect(r.averagePrice!.toFixed()).toBe('0.378');
    expect(r.slippagePerUnit!.toFixed()).toBe('0.002');
  });
  it('is deterministic', () => {
    const a = simulateTakerOrder({
      order: order({}),
      book,
      allocated: book.asks,
      profile: paperProfile,
      feeSchedule: feeBps100,
      assumptions,
    });
    const b = simulateTakerOrder({
      order: order({}),
      book,
      allocated: book.asks,
      profile: paperProfile,
      feeSchedule: feeBps100,
      assumptions,
    });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
  it('rejects non-conforming orders before simulating', () => {
    expect(() =>
      simulateTakerOrder({
        order: order({ timeInForce: 'GTC' }),
        book,
        allocated: book.asks,
        profile: paperProfile,
        feeSchedule: feeBps100,
        assumptions,
      }),
    ).toThrow(CapabilityRejectedError);
  });
});
