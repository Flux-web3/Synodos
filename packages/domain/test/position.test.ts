import { describe, expect, it } from 'vitest';
import { applyFill, dec, EMPTY_POSITION, markToExecutableBid, OversellError, settle } from '../src';
import { feeBps100, noFees } from './fixtures';

describe('position accounting', () => {
  const afterBuy = applyFill(EMPTY_POSITION, {
    side: 'BUY',
    price: dec('0.40'),
    quantity: dec('100'),
    fees: dec('0.40'),
  });
  it('capitalises entry fees into cost basis', () => {
    expect(afterBuy.position.costBasis.toFixed()).toBe('40.4');
    expect(afterBuy.cashDelta.toFixed()).toBe('-40.4');
  });
  it('realises P&L on a partial exit using average cost, net of exit fees', () => {
    const r = applyFill(afterBuy.position, {
      side: 'SELL',
      price: dec('0.50'),
      quantity: dec('40'),
      fees: dec('0.20'),
    });
    // proceeds 20 − fee 0.20 − released cost 40.4 × 40/100 = 16.16 → 3.64
    expect(r.realizedPnlDelta.toFixed()).toBe('3.64');
    expect(r.position.quantity.toFixed()).toBe('60');
    expect(r.position.costBasis.toFixed()).toBe('24.24');
    const flat = applyFill(r.position, {
      side: 'SELL',
      price: dec('0.30'),
      quantity: dec('60'),
      fees: dec('0.18'),
    });
    // 18 − 0.18 − 24.24 = −6.42 ; total realized = −2.78
    expect(flat.position.quantity.isZero()).toBe(true);
    expect(flat.position.costBasis.isZero()).toBe(true);
    expect(flat.position.realizedPnl.toFixed()).toBe('-2.78');
    expect(flat.position.feesPaid.toFixed()).toBe('0.78');
  });
  it('does not allow selling more than held', () => {
    expect(() =>
      applyFill(afterBuy.position, {
        side: 'SELL',
        price: dec('0.5'),
        quantity: dec('101'),
        fees: dec('0'),
      }),
    ).toThrow(OversellError);
  });
  it('marks to executable bids net of exit fees, valuing unsellable size at zero', () => {
    const m = markToExecutableBid(
      afterBuy.position,
      [{ price: '0.38', quantity: '60' }],
      feeBps100,
    );
    // 60 × 0.38 = 22.80 − fee 0.23 = 22.57 ; unrealized = 22.57 − 40.4
    expect(m.liquidationValue.toFixed()).toBe('22.57');
    expect(m.unrealizedPnl.toFixed()).toBe('-17.83');
    expect(m.fullyLiquidatable).toBe(false);
    expect(
      markToExecutableBid(afterBuy.position, [{ price: '0.38', quantity: '500' }], noFees)
        .fullyLiquidatable,
    ).toBe(true);
  });
  it('settles winners at payout and losers at zero', () => {
    expect(settle(afterBuy.position, true, dec('1')).realizedPnlDelta.toFixed()).toBe('59.6');
    expect(settle(afterBuy.position, false, dec('1')).realizedPnlDelta.toFixed()).toBe('-40.4');
  });
});
