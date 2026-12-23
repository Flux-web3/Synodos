import type { BookLevel } from '../contracts/market';
import { ACCOUNTING_SCALE, roundTo, ZERO, type Decimal } from '../decimal';
import { walkBook } from '../execution/book';
import { computeFees, totalFees, type FeeSchedule } from '../execution/fees';

/**
 * Long-only position in one outcome token (paper v1 does not short). Average-cost method;
 * cost basis includes entry fees so realized P&L is net of all fees.
 */
export interface PositionState {
  quantity: Decimal;
  costBasis: Decimal;
  realizedPnl: Decimal;
  feesPaid: Decimal;
}

export const EMPTY_POSITION: PositionState = {
  quantity: ZERO,
  costBasis: ZERO,
  realizedPnl: ZERO,
  feesPaid: ZERO,
};

export interface AccountingFill {
  side: 'BUY' | 'SELL';
  price: Decimal;
  quantity: Decimal;
  fees: Decimal;
}

export interface FillAccounting {
  position: PositionState;
  realizedPnlDelta: Decimal;
  /** Change in cash: negative for buys (cost + fees), positive for sells (proceeds − fees). */
  cashDelta: Decimal;
}

export class OversellError extends Error {
  constructor() {
    super('Sell quantity exceeds position quantity; short positions are not supported in paper v1');
    this.name = 'OversellError';
  }
}

export function applyFill(pos: PositionState, fill: AccountingFill): FillAccounting {
  if (fill.quantity.lessThanOrEqualTo(0)) throw new RangeError('fill quantity must be positive');
  if (fill.fees.lessThan(0)) throw new RangeError('fees must be non-negative');
  const gross = fill.price.times(fill.quantity);
  if (fill.side === 'BUY') {
    return {
      position: {
        quantity: pos.quantity.plus(fill.quantity),
        costBasis: pos.costBasis.plus(gross).plus(fill.fees),
        realizedPnl: pos.realizedPnl,
        feesPaid: pos.feesPaid.plus(fill.fees),
      },
      realizedPnlDelta: ZERO,
      cashDelta: gross.plus(fill.fees).negated(),
    };
  }
  if (fill.quantity.greaterThan(pos.quantity)) throw new OversellError();
  const remainingQty = pos.quantity.minus(fill.quantity);
  // Average-cost release, rounded ONCE to the accounting scale. Closing the final unit releases the
  // entire remaining cost basis, so a fully closed position reconciles exactly:
  //   Σ realized = Σ sell proceeds − Σ all fees − Σ buy notional (no rounding residue).
  const releasedCost = remainingQty.isZero()
    ? pos.costBasis
    : roundTo(
        pos.costBasis.times(fill.quantity).dividedBy(pos.quantity),
        ACCOUNTING_SCALE,
        'HALF_EVEN',
      );
  const realized = gross.minus(fill.fees).minus(releasedCost);
  return {
    position: {
      quantity: remainingQty,
      costBasis: pos.costBasis.minus(releasedCost),
      realizedPnl: pos.realizedPnl.plus(realized),
      feesPaid: pos.feesPaid.plus(fill.fees),
    },
    realizedPnlDelta: realized,
    cashDelta: gross.minus(fill.fees),
  };
}

export interface Mark {
  /** Net liquidation value walking current bids, after exit fees. Unsellable remainder valued at zero. */
  liquidationValue: Decimal;
  unrealizedPnl: Decimal;
  liquidatableQuantity: Decimal;
  fullyLiquidatable: boolean;
  method: 'EXECUTABLE_BID_WALK_NET_OF_FEES';
}

/** Conservative mark: what could actually be realized now, not midpoint or last trade. */
export function markToExecutableBid(
  pos: PositionState,
  bids: readonly BookLevel[],
  fees: FeeSchedule,
): Mark {
  if (pos.quantity.isZero()) {
    return {
      liquidationValue: ZERO,
      unrealizedPnl: ZERO,
      liquidatableQuantity: ZERO,
      fullyLiquidatable: true,
      method: 'EXECUTABLE_BID_WALK_NET_OF_FEES',
    };
  }
  const walk = walkBook(bids, 'SELL', pos.quantity, ZERO);
  const exitFees = walk.slices.reduce(
    (acc, s) => acc.plus(totalFees(computeFees(fees, 'TAKER', s.price, s.quantity))),
    ZERO,
  );
  // Rounded ONCE per position, so sums over positions and groups stay exact.
  const value = roundTo(walk.notional.minus(exitFees), ACCOUNTING_SCALE, 'HALF_EVEN');
  return {
    liquidationValue: value,
    unrealizedPnl: value.minus(pos.costBasis),
    liquidatableQuantity: walk.filledQuantity,
    fullyLiquidatable: walk.filledQuantity.equals(pos.quantity),
    method: 'EXECUTABLE_BID_WALK_NET_OF_FEES',
  };
}

/** Settlement at resolution: payout per contract if the held outcome won, else zero. */
export function settle(pos: PositionState, won: boolean, payoutIfTrue: Decimal): FillAccounting {
  const payout = won ? payoutIfTrue.times(pos.quantity) : ZERO;
  const realized = payout.minus(pos.costBasis);
  return {
    position: {
      quantity: ZERO,
      costBasis: ZERO,
      realizedPnl: pos.realizedPnl.plus(realized),
      feesPaid: pos.feesPaid,
    },
    realizedPnlDelta: realized,
    cashDelta: payout,
  };
}
