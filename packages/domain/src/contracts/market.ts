import { z } from 'zod';
import { DecimalString, IsoDateTime, Provenance, VenueId } from './common';

/**
 * Instrument families. Only BINARY_OUTCOME is supported by the Sprint 0 engines. Other families are
 * declared so adapters can classify contracts honestly; engines reject them (fail closed) rather than
 * coerce them into a binary model (Notion 03 §VenueAdapter).
 */
export const InstrumentFamily = z.enum([
  'BINARY_OUTCOME',
  'MULTI_OUTCOME_NEGATIVE_RISK',
  'SPORTS_MONEYLINE',
  'SPORTS_PARLAY',
  'ATOMIC_COMBO',
  'SCALAR',
]);
export type InstrumentFamily = z.infer<typeof InstrumentFamily>;
export const SUPPORTED_INSTRUMENT_FAMILIES: readonly InstrumentFamily[] = ['BINARY_OUTCOME'];

export const MarketStatus = z.enum(['OPEN', 'HALTED', 'CLOSED', 'RESOLVED', 'VOIDED']);
export type MarketStatus = z.infer<typeof MarketStatus>;

export const Outcome = z.object({
  outcomeId: z.string().min(1),
  label: z.string().min(1),
  venueOutcomeId: z.string().min(1),
  /** Settlement payout per contract if this outcome resolves true, in collateral units. */
  payoutIfTrue: DecimalString,
});
export type Outcome = z.infer<typeof Outcome>;

export const ResolutionRules = z.object({
  source: z.string().min(1),
  rulesText: z.string().min(1),
  rulesHash: z.string().regex(/^[a-f0-9]{64}$/),
  rulesVersion: z.string().min(1),
});

export const CanonicalMarket = z.object({
  marketId: z.string().min(1),
  eventId: z.string().min(1),
  venue: VenueId,
  venueMarketId: z.string().min(1),
  question: z.string().min(1),
  category: z.string().min(1),
  instrumentFamily: InstrumentFamily,
  outcomes: z.array(Outcome).min(2),
  collateralAsset: z.string().min(1),
  tickSize: DecimalString,
  status: MarketStatus,
  openTime: IsoDateTime,
  closeTime: IsoDateTime,
  resolveTime: IsoDateTime.nullable(),
  resolution: ResolutionRules,
  resolvedOutcomeId: z.string().nullable(),
  provenance: Provenance,
});
export type CanonicalMarket = z.infer<typeof CanonicalMarket>;

export const BookLevel = z.object({ price: DecimalString, quantity: DecimalString });
export type BookLevel = z.infer<typeof BookLevel>;

/** Order book for ONE outcome token. YES and NO books are independent (never infer NO from YES). */
export const OrderBookSnapshot = z.object({
  snapshotId: z.string().min(1),
  marketId: z.string().min(1),
  outcomeId: z.string().min(1),
  /** Best (highest) bid first. */
  bids: z.array(BookLevel),
  /** Best (lowest) ask first. */
  asks: z.array(BookLevel),
  provenance: Provenance,
});
export type OrderBookSnapshot = z.infer<typeof OrderBookSnapshot>;

export const PricePoint = z.object({
  timestamp: IsoDateTime,
  bestBid: DecimalString.nullable(),
  bestAsk: DecimalString.nullable(),
  lastTrade: DecimalString.nullable(),
});
export type PricePoint = z.infer<typeof PricePoint>;
