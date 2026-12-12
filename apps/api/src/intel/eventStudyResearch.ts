export interface ControlCandidate {
  instrumentId: string;
  assetId: string;
  exchange: string;
  kind: 'SPOT' | 'PERPETUAL' | 'INDEX';
  quoteUnit: string;
  preRealizedVol: number;
  preQuoteTurnover: number;
  postReturn: number;
  overlappingEvent: boolean;
}

export interface MatchedControlResult {
  status: 'MATCHED' | 'INSUFFICIENT_CONTROLS' | 'NO_COMPARABLE_CONTROLS';
  controlInstrumentIds: string[];
  medianControlReturn: number | null;
  abnormalReturn: number | null;
  empiricalTailProbability: number | null;
  methodology: 'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1';
}

const median = (values: number[]) => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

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
  maxDistance?: number;
}): MatchedControlResult {
  const minimum = Math.max(20, Math.min(100, input.minControls ?? 20));
  const maximumDistance = input.maxDistance ?? 1.5;
  const treated = input.treated;

  if (
    !Number.isFinite(treated.preRealizedVol) ||
    treated.preRealizedVol <= 0 ||
    !Number.isFinite(treated.preQuoteTurnover) ||
    treated.preQuoteTurnover <= 0 ||
    !Number.isFinite(treated.postReturn) ||
    !Number.isFinite(maximumDistance) ||
    maximumDistance <= 0 ||
    maximumDistance > 5
  ) {
    return emptyResult('NO_COMPARABLE_CONTROLS');
  }

  const seenInstruments = new Set<string>();
  const seenAssets = new Set<string>();
  const eligible = input.candidates.filter((candidate) => {
    if (
      seenInstruments.has(candidate.instrumentId) ||
      seenAssets.has(candidate.assetId) ||
      candidate.instrumentId === treated.instrumentId ||
      candidate.assetId === treated.assetId ||
      candidate.overlappingEvent ||
      candidate.exchange !== treated.exchange ||
      candidate.kind !== treated.kind ||
      candidate.quoteUnit !== treated.quoteUnit ||
      ![candidate.preRealizedVol, candidate.preQuoteTurnover, candidate.postReturn].every(
        Number.isFinite,
      ) ||
      candidate.preRealizedVol <= 0 ||
      candidate.preQuoteTurnover <= 0
    ) {
      return false;
    }

    seenInstruments.add(candidate.instrumentId);
    seenAssets.add(candidate.assetId);
    return true;
  });

  const distance = (candidate: ControlCandidate) =>
    Math.sqrt(
      Math.log(candidate.preRealizedVol / treated.preRealizedVol) ** 2 +
        Math.log(candidate.preQuoteTurnover / treated.preQuoteTurnover) ** 2,
    );

  const matched = eligible
    .map((candidate) => ({ candidate, distance: distance(candidate) }))
    .filter((item) => Number.isFinite(item.distance) && item.distance <= maximumDistance)
    .sort(
      (left, right) =>
        left.distance - right.distance ||
        left.candidate.instrumentId.localeCompare(right.candidate.instrumentId),
    )
    .slice(0, 100);

  if (matched.length < minimum) {
    const result = emptyResult(
      eligible.length > 0 ? 'INSUFFICIENT_CONTROLS' : 'NO_COMPARABLE_CONTROLS',
    );
    result.controlInstrumentIds = matched.map((item) => item.candidate.instrumentId);
    return result;
  }

  const controlReturns = matched.map((item) => item.candidate.postReturn);
  const controlMedian = median(controlReturns);
  const abnormalReturn = treated.postReturn - controlMedian;
  const exceedances = controlReturns.filter(
    (value) => Math.abs(value - controlMedian) >= Math.abs(abnormalReturn),
  ).length;
  const empiricalTailProbability = (1 + exceedances) / (controlReturns.length + 1);

  return {
    status: 'MATCHED',
    controlInstrumentIds: matched.map((item) => item.candidate.instrumentId),
    medianControlReturn: controlMedian,
    abnormalReturn,
    empiricalTailProbability,
    methodology: 'CROSS_SECTIONAL_MEDIAN_NEAREST_NEIGHBOURS_V1',
  };
}
