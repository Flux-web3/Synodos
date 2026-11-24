import { z } from 'zod';
import { Decimal, dec } from '../decimal';
import { DecimalString } from '../contracts/common';
import { canonicalJson, sha256Hex } from '../reports/integrity';

/**
 * Canonical semantics of threshold event contracts (Notion 17 §3, §4). A research proposition and a
 * venue contract are compared term by term; a similar title is never evidence of a match.
 */

export const Comparator = z.enum(['GT', 'GTE', 'LT', 'LTE']);
export type Comparator = z.infer<typeof Comparator>;

export const MissingDataRule = z.enum(['RESOLVE_NO', 'VOID', 'FALLBACK_SOURCE', 'UNSPECIFIED']);
export type MissingDataRule = z.infer<typeof MissingDataRule>;

export const ThresholdTerms = z.object({
  assetId: z.string().min(1),
  /** Exact reference instrument or index that defines the observed value. */
  referenceId: z.string().min(1),
  /** How the observed value is taken, e.g. "INDEX_CLOSE_1M" (close of the 1-minute bar ending at `observeAt`). */
  priceDefinition: z.string().min(1),
  comparator: Comparator,
  threshold: DecimalString,
  /**
   * The observation instant AS WORDED by the source: ISO-8601 with an explicit offset. Normalized to UTC
   * for comparison; the wording's timezone is kept for disclosure.
   */
  observeAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/),
  timezone: z.string().min(1),
  /** Decimal places of the observed value before comparison; null = not stated. */
  precisionDecimals: z.number().int().min(0).max(12).nullable(),
  rounding: z.enum(['HALF_UP', 'TRUNCATE', 'NONE', 'UNSPECIFIED']),
  /** Oracle / resolution source; null = not stated. */
  oracle: z.string().min(1).nullable(),
  missingData: MissingDataRule,
  fallbackOracle: z.string().min(1).nullable(),
});
export type ThresholdTerms = z.infer<typeof ThresholdTerms>;

export const MatchGrade = z.enum(['EXACT', 'EQUIVALENT', 'RELATED', 'UNVERIFIED']);
export type MatchGrade = z.infer<typeof MatchGrade>;

export const MATCHER_VERSION = 'threshold-matcher-v1';

export interface EquivalenceReview {
  reviewedBy: string;
  reviewedAt: string;
  /** The documented normalization that makes the terms economically equivalent. */
  normalization: string;
}

export interface MatchResult {
  grade: MatchGrade;
  /** Only EXACT, or EQUIVALENT with a recorded review, may produce actionable paper candidates. */
  actionable: boolean;
  matcherVersion: typeof MATCHER_VERSION;
  reasons: string[];
  /** Material differences (RELATED) or normalizations (EQUIVALENT). */
  differences: {
    term: string;
    proposition: string;
    listing: string;
    kind: 'MATERIAL' | 'NORMALIZED' | 'MISSING';
  }[];
  review: EquivalenceReview | null;
}

export const termsHash = (t: ThresholdTerms) => sha256Hex(canonicalJson(t));

/** UTC instant of `observeAt` (ms). */
export function observationInstant(t: Pick<ThresholdTerms, 'observeAt'>): number {
  const ms = Date.parse(t.observeAt);
  if (Number.isNaN(ms)) throw new RangeError(`invalid observeAt ${t.observeAt}`);
  return ms;
}

/**
 * Express a comparator + threshold as a half-open condition on values on a tick grid of `precision`
 * decimals, so "above 1499.99" and "at or above 1500.00" can be recognised as the same set when the
 * observed value is rounded to 0.01. Returns the smallest YES value (or largest, for LT/LTE).
 */
function normalizedBoundary(
  t: ThresholdTerms,
  precision: number,
): { side: 'UP' | 'DOWN'; edge: Decimal } {
  const tick = new Decimal(10).pow(-precision);
  const k = dec(t.threshold);
  switch (t.comparator) {
    case 'GTE':
      return { side: 'UP', edge: k.toDecimalPlaces(precision, Decimal.ROUND_CEIL) };
    case 'GT':
      return { side: 'UP', edge: k.toDecimalPlaces(precision, Decimal.ROUND_FLOOR).plus(tick) };
    case 'LTE':
      return { side: 'DOWN', edge: k.toDecimalPlaces(precision, Decimal.ROUND_FLOOR) };
    case 'LT':
      return { side: 'DOWN', edge: k.toDecimalPlaces(precision, Decimal.ROUND_CEIL).minus(tick) };
  }
}

