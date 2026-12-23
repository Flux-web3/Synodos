import type {
  CanonicalMarket,
  FeeSchedule,
  MarketStatus,
  OrderBookSnapshot,
  OrderCapabilityProfile,
  PricePoint,
  VenueId,
} from '@synodos/domain';

export interface MarketFilter {
  category?: string;
  status?: MarketStatus;
  search?: string;
}

export interface ResolutionInfo {
  marketId: string;
  status: MarketStatus;
  resolvedOutcomeId: string | null;
  resolutionSource: string;
  rulesHash: string;
}

/**
 * Read-only market-data port. Deliberately has NO order placement, cancellation or account methods:
 * execution lives behind a separate paper-only port in the API (ADR-010).
 */
export interface MarketDataProvider {
  readonly venue: VenueId;
  /** SYNTHETIC providers must never be presented as live market data. */
  readonly dataClass: 'SYNTHETIC' | 'VENUE_API';
  discoverMarkets(filter?: MarketFilter): Promise<CanonicalMarket[]>;
  getMarket(marketId: string): Promise<CanonicalMarket | null>;
  getOrderBook(marketId: string, outcomeId: string): Promise<OrderBookSnapshot>;
  getMarketStatus(marketId: string): Promise<MarketStatus>;
  /**
   * The answer of the venue itself, for each call: never from a cache or a stored copy, or an outage would go
   * unnoticed. No answer, a refusal (rights, rate limit) and maintenance are errors, not "not found".
   */
  getResolution(marketId: string): Promise<ResolutionInfo>;
  getPriceHistory(marketId: string, outcomeId: string, from: Date, to: Date): Promise<PricePoint[]>;
  getFeeSchedule(marketId: string): Promise<FeeSchedule>;
  getCapabilityProfile(marketId: string): Promise<OrderCapabilityProfile>;
}

export class ProviderUnavailableError extends Error {
  constructor(venue: string, cause?: unknown) {
    super(`Market data provider ${venue} is unavailable`, { cause });
    this.name = 'ProviderUnavailableError';
  }
}

export class MarketNotFoundError extends Error {
  constructor(marketId: string) {
    super(`Market ${marketId} not found`);
    this.name = 'MarketNotFoundError';
  }
}

/**
 * Wraps a provider call with an explicit timeout. No retries here: callers decide, and retries must be
 * bounded (brief §7 Reliability).
 */
export async function withTimeout<T>(venue: string, ms: number, fn: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ProviderUnavailableError(venue, new Error(`timeout after ${ms}ms`))),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
