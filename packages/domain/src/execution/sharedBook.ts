import type { TimeInForce } from '../capability/profile';
import type { BookLevel } from '../contracts/market';
import { ACCOUNTING_SCALE, dec, Decimal, ONE, ZERO } from '../decimal';
import { walkBook } from './book';

/**
 * Shared liquidity (ADR-007). All paper orders on one book snapshot, whoever places them, use the same
 * offers, so each level is given away once: an order is allocated its own part of what earlier orders left
 * over, and can later be filled with that part only. Exits share the bids, entries share the asks.
 */

/**
 * What is left of one side: displayed quantity × haircut − `taken`, per price, never below zero. `taken`
 * may list a price more than once, and may exceed the level (earlier fill models could use one level
 * twice). Rounded down to what can be recorded.
 */
export function remainingLevels(
  levels: readonly BookLevel[],
  taken: readonly BookLevel[],
  depthHaircut: Decimal = ONE,
): BookLevel[] {
  const used = new Map<string, Decimal>();
  for (const t of taken) {
    const price = dec(t.price).toFixed();
    used.set(price, (used.get(price) ?? ZERO).plus(dec(t.quantity)));
  }
  return levels.flatMap((l) => {
    const left = dec(l.quantity)
      .times(depthHaircut)
      .minus(used.get(dec(l.price).toFixed()) ?? ZERO)
      .toDecimalPlaces(ACCOUNTING_SCALE, Decimal.ROUND_DOWN);
    return left.greaterThan(0) ? [{ price: l.price, quantity: left.toFixed() }] : [];
  });
}

/**
 * The part of the remaining levels that one order gets: best price first, never beyond its limit, never
 * more than it wants. An all-or-nothing order (FOK) that cannot be filled completely takes nothing away
 * from later orders.
 */
export function allocateLevels(
  remaining: readonly BookLevel[],
  order: {
    side: 'BUY' | 'SELL';
    quantity: Decimal;
    limitPrice: Decimal;
    timeInForce: TimeInForce;
  },
): BookLevel[] {
  const walk = walkBook(remaining, order.side, order.quantity, order.limitPrice);
  if (order.timeInForce === 'FOK' && walk.filledQuantity.lessThan(order.quantity)) return [];
  return walk.slices.map((s) => ({ price: s.price.toFixed(), quantity: s.quantity.toFixed() }));
}