/**
 * Grade a venue contract against a research proposition.
 *
 * - UNVERIFIED: a resolution-relevant term is missing or unspecified on either side.
 * - RELATED: any material term differs (asset, reference, price definition, instant, threshold set,
 *   oracle, missing-data rule). Informational only.
 * - EQUIVALENT: identical economics, but expressed differently (timezone wording, a threshold that only
 *   coincides on the stated tick grid). Actionable ONLY with an explicit review record.
 * - EXACT: every term identical.
 */
export function matchThresholdContract(
  proposition: ThresholdTerms,
  listing: ThresholdTerms,
  review: EquivalenceReview | null = null,
): MatchResult {
  const differences: MatchResult['differences'] = [];
  const reasons: string[] = [];
  const missing = (term: string, a: unknown, b: unknown) =>
    differences.push({ term, proposition: String(a), listing: String(b), kind: 'MISSING' });
  const material = (term: string, a: unknown, b: unknown) =>
    differences.push({ term, proposition: String(a), listing: String(b), kind: 'MATERIAL' });
  const normalized = (term: string, a: unknown, b: unknown) =>
    differences.push({ term, proposition: String(a), listing: String(b), kind: 'NORMALIZED' });

  for (const [term, a, b] of [
    ['oracle', proposition.oracle, listing.oracle],
    ['precisionDecimals', proposition.precisionDecimals, listing.precisionDecimals],
  ] as const)
    if (a === null || b === null) missing(term, a, b);
  if (proposition.missingData === 'UNSPECIFIED' || listing.missingData === 'UNSPECIFIED')
    missing('missingData', proposition.missingData, listing.missingData);
  if (proposition.rounding === 'UNSPECIFIED' || listing.rounding === 'UNSPECIFIED')
    missing('rounding', proposition.rounding, listing.rounding);
  if (listing.missingData === 'FALLBACK_SOURCE' && !listing.fallbackOracle)
    missing('fallbackOracle', proposition.fallbackOracle, listing.fallbackOracle);

  if (proposition.assetId !== listing.assetId)
    material('assetId', proposition.assetId, listing.assetId);
  if (proposition.referenceId !== listing.referenceId)
    material('referenceId', proposition.referenceId, listing.referenceId);
  if (proposition.priceDefinition !== listing.priceDefinition)
    material('priceDefinition', proposition.priceDefinition, listing.priceDefinition);
  if (proposition.oracle && listing.oracle && proposition.oracle !== listing.oracle)
    material('oracle', proposition.oracle, listing.oracle);
  if (
    proposition.missingData !== 'UNSPECIFIED' &&
    listing.missingData !== 'UNSPECIFIED' &&
    proposition.missingData !== listing.missingData
  )
    material('missingData', proposition.missingData, listing.missingData);
  if (
    proposition.rounding !== 'UNSPECIFIED' &&
    listing.rounding !== 'UNSPECIFIED' &&
    proposition.rounding !== listing.rounding
  )
    material('rounding', proposition.rounding, listing.rounding);

  const pAt = observationInstant(proposition);
  const lAt = observationInstant(listing);
  if (pAt !== lAt) material('observeAt', new Date(pAt).toISOString(), new Date(lAt).toISOString());
  else if (proposition.observeAt !== listing.observeAt || proposition.timezone !== listing.timezone)
    normalized(
      'observeAt',
      `${proposition.observeAt} (${proposition.timezone})`,
      `${listing.observeAt} (${listing.timezone})`,
    );

  if (
    proposition.comparator !== listing.comparator ||
    !dec(proposition.threshold).equals(dec(listing.threshold))
  ) {
    const pp = proposition.precisionDecimals;
    const lp = listing.precisionDecimals;
    if (pp !== null && lp !== null && pp === lp) {
      const a = normalizedBoundary(proposition, pp);
      const b = normalizedBoundary(listing, lp);
      if (a.side === b.side && a.edge.equals(b.edge))
        normalized(
          'threshold',
          `${proposition.comparator} ${proposition.threshold}`,
          `${listing.comparator} ${listing.threshold} (same set on a ${pp}-decimal grid)`,
        );
      else
        material(
          'threshold',
          `${proposition.comparator} ${proposition.threshold}`,
          `${listing.comparator} ${listing.threshold}`,
        );
    } else
      material(
        'threshold',
        `${proposition.comparator} ${proposition.threshold}`,
        `${listing.comparator} ${listing.threshold}`,
      );
  } else if (
    proposition.precisionDecimals !== listing.precisionDecimals &&
    proposition.precisionDecimals !== null &&
    listing.precisionDecimals !== null
  ) {
    material('precisionDecimals', proposition.precisionDecimals, listing.precisionDecimals);
  }

  let grade: MatchGrade;
  if (differences.some((d) => d.kind === 'MISSING')) {
    grade = 'UNVERIFIED';
    reasons.push(
      'A resolution-relevant term is missing or unspecified; the match cannot be verified',
    );
  } else if (differences.some((d) => d.kind === 'MATERIAL')) {
    grade = 'RELATED';
    reasons.push('Material terms differ; informational only, not the same tradeable contract');
  } else if (differences.some((d) => d.kind === 'NORMALIZED')) {
    grade = 'EQUIVALENT';
    reasons.push(
      review
        ? `Equivalent under reviewed normalization: ${review.normalization}`
        : 'Economically equivalent only after normalization; NOT actionable until reviewed',
    );
  } else {
    grade = 'EXACT';
    reasons.push('All terms identical');
  }
  return {
    grade,
    actionable: grade === 'EXACT' || (grade === 'EQUIVALENT' && review !== null),
    matcherVersion: MATCHER_VERSION,
    reasons,
    differences,
    review: grade === 'EQUIVALENT' ? review : null,
  };
}

