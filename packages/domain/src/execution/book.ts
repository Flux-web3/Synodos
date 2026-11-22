import type { BookLevel } from '../contracts/market';
import { dec, min, sum, ZERO, ONE, type Decimal } from '../decimal';

export interface FillSlice {
  price: Decimal;
  quantity: Decimal;
}

export interface BookWalkResult {
  slices: FillSlice[];
  filledQuantity: Decimal;
  notional: Decimal;
  /** Null when nothing could be filled. */
  averagePrice: Decimal | null;
  /** Best price on the walked side at decision time (null if side is empty). */
  bestPrice: Decimal | null;
}

/**
 * Walk one side of the book for `quantity`, never crossing `limitPrice`.
 * BUY consumes asks (ascending price, must be <= limit); SELL consumes bids (descending, >= limit).
 * `depthHaircut` (0–1] scales displayed depth to model that not all displayed size is obtainable.
 */
export function walkBook(
  levels: readonly BookLevel[],
  side: 'BUY' | 'SELL',
  quantity: Decimal,
  limitPrice: Decimal,
  depthHaircut: Decimal = ONE,
): BookWalkResult {
  if (quantity.lessThanOrEqualTo(0)) throw new RangeError('quantity must be positive');
  if (depthHaircut.lessThanOrEqualTo(0) || depthHaircut.greaterThan(1)) {
    throw new RangeError('depthHaircut must be in (0, 1]');
  }
  assertSorted(levels, side);
  const slices: FillSlice[] = [];
  let remaining = quantity;
  for (const level of levels) {
    if (remaining.isZero()) break;
    const price = dec(level.price);
    const crosses =
      side === 'BUY' ? price.lessThanOrEqualTo(limitPrice) : price.greaterThanOrEqualTo(limitPrice);
    if (!crosses) break;
    const available = dec(level.quantity).times(depthHaircut);
    if (available.lessThanOrEqualTo(0)) continue;
    const take = min(available, remaining);
    slices.push({ price, quantity: take });
    remaining = remaining.minus(take);
  }
  const filledQuantity = sum(slices.map((s) => s.quantity));
  const notional = sum(slices.map((s) => s.price.times(s.quantity)));
  const first = levels[0];
  return {
    slices,
    filledQuantity,
    notional,
    averagePrice: filledQuantity.isZero() ? null : notional.dividedBy(filledQuantity),
    bestPrice: first ? dec(first.price) : null,
  };
}

function assertSorted(levels: readonly BookLevel[], side: 'BUY' | 'SELL'): void {
  for (let i = 1; i < levels.length; i += 1) {
    const prev = dec(levels[i - 1]!.price);
    const cur = dec(levels[i]!.price);
    const ok = side === 'BUY' ? cur.greaterThan(prev) : cur.lessThan(prev);
    if (!ok) throw new Error(`Book side for ${side} is not strictly sorted best-first`);
  }
}

export interface BookMetrics {
  bestBid: Decimal | null;
  bestAsk: Decimal | null;
  spread: Decimal | null;
  mid: Decimal | null;
  bidDepth: Decimal;
  askDepth: Decimal;
  /** (bidDepth − askDepth) / (bidDepth + askDepth). Descriptive only, not a signal (Notion 04 §6). */
  imbalance: Decimal | null;
}

export function bookMetrics(
  bids: readonly BookLevel[],
  asks: readonly BookLevel[],
  levels = 5,
): BookMetrics {
  const bestBid = bids[0] ? dec(bids[0].price) : null;
  const bestAsk = asks[0] ? dec(asks[0].price) : null;
  const bidDepth = sum(bids.slice(0, levels).map((l) => dec(l.quantity)));
  const askDepth = sum(asks.slice(0, levels).map((l) => dec(l.quantity)));
  const total = bidDepth.plus(askDepth);
  return {
    bestBid,
    bestAsk,
    spread: bestBid && bestAsk ? bestAsk.minus(bestBid) : null,
    mid: bestBid && bestAsk ? bestAsk.plus(bestBid).dividedBy(2) : null,
    bidDepth,
    askDepth,
    imbalance: total.isZero() ? null : bidDepth.minus(askDepth).dividedBy(total),
  };
}

export { ZERO };
