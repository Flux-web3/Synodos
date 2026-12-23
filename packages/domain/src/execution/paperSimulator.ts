import type { BookLevel, OrderBookSnapshot } from '../contracts/market';
import type { OrderCapabilityProfile, OrderRequest } from '../capability/profile';
import { validateOrderAgainstProfile } from '../capability/profile';
import { ONE, type Decimal } from '../decimal';
import type { OrderStatus } from '../orders/stateMachine';
import { walkBook } from './book';
import { computeFees, type FeeLine, type FeeSchedule } from './fees';

/**
 * v2: a sell is filled only with the bids allocated to it (sharedBids.ts); v1 let every sell use the whole
 * book again. Buying is the same in both. Fills recorded by v1 keep their version.
 */
export const PAPER_FILL_MODEL_VERSION = 'paper-book-walk-v2';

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
 * A BUY walks the asks of the book. A SELL walks `allocatedBids`, its own part of the shared bids with the
 * depth haircut already applied; without an allocation it is refused. The book is then only the reference
 * for slippage and for the reason why less was sold.
 */
export function simulateTakerOrder(args: {
  order: OrderRequest;
  book: OrderBookSnapshot;
  /** null for a BUY. */
  allocatedBids: readonly BookLevel[] | null;
  profile: OrderCapabilityProfile;
  feeSchedule: FeeSchedule;
  assumptions: PaperAssumptions;
}): SimulationResult {
  const { order, book, allocatedBids, profile, feeSchedule, assumptions } = args;
  const check = validateOrderAgainstProfile(order, profile);
  if (!check.ok) throw new CapabilityRejectedError(check.violations);
  if (order.timeInForce !== 'IOC' && order.timeInForce !== 'FOK') {
    throw new CapabilityRejectedError(['TIME_IN_FORCE_NOT_SIMULATED']);
  }
  if (order.side === 'SELL' && !allocatedBids)
    throw new Error('a sell can only be filled with the bids allocated to it');
  const displayed = walkBook(
    order.side === 'BUY' ? book.asks : book.bids,
    order.side,
    order.quantity,
    order.limitPrice,
    assumptions.depthHaircut ?? ONE,
  );
  const walk =
    order.side === 'BUY'
      ? displayed
      : walkBook(allocatedBids!, 'SELL', order.quantity, order.limitPrice);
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
