import { Decimal, ZERO } from '../decimal';
import { walkBook } from '../execution/book';
import type { BookLevel } from '../contracts/market';

/**
 * Protective stop of a LONG position in one outcome token (YES or NO; both are bought at the ask and can
 * only be left by selling into that token's OWN bids; there are no short positions).
 *
 *   reference = min(best bid, best ask)          the price the exit monitor watches
 *   stop      = floorToTick(reference) − distanceTicks × tick
 *
 * The monitor sells once `bid ≤ stop`, so the distance has to be measured on the bid. Measured from the
 * ask it contains the spread, and with a spread of `distanceTicks` the stop IS the current bid.
 * Any entry fill is at or above the best ask, so `min` also keeps the stop below the fill and below the
 * lower side of a crossed book. Rounding goes down: the distance is never less than asked for.
 *
 * No stop is returned (never a clamped one) when there is no bid, or no room above zero: the lowest
 * price anything can be sold at is one tick.
 */
export type ProtectiveStop =
  { price: Decimal; reason: null } | { price: null; reason: 'NO_BID_DEPTH' | 'NO_ROOM_FOR_STOP' };

export function protectiveStop(a: {
  bestBid: Decimal | null;
  bestAsk: Decimal | null;
  tickSize: Decimal;
  distanceTicks: number;
}): ProtectiveStop {
  if (!Number.isInteger(a.distanceTicks) || a.distanceTicks < 1)
    throw new RangeError('a protective stop needs a distance of at least one tick');
  if (!a.bestBid) return { price: null, reason: 'NO_BID_DEPTH' };
  const reference = a.bestAsk ? Decimal.min(a.bestBid, a.bestAsk) : a.bestBid;
  const price = reference.dividedBy(a.tickSize).floor().minus(a.distanceTicks).times(a.tickSize);
  return price.lessThan(a.tickSize)
    ? { price: null, reason: 'NO_ROOM_FOR_STOP' }
    : { price, reason: null };
}

/**
 * Protective stop of a Probability signal: a loss budget per contract, measured from the price paid.
 *
 *   stop = floorToTick(average entry price − distance)
 *
 * The thesis is about the outcome, not the next ticks, so the distance starts at the entry and not at the
 * bid; it therefore has to hold the spread too, which `STOP_BELOW_BID` checks on the book of the entry.
 * A result under one tick is no stop. Raising it to one tick would be a different, unplanned risk, and
 * with a bid of one tick it is a stop that is already reached.
 */
export function entryLossStop(a: {
  averageEntryPrice: Decimal;
  distance: Decimal;
  tickSize: Decimal;
}): ProtectiveStop {
  if (a.distance.lessThanOrEqualTo(0)) throw new RangeError('a loss budget must be positive');
  const price = a.averageEntryPrice
    .minus(a.distance)
    .dividedBy(a.tickSize)
    .floor()
    .times(a.tickSize);
  return price.lessThan(a.tickSize)
    ? { price: null, reason: 'NO_ROOM_FOR_STOP' }
    : { price, reason: null };
}

/** Share of `quantity` that the bids at or above the stop could absorb: what the stop can protect. */
export function exitDepthRatio(
  bids: readonly BookLevel[],
  quantity: Decimal,
  stop: Decimal,
): Decimal {
  if (quantity.lessThanOrEqualTo(0) || bids.length === 0) return ZERO;
  return walkBook(bids, 'SELL', quantity, stop).filledQuantity.dividedBy(quantity);
}
