import { money } from './format';
import type { Portfolio } from './types';

/** Why an open position has no price (API reason codes). */
const UNPRICED: Record<string, string> = {
  PRICE_UNAVAILABLE: 'price could not be read',
  PRICE_STALE: 'price too old',
  FEES_UNKNOWN: 'exit fees unknown',
  DISPLAY_NOT_PERMITTED: 'price may not be shown',
  NO_BIDS: 'no buyers',
};
export const unpricedText = (reason?: string) =>
  UNPRICED[reason ?? ''] ?? UNPRICED.PRICE_UNAVAILABLE!;

/** A total with a missing price is said to be unavailable; it is never shown as a number. */
export const totalText = (value: string | null) => (value === null ? 'Unavailable' : money(value));

export function coverageText(u: Portfolio['unrealizedPnl']): string | null {
  if (u.unpricedPositions > 0)
    return `${u.unpricedPositions} of ${u.openPositions} open positions have no price`;
  if (u.partiallyPricedPositions > 0)
    return `Partial valuation: ${u.partiallyPricedPositions} of ${u.openPositions} open positions cannot be sold in full; the rest is counted as $0`;
  return null;
}
