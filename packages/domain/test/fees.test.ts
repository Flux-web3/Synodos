import { describe, expect, it } from 'vitest';
import { computeFees, dec, totalFees, UnknownFeeScheduleError, type FeeSchedule } from '../src';
import { feeBps100 } from './fixtures';

describe('fees', () => {
  it('computes notional bps with explicit rounding up', () => {
    // 0.42 × 50 = 21.00; 1% = 0.21
    expect(totalFees(computeFees(feeBps100, 'TAKER', dec('0.42'), dec('50'))).toFixed()).toBe(
      '0.21',
    );
    // 0.33 × 7 = 2.31; 1% = 0.0231 → 0.03 (UP)
    expect(totalFees(computeFees(feeBps100, 'TAKER', dec('0.33'), dec('7'))).toFixed()).toBe(
      '0.03',
    );
  });
  it('supports per-contract and price-variance models and keeps components separate', () => {
    const s: FeeSchedule = {
      ...feeBps100,
      components: [
        {
          type: 'VENUE_TAKER',
          appliesTo: 'TAKER',
          model: { kind: 'PRICE_VARIANCE', coefficient: '0.07' },
          rounding: { dp: 2, mode: 'UP' },
        },
        {
          type: 'NETWORK',
          appliesTo: 'BOTH',
          model: { kind: 'PER_CONTRACT', amount: '0.001' },
          rounding: { dp: 4, mode: 'HALF_EVEN' },
        },
      ],
    };
    const lines = computeFees(s, 'TAKER', dec('0.5'), dec('100'));
    // 0.07 × 100 × 0.5 × 0.5 = 1.75
    expect(lines.map((l) => [l.type, l.amount.toFixed()])).toEqual([
      ['VENUE_TAKER', '1.75'],
      ['NETWORK', '0.1'],
    ]);
    expect(computeFees(s, 'MAKER', dec('0.5'), dec('100')).map((l) => l.type)).toEqual(['NETWORK']);
  });
  it('blocks UNKNOWN schedules instead of assuming zero', () => {
    expect(() =>
      computeFees({ ...feeBps100, status: 'UNKNOWN' }, 'TAKER', dec('0.5'), dec('1')),
    ).toThrow(UnknownFeeScheduleError);
  });
});
