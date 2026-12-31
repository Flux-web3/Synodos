import { dec, type Decimal } from '@synodos/domain';

/**
 * What one contract of an outcome pays if it wins, from the stored market. A market that does not say it
 * cannot be settled: the amount is never assumed (fail closed).
 */
export function payoutIfTrue(
  marketId: string,
  canonical: { outcomes: { outcomeId: string; payoutIfTrue?: string }[] },
  outcomeId: string,
): Decimal {
  const payout = canonical.outcomes.find((o) => o.outcomeId === outcomeId)?.payoutIfTrue;
  if (payout === undefined || payout === null)
    throw new Error(`market ${marketId} states no payout for outcome ${outcomeId}`);
  return dec(payout);
}
