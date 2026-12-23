import {
  combineRightsDecisions,
  dec,
  evaluateDataRights,
  remainingLevels,
  toDecimalString,
  valueSharedPositions,
  type BookLevel,
  type FeeSchedule,
  type OrderBookSnapshot,
  type PositionState,
  type PositionValuation,
  type RiskPolicy,
  type VenueDataRightsPolicy,
} from '@synodos/domain';
import { withTimeout, type MarketDataProvider } from '@synodos/venues';

/** Requests to the market-data provider in flight for one portfolio. */
const MAX_PARALLEL_QUOTES = 8;

export interface OpenPositionRow {
  report_id: string;
  market_id: string;
  outcome_id: string;
  quantity: string;
  cost_basis: string;
  realized_pnl: string;
  fees_paid: string;
}
export const positionState = (p: OpenPositionRow): PositionState => ({
  quantity: dec(p.quantity),
  costBasis: dec(p.cost_basis),
  realizedPnl: dec(p.realized_pnl),
  feesPaid: dec(p.fees_paid),
});

export interface ValuedPosition {
  valuation: PositionValuation;
  /** Only present when the price was used. */
  provenance: OrderBookSnapshot['provenance'] | null;
}

type Quote = { book: OrderBookSnapshot; fees: FeeSchedule } | null;

/** A valuation shows the user something derived from the venue's current book. */
function mayShow(policy: VenueDataRightsPolicy | null, provider: MarketDataProvider, at: Date) {
  const uses = [
    { purpose: 'DERIVED_ANALYTICS', form: 'DERIVED' },
    { purpose: 'CUSTOMER_DISPLAY', form: 'NORMALIZED' },
  ] as const;
  return (
    combineRightsDecisions(
      uses.map((u) =>
        evaluateDataRights(policy, { venue: provider.venue, category: 'ORDER_BOOKS', ...u, at }),
      ),
    ).outcome === 'ALLOW'
  );
}

/**
 * Values open positions at current bids. `positions` must hold EVERY open position of the portfolio in the
 * outcomes it contains: they share one order book and its bids are counted once. Bids that recorded exits
 * already used (`taken`, by snapshot id) are gone here as they are for the next exit. A failed, stale or
 * unlicensed price is UNAVAILABLE with a reason, never zero.
 */
export async function valuePositions(
  deps: { provider: MarketDataProvider; timeoutMs: number; now: () => Date },
  positions: readonly OpenPositionRow[],
  taken: ReadonlyMap<string, readonly BookLevel[]>,
  rights: VenueDataRightsPolicy | null,
  policy: Pick<RiskPolicy, 'maxQuoteAgeMs'>,
): Promise<Map<string, ValuedPosition>> {
  const { provider, timeoutMs } = deps;
  const result = new Map<string, ValuedPosition>();
  if (!mayShow(rights, provider, deps.now())) {
    for (const p of positions)
      result.set(p.report_id, {
        valuation: { kind: 'UNAVAILABLE', reason: 'DISPLAY_NOT_PERMITTED' },
        provenance: null,
      });
    return result;
  }

  const key = (p: OpenPositionRow) => JSON.stringify([p.market_id, p.outcome_id]);
  const queue = [...new Map(positions.map((p) => [key(p), p])).entries()];
  const quotes = new Map<string, Quote>();
  const fetchNext = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [k, p] = next;
      try {
        const [book, fees] = await Promise.all([
          withTimeout(provider.venue, timeoutMs, () =>
            provider.getOrderBook(p.market_id, p.outcome_id),
          ),
          withTimeout(provider.venue, timeoutMs, () => provider.getFeeSchedule(p.market_id)),
        ]);
        quotes.set(k, { book, fees });
      } catch {
        quotes.set(k, null);
      }
    }
  };
  await Promise.all(Array.from({ length: MAX_PARALLEL_QUOTES }, fetchNext));

  const now = deps.now();
  const byOutcome = new Map<string, OpenPositionRow[]>();
  for (const p of positions) byOutcome.set(key(p), [...(byOutcome.get(key(p)) ?? []), p]);
  for (const [k, held] of byOutcome) {
    const q = quotes.get(k) ?? null;
    let valuations: ReadonlyMap<string, PositionValuation> = new Map();
    if (q) {
      try {
        valuations = valueSharedPositions(
          held.map((p) => ({ id: p.report_id, quantity: dec(p.quantity) })),
          {
            bids: remainingLevels(q.book.bids, taken.get(q.book.snapshotId) ?? []),
            receivedAt: q.book.provenance.receivedAt,
          },
          q.fees,
          { now, maxQuoteAgeMs: policy.maxQuoteAgeMs },
        );
      } catch {
        // A malformed book or fee schedule is an unusable price for this outcome only.
      }
    }
    for (const p of held) {
      const valuation = valuations.get(p.report_id) ?? {
        kind: 'UNAVAILABLE',
        reason: 'PRICE_UNAVAILABLE',
      };
      result.set(p.report_id, {
        valuation,
        provenance: valuation.kind === 'PRICED' ? q!.book.provenance : null,
      });
    }
  }
  return result;
}

/** How one open position is shown: an estimate with its price time, or unavailable with the reason. */
export function markView(position: OpenPositionRow, v: ValuedPosition | undefined) {
  if (v?.valuation.kind !== 'PRICED' || !v.provenance)
    return {
      kind: 'UNAVAILABLE' as const,
      reason: v?.valuation.kind === 'UNAVAILABLE' ? v.valuation.reason : 'PRICE_UNAVAILABLE',
    };
  const { saleValue, partial } = v.valuation;
  return {
    kind: 'ESTIMATE' as const,
    asOf: v.provenance.receivedAt,
    dataClass: v.provenance.dataClass,
    liquidationValue: toDecimalString(saleValue),
    unrealizedPnl: toDecimalString(saleValue.minus(positionState(position).costBasis)),
    fullyLiquidatable: !partial,
  };
}
