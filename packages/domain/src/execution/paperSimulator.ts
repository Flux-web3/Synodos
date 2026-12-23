import type { BookLevel, OrderBookSnapshot } from '../contracts/market';
import type { OrderCapabilityProfile, OrderRequest } from '../capability/profile';
import { validateOrderAgainstProfile } from '../capability/profile';
import { ONE, type Decimal } from '../decimal';
import type { OrderStatus } from '../orders/stateMachine';
import { walkBook } from './book';
import { computeFees, type FeeLine, type FeeSchedule } from './fees';

/**
 * v3: every order is filled only with the part of the book allocated to it (sharedBook.ts). v2 did that for
 * sells only, v1 let every order use the whole book again. Recorded fills keep their version.
 */
export const PAPER_FILL_MODEL_VERSION = 'paper-book-walk-v3';

export interface PaperAssumptions {
  /** Informational: recorded in reports. The snapshot is not advanced. */
  simulatedLatencyMs: number;
  /** Fraction (0,1] of displayed depth assumed obtainable. */
  depthHaircut: Decimal;
}

export interface SimulatedFill {
  sequence: number;
  price: Decimal;
  quantity: Decimal;
  liquidity: 'TAKER';
  fees: FeeLine[];
}

export interface SimulationResult {
  modelVersion: typeof PAPER_FILL_MODEL_VERSION;
  /** Final order status after the simulated submission. */
  finalStatus: Extract<OrderStatus, 'FILLED' | 'CANCELLED'>;
  /** Status path after AUTHORIZED, for the order event log. */
  statusPath: OrderStatus[];
  fills: SimulatedFill[];
  filledQuantity: Decimal;
  remainingQuantity: Decimal;
  averagePrice: Decimal | null;
  /** avgFill − best price at decision (BUY) / best − avgFill (SELL); diagnostic. */
  slippagePerUnit: Decimal | null;
  bookSnapshotId: string;
  cancelReason: string | null;
  assumptions: PaperAssumptions;
}

export class CapabilityRejectedError extends Error {
  constructor(readonly violations: string[]) {
    super(`Order rejected by capability profile: ${violations.join(', ')}`);
    this.name = 'CapabilityRejectedError';
  }
}

/**
 * Deterministic taker simulation against a book snapshot. Same inputs → same output.
 * Supports IOC (remainder cancelled) and FOK (all-or-nothing). Resting orders (GTC/GTD) are not
 * simulated and are rejected by the paper capability profile.
 *
 * The order walks `allocated`, its own part of the shared asks (BUY) or bids (SELL), with the depth haircut
 * already applied. The book is only the reference for slippage and for the reason why less was filled.
 */
export function simulateTakerOrder(args: {
  order: OrderRequest;
  book: OrderBookSnapshot;
  allocated: readonly BookLevel[];
  profile: OrderCapabilityProfile;
  feeSchedule: FeeSchedule;
  assumptions: PaperAssumptions;
}): SimulationResult {
  const { order, book, allocated, profile, feeSchedule, assumptions } = args;
  const check = validateOrderAgainstProfile(order, profile);
  if (!check.ok) throw new CapabilityRejectedError(check.violations);
  if (order.timeInForce !== 'IOC' && order.timeInForce !== 'FOK') {
    throw new CapabilityRejectedError(['TIME_IN_FORCE_NOT_SIMULATED']);
  }
  const displayed = walkBook(
    order.side === 'BUY' ? book.asks : book.bids,
    order.side,
    order.quantity,
    order.limitPrice,
    assumptions.depthHaircut ?? ONE,
  );
  const walk = walkBook(allocated, order.side, order.quantity, order.limitPrice);
  const fullyFillable = walk.filledQuantity.equals(order.quantity);
  const base = {
    modelVersion: PAPER_FILL_MODEL_VERSION,
    bookSnapshotId: book.snapshotId,
    assumptions,
  } as const;

  if ((order.timeInForce === 'FOK' && !fullyFillable) || walk.filledQuantity.isZero()) {
    return {
      ...base,
      finalStatus: 'CANCELLED',
      statusPath: ['SUBMITTING', 'CANCELLED'],
      fills: [],
      filledQuantity: walk.filledQuantity.times(0),
      remainingQuantity: order.quantity,
      averagePrice: null,
      slippagePerUnit: null,
      cancelReason: displayed.filledQuantity.isZero()
        ? 'NO_LIQUIDITY_WITHIN_LIMIT'
        : order.timeInForce === 'FOK' && displayed.filledQuantity.lessThan(order.quantity)
          ? 'FOK_NOT_FULLY_FILLABLE'
          : order.side === 'BUY'
            ? 'ASKS_TAKEN_BY_OTHER_ENTRIES'
            : 'BIDS_TAKEN_BY_OTHER_EXITS',
    };
  }

  const fills: SimulatedFill[] = walk.slices.map((s, i) => ({
    sequence: i + 1,
    price: s.price,
    quantity: s.quantity,
    liquidity: 'TAKER',
    fees: computeFees(feeSchedule, 'TAKER', s.price, s.quantity),
  }));
  const avg = walk.averagePrice!;
  const best = displayed.bestPrice!;
  const slippage = order.side === 'BUY' ? avg.minus(best) : best.minus(avg);
  const statusPath: OrderStatus[] = ['SUBMITTING'];
  if (fills.length > 1 || !fullyFillable) statusPath.push('PARTIALLY_FILLED');
  statusPath.push(fullyFillable ? 'FILLED' : 'CANCELLED');
  return {
    ...base,
    finalStatus: fullyFillable ? 'FILLED' : 'CANCELLED',
    statusPath,
    fills,
    filledQuantity: walk.filledQuantity,
    remainingQuantity: order.quantity.minus(walk.filledQuantity),
    averagePrice: avg,
    slippagePerUnit: slippage,
    cancelReason: fullyFillable ? null : 'IOC_REMAINDER_CANCELLED',
  };
}
