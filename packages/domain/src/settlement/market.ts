import { ACCOUNTING_SCALE, Decimal, ZERO } from '../decimal';

/**
 * Market settlement arithmetic (SYN-52). Pure and exact; the API persists what these functions return.
 *
 * Accounting equations (cost basis includes capitalised entry fees, see applyFill):
 *   RESOLVED, held outcome won   payout = quantity × payoutIfTrue      realized = payout − costBasis
 *   RESOLVED, held outcome lost  payout = 0                            realized = −costBasis
 *   VOID                         payout = costBasis (refund)           realized = 0
 * The settlement basis (quantity, costBasis) is frozen at FIRST settlement. A later correction computes
 * the target payout under the new effective resolution from that same basis and posts only the
 * difference:  delta = target − Σ payouts already posted.
 *   first settlement   cash = payout            realized = payout − costBasis
 *   each correction    cash = delta             realized = delta   (the basis no longer changes)
 * Hence for a closed report  Σ ledger(report) = position.realized_pnl  at all times.
 */
export type EffectiveResolution =
  { status: 'RESOLVED'; outcomeId: string } | { status: 'VOID' } | { status: 'DISPUTED' };

export interface SettlementBasis {
  /** The outcome this position holds. */
  outcomeId: string;
  quantity: Decimal;
  costBasis: Decimal;
  payoutIfTrue: Decimal;
}

export interface SettlementTarget {
  basis: 'WON' | 'LOST' | 'VOID';
  payout: Decimal;
  realizedPnl: Decimal;
}

/** The total a position should have been paid under `r`; null while disputed (fail closed: no money). */
export function settlementTarget(
  b: SettlementBasis,
  r: EffectiveResolution,
): SettlementTarget | null {
  if (b.quantity.lessThanOrEqualTo(0)) throw new RangeError('settlement quantity must be positive');
  if (b.costBasis.lessThan(0)) throw new RangeError('cost basis must be non-negative');
  if (r.status === 'DISPUTED') return null;
  if (r.status === 'VOID') return { basis: 'VOID', payout: b.costBasis, realizedPnl: ZERO };
  const won = r.outcomeId === b.outcomeId;
  const payout = won
    ? b.payoutIfTrue.times(b.quantity).toDecimalPlaces(ACCOUNTING_SCALE, Decimal.ROUND_HALF_EVEN)
    : ZERO;
  return { basis: won ? 'WON' : 'LOST', payout, realizedPnl: payout.minus(b.costBasis) };
}

/** Cash (= realized P&L) to post so that total payouts equal the target. */
export function settlementDelta(target: SettlementTarget, alreadyPaid: Decimal): Decimal {
  return target.payout.minus(alreadyPaid);
}
