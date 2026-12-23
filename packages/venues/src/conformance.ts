import {
  CanonicalMarket,
  dec,
  OrderBookSnapshot,
  OrderCapabilityProfile,
  FeeSchedule,
} from '@synodos/domain';
import type { MarketDataProvider } from './provider';

// A market-data provider is read-only and account-free: it may not expose order, account, credential,
// signing or fund-movement capabilities of any kind (the venue-authorization model keeps those in a
// separate, future, gated connector).
const FORBIDDEN_EXECUTION_METHODS = [
  'placeOrder',
  'submitOrder',
  'amendOrder',
  'cancelOrder',
  'closePosition',
  'getAccountSnapshot',
  'getBalances',
  'getPositions',
  'connectAccount',
  'authorize',
  'login',
  'setCredentials',
  'getApiKey',
  'signOrder',
  'signTransaction',
  'signMessage',
  'withdraw',
  'deposit',
  'transfer',
];

/**
 * Provider conformance harness (SYN-10). Every adapter — mock or real — must return no failures before
 * it can be registered. Returns human-readable failures instead of throwing so CI can report all of them.
 */
export async function checkProviderConformance(provider: MarketDataProvider): Promise<string[]> {
  const failures: string[] = [];
  for (const m of FORBIDDEN_EXECUTION_METHODS) {
    if (m in provider)
      failures.push(`provider exposes execution/account method "${m}" on a read-only port`);
  }
  const markets = await provider.discoverMarkets();
  if (markets.length === 0) failures.push('discoverMarkets returned no markets');
  for (const market of markets) {
    const parsed = CanonicalMarket.safeParse(market);
    if (!parsed.success) {
      failures.push(
        `${market.marketId}: invalid canonical market (${parsed.error.issues[0]?.message})`,
      );
      continue;
    }
    if (market.venue !== provider.venue) failures.push(`${market.marketId}: venue mismatch`);
    if (market.provenance.dataClass !== provider.dataClass)
      failures.push(`${market.marketId}: provenance dataClass mismatch`);
    if (!FeeSchedule.safeParse(await provider.getFeeSchedule(market.marketId)).success)
      failures.push(`${market.marketId}: invalid fee schedule`);
    const profile = await provider.getCapabilityProfile(market.marketId);
    if (!OrderCapabilityProfile.safeParse(profile).success)
      failures.push(`${market.marketId}: invalid capability profile`);
    if (profile.instrumentFamily !== market.instrumentFamily)
      failures.push(`${market.marketId}: profile family mismatch`);
    for (const outcome of market.outcomes) {
      const book = await provider.getOrderBook(market.marketId, outcome.outcomeId);
      // Exits share the bids of one snapshot id (ADR-007). A new id for the same book would offer its bids
      // again; one id for two books would mix up theirs.
      const again = await provider.getOrderBook(market.marketId, outcome.outcomeId);
      const contents = (b: OrderBookSnapshot) =>
        JSON.stringify([b.provenance.sequence, b.bids, b.asks]);
      if ((again.snapshotId === book.snapshotId) !== (contents(again) === contents(book)))
        failures.push(
          `${market.marketId}/${outcome.outcomeId}: snapshot id does not identify the book`,
        );
      if (!OrderBookSnapshot.safeParse(book).success) {
        failures.push(`${market.marketId}/${outcome.outcomeId}: invalid book`);
        continue;
      }
      for (let i = 1; i < book.bids.length; i += 1) {
        if (!dec(book.bids[i]!.price).lessThan(dec(book.bids[i - 1]!.price)))
          failures.push(`${market.marketId}/${outcome.outcomeId}: bids not descending`);
      }
      for (let i = 1; i < book.asks.length; i += 1) {
        if (!dec(book.asks[i]!.price).greaterThan(dec(book.asks[i - 1]!.price)))
          failures.push(`${market.marketId}/${outcome.outcomeId}: asks not ascending`);
      }
      if (
        book.bids[0] &&
        book.asks[0] &&
        !dec(book.bids[0].price).lessThan(dec(book.asks[0].price))
      ) {
        failures.push(`${market.marketId}/${outcome.outcomeId}: crossed book`);
      }
      if (book.provenance.dataClass !== provider.dataClass)
        failures.push(`${market.marketId}/${outcome.outcomeId}: book provenance mismatch`);
    }
  }
  return failures;
}
