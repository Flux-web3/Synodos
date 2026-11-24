import type { OrderBookSnapshot } from '../contracts/market';
import type { FeeSchedule } from '../execution/fees';
import type { OrderCapabilityProfile } from '../capability/profile';
import type { RightsDecision } from '../rights/dataRights';
import { canonicalJson, sha256Hex } from '../reports/integrity';
import type { MatchResult } from './eventSemantics';
import type { ScalpEvaluation, ValueEvaluation } from './strategies';

/**
 * SignalVenueAction (Notion 17, "Venue-specific action plan"): one immutable, venue-specific plan per
 * signal version × matched listing. Every number comes from THAT venue's own book, fee schedule and
 * capability profile; levels are never copied from another venue.
 */

export const VENUE_ACTION_VERSION = 'signal-venue-action-v1';

export class VenueIsolationError extends Error {
  constructor(detail: string) {
    super(`venue isolation violated: ${detail}`);
    this.name = 'VenueIsolationError';
  }
}

export interface ListingRef {
  listingId: string;
  venueId: string;
  marketId: string;
  outcomeId: string;
  venueMarketId: string;
  termsHash: string;
}

export interface SignalVenueActionPlan {
  schema: typeof VENUE_ACTION_VERSION;
  signalId: string;
  signalVersion: number;
  listing: ListingRef;
  match: {
    grade: MatchResult['grade'];
    actionable: boolean;
    reasons: string[];
    matcherVersion: string;
  };
  status: 'ACTIONABLE' | 'NO_TRADE';
  reasonCodes: string[];
  entry: { maxPrice: string | null; limitPrice: string | null; bestAskAtGeneration: string | null };
  exit: { targetPrice: string | null; bestBidAtGeneration: string | null };
  stop: { price: string | null };
  maxHoldSeconds: number;
  expiresAt: string;
  costs: {
    feeScheduleId: string;
    feeScheduleVersion: string;
    expectedFeesPerUnit: string | null;
    spread: string | null;
    expectedSlippagePerUnit: string | null;
  };
  liquidity: { plannedQuantity: string; expectedFillRatio: string; bookLevels: number };
  constraints: {
    tickSize: string;
    minQuantity: string;
    quantityStep: string;
    profileId: string;
    profileVersion: string;
  };
  economics: Record<string, string | null>;
  source: { snapshotId: string; sourceTimestamp: string; receivedAt: string; dataClass: string };
  rights: {
    outcome: RightsDecision['outcome'];
    reasonCodes: string[];
    policyId: string | null;
    policyVersion: string | null;
  };
  /** Separate capability states (Notion 17 §4). */
  listingFound: true;
  userEligibility: 'UNKNOWN';
  orderExecutability: 'NOT_AVAILABLE_IN_MVP';
  simulation: { approximate: boolean; notes: string[] };
}

export const venueActionHash = (p: SignalVenueActionPlan) => sha256Hex(canonicalJson(p));

const s = (d: { toString(): string } | null | undefined) =>
  d === null || d === undefined ? null : d.toString();