export interface ThresholdResolution {
  outcome: 'YES' | 'NO' | 'VOID' | 'UNRESOLVABLE';
  /** Raw observed value, or null when no observation existed. */
  observedValue: string | null;
  /** Value after the contract's own precision/rounding, as compared with the threshold. */
  comparedValue: string | null;
  method: string;
}

/**
 * Deterministic resolution of a threshold contract from the observed value at the observation instant.
 * Missing data follows the contract's own rule; UNSPECIFIED is UNRESOLVABLE (never guessed).
 */
export function resolveThreshold(
  terms: ThresholdTerms,
  observed: Decimal | null,
): ThresholdResolution {
  const method = `resolve:${terms.priceDefinition}:${terms.rounding}:${terms.precisionDecimals ?? 'none'}`;
  if (observed === null) {
    if (terms.missingData === 'RESOLVE_NO')
      return {
        outcome: 'NO',
        observedValue: null,
        comparedValue: null,
        method: `${method}:missing->NO`,
      };
    if (terms.missingData === 'VOID')
      return { outcome: 'VOID', observedValue: null, comparedValue: null, method };
    return { outcome: 'UNRESOLVABLE', observedValue: null, comparedValue: null, method };
  }
  let v = observed;
  if (terms.precisionDecimals !== null && terms.rounding === 'HALF_UP')
    v = v.toDecimalPlaces(terms.precisionDecimals, Decimal.ROUND_HALF_UP);
  else if (terms.precisionDecimals !== null && terms.rounding === 'TRUNCATE')
    v = v.toDecimalPlaces(terms.precisionDecimals, Decimal.ROUND_DOWN);
  else if (
    terms.rounding === 'UNSPECIFIED' ||
    (terms.rounding !== 'NONE' && terms.precisionDecimals === null)
  )
    return { outcome: 'UNRESOLVABLE', observedValue: null, comparedValue: null, method };
  const k = dec(terms.threshold);
  const yes =
    terms.comparator === 'GT'
      ? v.greaterThan(k)
      : terms.comparator === 'GTE'
        ? v.greaterThanOrEqualTo(k)
        : terms.comparator === 'LT'
          ? v.lessThan(k)
          : v.lessThanOrEqualTo(k);
  return {
    outcome: yes ? 'YES' : 'NO',
    observedValue: observed.toString(),
    comparedValue: v.toString(),
    method,
  };
}
