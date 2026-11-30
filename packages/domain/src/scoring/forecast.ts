import { dec, Decimal, ONE, ZERO, sum } from '../decimal';

/**
 * Deterministic forecast scoring (SYN-24): Brier score, log loss, base-rate (climatology) skill and a
 * reliability table. Pure functions over decimals: no floating point, no LLM, reproducible from the
 * stored forecasts and outcomes alone.
 *
 * Eligibility (AC "include all eligible forecasts, not only traded") is the caller's selection; this
 * module scores exactly what it is given and reports how many items were excluded and why.
 */
export type ResolvedOutcome = 'YES' | 'NO' | 'VOID';

export interface ScorableForecast {
  /** Forecast probability that the YES outcome resolves true, in [0, 1]. */
  probabilityYes: Decimal;
  outcome: ResolvedOutcome;
}

export interface ScoringOptions {
  /** Number of equal-width reliability buckets over [0, 1]. Default 10. */
  bucketCount?: number;
  /** Probabilities are clamped to [epsilon, 1 − epsilon] for log loss only. Default 1e-6. */
  logLossEpsilon?: Decimal;
  /** Below this many scored forecasts the summary carries a small-sample warning. Default 30. */
  minSampleSize?: number;
  /** Below this many forecasts a reliability bucket is flagged as small-sample. Default 10. */
  minBucketSampleSize?: number;
}

export interface ReliabilityBucket {
  lowerBound: Decimal;
  /** Exclusive, except the last bucket which includes 1. */
  upperBound: Decimal;
  count: number;
  meanForecast: Decimal | null;
  observedFrequency: Decimal | null;
  smallSample: boolean;
}

export interface ForecastScore {
  /** Number of YES/NO-resolved forecasts that were scored. */
  scored: number;
  /** VOID / cancelled resolutions are excluded from every metric and counted here. */
  excludedVoid: number;
  brier: Decimal | null;
  logLoss: Decimal | null;
  /** Observed YES frequency among scored forecasts. */
  baseRate: Decimal | null;
  /** Brier score of always forecasting the base rate (in-sample climatology baseline). */
  climatologyBrier: Decimal | null;
  /** 1 − brier / climatologyBrier; null when the baseline is degenerate (all YES or all NO). */
  brierSkillScore: Decimal | null;
  smallSample: boolean;
  reliability: ReliabilityBucket[];
}

const DEFAULT_EPSILON = dec('0.000001');

/**
 * Exact log-loss terms are memoized per (clamped probability, outcome, epsilon). Decimal ln at 40
 * significant digits costs ~80 µs, and segmentations score the same forecast several times; the cache
 * returns the identical Decimal, so results are bit-for-bit unchanged. Bounded: cleared when full.
 */
const LN_CACHE = new Map<string, Decimal>();
const LN_CACHE_MAX = 100_000;
function logTerm(clamped: Decimal, yes: boolean): Decimal {
  const key = `${yes ? 'Y' : 'N'}${clamped.toString()}`;
  let v = LN_CACHE.get(key);
  if (v === undefined) {
    v = yes ? clamped.ln() : ONE.minus(clamped).ln();
    if (LN_CACHE.size >= LN_CACHE_MAX) LN_CACHE.clear();
    LN_CACHE.set(key, v);
  }
  return v;
}

function validate(f: ScorableForecast): void {
  if (!(f.probabilityYes instanceof Decimal) || !f.probabilityYes.isFinite())
    throw new RangeError('forecast probability must be a finite decimal');
  if (f.probabilityYes.lessThan(0) || f.probabilityYes.greaterThan(1))
    throw new RangeError('forecast probability must be within [0, 1]');
  if (f.outcome !== 'YES' && f.outcome !== 'NO' && f.outcome !== 'VOID')
    throw new RangeError('outcome must be YES, NO or VOID');
}

function mean(values: Decimal[]): Decimal {
  return sum(values).dividedBy(values.length);
}

