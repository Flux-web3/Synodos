import type { TimeInForce } from '../capability/profile';
import type { BookLevel } from '../contracts/market';
import { ACCOUNTING_SCALE, dec, Decimal, ONE, ZERO } from '../decimal';
import { walkBook } from './book';

/**
 * Shared buyers (ADR-007, fill model v2). All exits on one book snapshot sell into the same bids, so each
 * bid is given away once: an exit is allocated its own part of what earlier exits left over, and can later
 * be filled with that part only.
 */

/**
 * The bids that are left: displayed quantity × haircut − `taken`, per price, never below zero. `taken` may
 * list a price more than once, and may exceed the bid (fill model v1 could sell one bid twice). Rounded
 * down to what can be recorded.
 */
export function remainingBids(
  bids: readonly BookLevel[],
  taken: readonly BookLevel[],
  depthHaircut: Decimal = ONE,
): BookLevel[] {
  const used = new Map<string, Decimal>();
  for (const t of taken) {
    const price = dec(t.price).toFixed();
    used.set(price, (used.get(price) ?? ZERO).plus(dec(t.quantity)));
  }
  return bids.flatMap((b) => {
    const left = dec(b.quantity)
      .times(depthHaircut)
      .minus(used.get(dec(b.price).toFixed()) ?? ZERO)
      .toDecimalPlaces(ACCOUNTING_SCALE, Decimal.ROUND_DOWN);
    return left.greaterThan(0) ? [{ price: b.price, quantity: left.toFixed() }] : [];
  });
}

/**
 * The part of the remaining bids that one exit gets: best price first, never below its limit, never more
 * than it sells. An all-or-nothing order (FOK) that cannot be filled completely takes nothing away from
 * later exits.
 */
export function allocateBids(
  remaining: readonly BookLevel[],
  exit: { quantity: Decimal; limitPrice: Decimal; timeInForce: TimeInForce },
): BookLevel[] {
  const walk = walkBook(remaining, 'SELL', exit.quantity, exit.limitPrice);
  if (exit.timeInForce === 'FOK' && walk.filledQuantity.lessThan(exit.quantity)) return [];
  return walk.slices.map((s) => ({ price: s.price.toFixed(), quantity: s.quantity.toFixed() }));
}
