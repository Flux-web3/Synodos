import { dec, Decimal, isDecimalString, roundTo, toDecimalString, ZERO } from '@synodos/domain';

/** Volatility, turnover and return are decimal strings. */
export interface ControlCandidate {
  instrumentId: string;
  assetId: string;
  exchange: string;
  kind: 'SPOT' | 'PERPETUAL' | 'INDEX';
  quoteUnit: string;
  preRealizedVol: string;
  preQuoteTurnover: string;
  postReturn: string;
  overlappingEvent: boolean;
}

export interface MatchedControlResult {
  status: 'MATCHED' | 'INSUFFICIENT_CONTROLS' | 'NO_COMPARABLE_CONTROLS';
  controlInstrumentIds: string[];
  /** Exact decimal strings. */
  medianControlReturn: string | null;
  abnormalReturn: string | null;
  /** Rounded to 12 places; never 0, because the treated asset itself counts. */
  empiricalTailProbability: string | null;
  methodology: 'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1';
}

const median = (values: Decimal[]) => {
  const sorted = [...values].sort((left, right) => left.comparedTo(right));
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : sorted[middle - 1]!.plus(sorted[middle]!).div(2);
};

/** null: not a decimal number, so the candidate cannot be compared. */
function measures(c: ControlCandidate) {
  if (![c.preRealizedVol, c.preQuoteTurnover, c.postReturn].every(isDecimalString)) return null;
  const m = {
    vol: dec(c.preRealizedVol),
    turnover: dec(c.preQuoteTurnover),
    ret: dec(c.postReturn),
  };
  return m.vol.greaterThan(ZERO) && m.turnover.greaterThan(ZERO) ? m : null;
}

const emptyResult = (
  status: 'NO_COMPARABLE_CONTROLS' | 'INSUFFICIENT_CONTROLS',
): MatchedControlResult => ({
  status,
  controlInstrumentIds: [],
  medianControlReturn: null,
  abnormalReturn: null,
  empiricalTailProbability: null,
  methodology: 'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1',
});

/**
 * Same-exchange, same-instrument-kind, same-quote-unit controls.
 * Excludes the treated instrument, duplicate assets, and windows with overlapping known events.
 * The empirical tail rank is descriptive, not a causal p-value or proof of statistical significance.
 */
export function matchEventStudyControls(input: {
  treated: ControlCandidate;
  candidates: ControlCandidate[];
  minControls?: number;
  maxDistance?: string;
}): MatchedControlResult {
  const minimum = Math.max(20, Math.min(100, input.minControls ?? 20));
  const maxDistance = input.maxDistance ?? '1.5';
  const maximumDistance = isDecimalString(maxDistance) ? dec(maxDistance) : ZERO;
  const treated = input.treated;
  const own = measures(treated);

  if (!own || maximumDistance.lessThanOrEqualTo(ZERO) || maximumDistance.greaterThan(5)) {
    return emptyResult('NO_COMPARABLE_CONTROLS');
  }

  const seenInstruments = new Set<string>();
  const seenAssets = new Set<string>();
  const eligible = input.candidates.flatMap((candidate) => {
    const m = measures(candidate);
    if (
      !m ||
      seenInstruments.has(candidate.instrumentId) ||
      seenAssets.has(candidate.assetId) ||
      candidate.instrumentId === treated.instrumentId ||
      candidate.assetId === treated.assetId ||
      candidate.overlappingEvent ||
      candidate.exchange !== treated.exchange ||
      candidate.kind !== treated.kind ||
      candidate.quoteUnit !== treated.quoteUnit
    ) {
      return [];
    }

    seenInstruments.add(candidate.instrumentId);
    seenAssets.add(candidate.assetId);
    return [{ instrumentId: candidate.instrumentId, m }];
  });

  const distance = (m: { vol: Decimal; turnover: Decimal }) =>
    m.vol.div(own.vol).ln().pow(2).plus(m.turnover.div(own.turnover).ln().pow(2)).sqrt();

  const matched = eligible
    .map((candidate) => ({ ...candidate, distance: distance(candidate.m) }))
    .filter((item) => item.distance.lessThanOrEqualTo(maximumDistance))
    .sort(
      (left, right) =>
        left.distance.comparedTo(right.distance) ||
        // By code unit, not by the language of the machine: the same order everywhere.
        (left.instrumentId < right.instrumentId ? -1 : 1),
    )
    .slice(0, 100);

  if (matched.length < minimum) {
    const result = emptyResult(
      eligible.length > 0 ? 'INSUFFICIENT_CONTROLS' : 'NO_COMPARABLE_CONTROLS',
    );
    result.controlInstrumentIds = matched.map((item) => item.instrumentId);
    return result;
  }

  const controlReturns = matched.map((item) => item.m.ret);
  const controlMedian = median(controlReturns);
  const abnormalReturn = own.ret.minus(controlMedian);
  const exceedances = controlReturns.filter((value) =>
    value.minus(controlMedian).abs().greaterThanOrEqualTo(abnormalReturn.abs()),
  ).length;
  const empiricalTailProbability = new Decimal(1 + exceedances).div(controlReturns.length + 1);

  return {
    status: 'MATCHED',
    controlInstrumentIds: matched.map((item) => item.instrumentId),
    medianControlReturn: toDecimalString(controlMedian),
    abnormalReturn: toDecimalString(abnormalReturn),
    empiricalTailProbability: toDecimalString(roundTo(empiricalTailProbability, 12, 'HALF_EVEN')),
    methodology: 'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1',
  };
}