export function scoreForecasts(
  forecasts: readonly ScorableForecast[],
  options: ScoringOptions = {},
): ForecastScore {
  const bucketCount = options.bucketCount ?? 10;
  const epsilon = options.logLossEpsilon ?? DEFAULT_EPSILON;
  const minSample = options.minSampleSize ?? 30;
  const minBucket = options.minBucketSampleSize ?? 10;
  if (!Number.isInteger(bucketCount) || bucketCount < 1 || bucketCount > 100)
    throw new RangeError('bucketCount must be an integer in [1, 100]');
  if (epsilon.lessThanOrEqualTo(0) || epsilon.greaterThanOrEqualTo('0.5'))
    throw new RangeError('logLossEpsilon must be in (0, 0.5)');

  forecasts.forEach(validate);
  const resolved = forecasts.filter((f) => f.outcome !== 'VOID');
  const excludedVoid = forecasts.length - resolved.length;
  const k = new Decimal(bucketCount);

  const buckets = Array.from({ length: bucketCount }, (_, i) => ({
    lowerBound: new Decimal(i).dividedBy(k),
    upperBound: new Decimal(i + 1).dividedBy(k),
    items: [] as { p: Decimal; o: Decimal }[],
  }));

  const squared: Decimal[] = [];
  const logTerms: Decimal[] = [];
  const outcomes: Decimal[] = [];
  for (const f of resolved) {
    const p = f.probabilityYes;
    const o = f.outcome === 'YES' ? ONE : ZERO;
    outcomes.push(o);
    squared.push(p.minus(o).pow(2));
    const clamped = Decimal.min(Decimal.max(p, epsilon), ONE.minus(epsilon));
    logTerms.push(logTerm(clamped, !o.isZero()));
    const index = Math.min(p.times(k).floor().toNumber(), bucketCount - 1); // integer index, not money
    buckets[index]!.items.push({ p, o });
  }

  const reliability: ReliabilityBucket[] = buckets.map((b) => ({
    lowerBound: b.lowerBound,
    upperBound: b.upperBound,
    count: b.items.length,
    meanForecast: b.items.length ? mean(b.items.map((x) => x.p)) : null,
    observedFrequency: b.items.length ? mean(b.items.map((x) => x.o)) : null,
    smallSample: b.items.length < minBucket,
  }));

  if (!resolved.length) {
    return {
      scored: 0,
      excludedVoid,
      brier: null,
      logLoss: null,
      baseRate: null,
      climatologyBrier: null,
      brierSkillScore: null,
      smallSample: true,
      reliability,
    };
  }

  const brier = mean(squared);
  const baseRate = mean(outcomes);
  const climatologyBrier = baseRate.times(ONE.minus(baseRate));
  return {
    scored: resolved.length,
    excludedVoid,
    brier,
    logLoss: mean(logTerms).negated(),
    baseRate,
    climatologyBrier,
    brierSkillScore: climatologyBrier.isZero()
      ? null
      : ONE.minus(brier.dividedBy(climatologyBrier)),
    smallSample: resolved.length < minSample,
    reliability,
  };
}

/**
 * Score per segment (category, horizon band, model version, strategy …). Segments are returned in
 * key order so output is deterministic; each segment carries its own sample size and warnings.
 */
export function scoreBySegment<T extends ScorableForecast>(
  forecasts: readonly T[],
  segmentOf: (f: T) => string,
  options: ScoringOptions = {},
): { segment: string; score: ForecastScore }[] {
  const groups = new Map<string, T[]>();
  for (const f of forecasts) {
    const key = segmentOf(f);
    const list = groups.get(key);
    if (list) list.push(f);
    else groups.set(key, [f]);
  }
  return [...groups.keys()]
    .sort()
    .map((segment) => ({ segment, score: scoreForecasts(groups.get(segment)!, options) }));
}