export function buildSignalVenueAction(a: {
  signalId: string;
  signalVersion: number;
  signalActionable: boolean;
  signalReasonCodes: string[];
  listing: ListingRef;
  match: MatchResult;
  book: OrderBookSnapshot;
  oppositeBook?: OrderBookSnapshot;
  feeSchedule: FeeSchedule;
  profile: OrderCapabilityProfile;
  rights: RightsDecision;
  /** Venue the rights decision was evaluated for (must be the listing's venue). */
  rightsVenue: string;
  evaluation: ({ kind: 'VALUE' } & ValueEvaluation) | ({ kind: 'SCALP' } & ScalpEvaluation);
  plannedQuantity: string;
  maxHoldSeconds: number;
  expiresAt: string;
  now: Date;
  maxQuoteAgeMs: number;
  /** Whether the book carries real depth at decision time (synthetic fixtures do; historical replays may not). */
  depthIsObserved: boolean;
}): SignalVenueActionPlan {
  // Isolation guards: inputs must all belong to this listing's venue/market/outcome.
  if (a.book.marketId !== a.listing.marketId || a.book.outcomeId !== a.listing.outcomeId)
    throw new VenueIsolationError(
      `book ${a.book.marketId}/${a.book.outcomeId} is not listing ${a.listing.marketId}/${a.listing.outcomeId}`,
    );
  if (a.feeSchedule.venue !== a.listing.venueId)
    throw new VenueIsolationError(
      `fee schedule of ${a.feeSchedule.venue} used for ${a.listing.venueId}`,
    );
  if (a.profile.venue !== a.listing.venueId)
    throw new VenueIsolationError(
      `capability profile of ${a.profile.venue} used for ${a.listing.venueId}`,
    );
  if (a.rightsVenue !== a.listing.venueId)
    throw new VenueIsolationError(
      `rights decision of ${a.rightsVenue} used for ${a.listing.venueId}`,
    );
  if (a.evaluation.outcomeId !== a.listing.outcomeId)
    throw new VenueIsolationError('evaluation outcome differs from listing outcome');

  const reasons: string[] = [];
  if (!a.signalActionable) reasons.push('SIGNAL_NOT_ACTIONABLE', ...a.signalReasonCodes);
  if (!a.match.actionable) reasons.push(`MATCH_${a.match.grade}_NOT_ACTIONABLE`);
  if (a.rights.outcome !== 'ALLOW')
    reasons.push(`RIGHTS_${a.rights.outcome}`, ...a.rights.reasonCodes);
  const age = a.now.getTime() - Date.parse(a.book.provenance.receivedAt);
  if (!(age >= 0 && age <= a.maxQuoteAgeMs)) reasons.push('STALE_VENUE_QUOTE');
  if (a.feeSchedule.status !== 'KNOWN') reasons.push('FEE_SCHEDULE_UNKNOWN');
  if (!a.depthIsObserved) reasons.push('DEPTH_NOT_OBSERVED');
  if (!a.evaluation.ok) reasons.push(...a.evaluation.reasonCodes);
  const ev = a.evaluation;
  const isValue = ev.kind === 'VALUE';
  const maxPrice = isValue ? s(ev.maxEntryPrice) : s(ev.entryLimit);
  const bestAsk = a.book.asks[0]?.price ?? null;
  const bestBid = a.book.bids[0]?.price ?? null;
  const slippage =
    isValue && ev.expectedAveragePrice && bestAsk
      ? ev.expectedAveragePrice.minus(bestAsk).toString()
      : null;
  const unique = [...new Set(reasons)];
  return {
    schema: 'signal-venue-action-v1',
    signalId: a.signalId,
    signalVersion: a.signalVersion,
    listing: a.listing,
    match: {
      grade: a.match.grade,
      actionable: a.match.actionable,
      reasons: a.match.reasons,
      matcherVersion: a.match.matcherVersion,
    },
    status: unique.length === 0 ? 'ACTIONABLE' : 'NO_TRADE',
    reasonCodes: unique,
    entry: { maxPrice, limitPrice: maxPrice, bestAskAtGeneration: bestAsk },
    exit: { targetPrice: s(ev.targetExitPrice), bestBidAtGeneration: bestBid },
    stop: { price: s(ev.stopExitPrice) },
    maxHoldSeconds: a.maxHoldSeconds,
    expiresAt: a.expiresAt,
    costs: {
      feeScheduleId: a.feeSchedule.scheduleId,
      feeScheduleVersion: a.feeSchedule.version,
      expectedFeesPerUnit: isValue ? s(ev.feesPerUnit) : null,
      spread: s(ev.spread),
      expectedSlippagePerUnit: slippage,
    },
    liquidity: {
      plannedQuantity: a.plannedQuantity,
      expectedFillRatio: ev.expectedFillRatio.toString(),
      bookLevels: a.book.asks.length,
    },
    constraints: {
      tickSize: a.profile.priceTick,
      minQuantity: a.profile.minQuantity,
      quantityStep: a.profile.quantityIncrement,
      profileId: a.profile.profileId,
      profileVersion: a.profile.version,
    },
    economics: isValue
      ? {
          pCentral: s(ev.pCentral),
          pConservative: s(ev.pConservative),
          conservativeEdgePerUnit: s(ev.conservativeEdgePerUnit),
          centralEdgePerUnit: s(ev.centralEdgePerUnit),
          expectedAveragePrice: s(ev.expectedAveragePrice),
        }
      : {
          momentumTicks: s(ev.momentumTicks),
          netAtTarget: s(ev.netAtTarget),
          netAtStop: s(ev.netAtStop),
          breakEvenExitPrice: s(ev.breakEvenExitPrice),
        },
    source: {
      snapshotId: a.book.snapshotId,
      sourceTimestamp: a.book.provenance.sourceTimestamp,
      receivedAt: a.book.provenance.receivedAt,
      dataClass: a.book.provenance.dataClass,
    },
    rights: {
      outcome: a.rights.outcome,
      reasonCodes: a.rights.reasonCodes,
      policyId: a.rights.policyId,
      policyVersion: a.rights.policyVersion,
    },
    listingFound: true,
    userEligibility: 'UNKNOWN',
    orderExecutability: 'NOT_AVAILABLE_IN_MVP',
    simulation: {
      approximate: !a.depthIsObserved || a.book.provenance.dataClass === 'SYNTHETIC',
      notes: [
        'Paper simulation only: not a live order and not a promise that the price was executable.',
        a.book.provenance.dataClass === 'SYNTHETIC'
          ? 'Book is a deterministic SYNTHETIC fixture, not real market data.'
          : 'Book from the venue source recorded above.',
      ],
    },
  };
}
