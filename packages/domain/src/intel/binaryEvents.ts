import { z } from 'zod';
import { canonicalJson, sha256Hex } from '../reports/integrity';
import type { EquivalenceReview, MatchResult } from './eventSemantics';

/**
 * Binary-event propositions (economics, technology, sports, politics …): a yes/no question resolved by
 * a named source at a defined instant. There is NO underlying price series, so SYNODOS produces no model
 * probability for them (a probability would be invented). They can carry contract-path (scalp) signals
 * and are fully catalogued, matched and settled.
 */
export const BinaryEventTerms = z.object({
  /** Canonical, normalized statement of the event (fictional entities only in fixtures). */
  event: z.string().min(1).max(500),
  /** Who decides the outcome (null = not stated → UNVERIFIED). */
  resolutionSource: z.string().min(1).nullable(),
  /** The instant after which the outcome is determined (ISO with offset). */
  resolveAt: z.iso.datetime({ offset: true }),
  timezone: z.string().min(1),
  /** What happens if the event is cancelled/postponed. */
  cancellationRule: z.enum(['RESOLVES_NO', 'VOID', 'EXTENDS', 'UNSPECIFIED']),
});
export type BinaryEventTerms = z.infer<typeof BinaryEventTerms>;

export const BINARY_MATCHER_VERSION = 'binary-event-matcher-v1';
export const binaryTermsHash = (t: BinaryEventTerms) => sha256Hex(canonicalJson(t));

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * EXACT: same event text, source, instant and cancellation rule. EQUIVALENT: same economics expressed
 * differently (wording/timezone) AND a recorded review. RELATED: a material term differs. UNVERIFIED: a
 * resolution-relevant term is missing.
 */
export function matchBinaryEvent(
  proposition: BinaryEventTerms,
  listing: BinaryEventTerms,
  review: EquivalenceReview | null = null,
): MatchResult {
  const differences: MatchResult['differences'] = [];
  if (proposition.resolutionSource === null || listing.resolutionSource === null)
    differences.push({
      term: 'resolutionSource',
      proposition: String(proposition.resolutionSource),
      listing: String(listing.resolutionSource),
      kind: 'MISSING',
    });
  if (proposition.cancellationRule === 'UNSPECIFIED' || listing.cancellationRule === 'UNSPECIFIED')
    differences.push({
      term: 'cancellationRule',
      proposition: proposition.cancellationRule,
      listing: listing.cancellationRule,
      kind: 'MISSING',
    });
  if (
    proposition.resolutionSource &&
    listing.resolutionSource &&
    proposition.resolutionSource !== listing.resolutionSource
  )
    differences.push({
      term: 'resolutionSource',
      proposition: proposition.resolutionSource,
      listing: listing.resolutionSource,
      kind: 'MATERIAL',
    });
  if (
    proposition.cancellationRule !== 'UNSPECIFIED' &&
    listing.cancellationRule !== 'UNSPECIFIED' &&
    proposition.cancellationRule !== listing.cancellationRule
  )
    differences.push({
      term: 'cancellationRule',
      proposition: proposition.cancellationRule,
      listing: listing.cancellationRule,
      kind: 'MATERIAL',
    });
  const pAt = Date.parse(proposition.resolveAt);
  const lAt = Date.parse(listing.resolveAt);
  if (pAt !== lAt)
    differences.push({
      term: 'resolveAt',
      proposition: proposition.resolveAt,
      listing: listing.resolveAt,
      kind: 'MATERIAL',
    });
  else if (proposition.resolveAt !== listing.resolveAt || proposition.timezone !== listing.timezone)
    differences.push({
      term: 'resolveAt',
      proposition: `${proposition.resolveAt} (${proposition.timezone})`,
      listing: `${listing.resolveAt} (${listing.timezone})`,
      kind: 'NORMALIZED',
    });
  if (norm(proposition.event) !== norm(listing.event))
    differences.push({
      term: 'event',
      proposition: proposition.event,
      listing: listing.event,
      kind: 'MATERIAL',
    });
  else if (proposition.event !== listing.event)
    differences.push({
      term: 'event',
      proposition: proposition.event,
      listing: listing.event,
      kind: 'NORMALIZED',
    });

  const has = (k: 'MISSING' | 'MATERIAL' | 'NORMALIZED') => differences.some((d) => d.kind === k);
  if (has('MISSING'))
    return {
      grade: 'UNVERIFIED',
      actionable: false,
      matcherVersion: BINARY_MATCHER_VERSION,
      reasons: ['RESOLUTION_TERMS_MISSING'],
      differences,
      review: null,
    };
  if (has('MATERIAL'))
    return {
      grade: 'RELATED',
      actionable: false,
      matcherVersion: BINARY_MATCHER_VERSION,
      reasons: ['MATERIAL_TERMS_DIFFER'],
      differences,
      review: null,
    };
  if (has('NORMALIZED'))
    return {
      grade: 'EQUIVALENT',
      actionable: review !== null,
      matcherVersion: BINARY_MATCHER_VERSION,
      reasons: review ? ['REVIEWED_EQUIVALENCE'] : ['EQUIVALENCE_NOT_REVIEWED'],
      differences,
      review,
    };
  return {
    grade: 'EXACT',
    actionable: true,
    matcherVersion: BINARY_MATCHER_VERSION,
    reasons: ['IDENTICAL_TERMS'],
    differences,
    review: null,
  };
}

/** Synthetic resolution of a binary event (fixtures carry their own recorded outcome). */
export type BinaryResolution = { outcome: 'YES' | 'NO' | 'VOID' | 'UNRESOLVABLE'; method: string };
