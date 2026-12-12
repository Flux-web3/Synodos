export interface EventStudyBar {
  observedAt: string;
  open: number;
  high: number;
  low: number;
  close: number;
  quoteTurnover: number;
}

export interface EventStudyMetrics {
  preReturn: number | null;
  postReturn: number | null;
  preQuoteTurnover: number | null;
  postQuoteTurnover: number | null;
  turnoverRatio: number | null;
  preRealizedVol: number | null;
  postRealizedVol: number | null;
  realizedVolRatio: number | null;
  maxFavourableExcursion: number | null;
  maxAdverseExcursion: number | null;
  preBarCount: number;
  postBarCount: number;
  qualityStatus: 'VALID' | 'INSUFFICIENT' | 'GAP';
  reasonCodes: string[];
}

export class EventStudyInputError extends Error {
  readonly code = 'INVALID_EVENT_STUDY_INPUT';
}

const positive = (value: number) => Number.isFinite(value) && value > 0;

function volatility(closes: number[]): number | null {
  if (closes.length < 3) return null;
  const returns = closes.slice(1).map((value, index) => Math.log(value / closes[index]!));
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length;
  return Math.sqrt(variance);
}

/** Deterministic descriptive event-window calculation; never an inference of causality. */
export function calculateEventStudy(input: {
  bars: EventStudyBar[];
  anchorAt: string;
  timeframeSec: number;
  preBars: number;
  postBars: number;
}): EventStudyMetrics {
  if (
    !Number.isInteger(input.timeframeSec) ||
    input.timeframeSec <= 0 ||
    !Number.isInteger(input.preBars) ||
    input.preBars < 2 ||
    !Number.isInteger(input.postBars) ||
    input.postBars < 2
  ) {
    throw new EventStudyInputError('Invalid timeframe or window.');
  }

  const anchor = Date.parse(input.anchorAt);
  if (!Number.isFinite(anchor)) throw new EventStudyInputError('Invalid anchor.');

  const bars = [...input.bars].sort(
    (left, right) => Date.parse(left.observedAt) - Date.parse(right.observedAt),
  );
  const seen = new Set<number>();

  for (const bar of bars) {
    const timestamp = Date.parse(bar.observedAt);
    const invalid =
      !Number.isFinite(timestamp) ||
      timestamp % (input.timeframeSec * 1000) !== 0 ||
      seen.has(timestamp) ||
      ![bar.open, bar.high, bar.low, bar.close].every(positive) ||
      bar.high < Math.max(bar.open, bar.close, bar.low) ||
      bar.low > Math.min(bar.open, bar.close, bar.high) ||
      !Number.isFinite(bar.quoteTurnover) ||
      bar.quoteTurnover < 0;

    if (invalid) throw new EventStudyInputError('Invalid OHLCV bar.');
    seen.add(timestamp);
  }

  // observed_at is the candle close time. Exclude a candle that straddles the event anchor;
  // the first post-event bar must cover a full interval after the event.
  const stepMs = input.timeframeSec * 1000;
  const preEndIndex = bars.findIndex((bar) => Date.parse(bar.observedAt) > anchor);
  const firstPostIndex = bars.findIndex((bar) => Date.parse(bar.observedAt) >= anchor + stepMs);
  const pre =
    preEndIndex < 0 ? [] : bars.slice(Math.max(0, preEndIndex - input.preBars), preEndIndex);
  const post =
    firstPostIndex < 0 ? [] : bars.slice(firstPostIndex, firstPostIndex + input.postBars);
  const seriesContiguous = (series: EventStudyBar[]) =>
    series.every(
      (bar, index) =>
        index === 0 ||
        Date.parse(bar.observedAt) - Date.parse(series[index - 1]!.observedAt) === stepMs,
    );
  const boundarySteps =
    pre.length > 0 && post.length > 0
      ? (Date.parse(post[0]!.observedAt) - Date.parse(pre[pre.length - 1]!.observedAt)) / stepMs
      : null;
  // The boundary spans one interval for an aligned event or two when the straddling candle is skipped.
  const boundaryContiguous =
    boundarySteps === null ||
    (Number.isInteger(boundarySteps) && boundarySteps >= 1 && boundarySteps <= 2);
  const contiguous = seriesContiguous(pre) && seriesContiguous(post) && boundaryContiguous;
  const incomplete = pre.length !== input.preBars || post.length !== input.postBars;
  const gap = !contiguous || incomplete;

  const preTurnover = pre.reduce((sum, bar) => sum + bar.quoteTurnover, 0);
  const postTurnover = post.reduce((sum, bar) => sum + bar.quoteTurnover, 0);
  const preBase = pre.length >= 2 ? pre[0]!.close : null;
  const postBase = pre.length > 0 ? pre[pre.length - 1]!.close : null;
  const terminal = post.length > 0 ? post[post.length - 1]!.close : null;
  const postHigh = post.length > 0 ? Math.max(...post.map((bar) => bar.high)) : null;
  const postLow = post.length > 0 ? Math.min(...post.map((bar) => bar.low)) : null;

  const result: EventStudyMetrics = {
    preReturn: preBase === null ? null : pre[pre.length - 1]!.close / preBase - 1,
    postReturn: postBase === null || terminal === null ? null : terminal / postBase - 1,
    preQuoteTurnover: pre.length > 0 ? preTurnover : null,
    postQuoteTurnover: post.length > 0 ? postTurnover : null,
    turnoverRatio: preTurnover > 0 ? postTurnover / preTurnover : null,
    preRealizedVol: volatility(pre.map((bar) => bar.close)),
    postRealizedVol: volatility(post.map((bar) => bar.close)),
    realizedVolRatio: null,
    maxFavourableExcursion: postBase === null || postHigh === null ? null : postHigh / postBase - 1,
    maxAdverseExcursion: postBase === null || postLow === null ? null : postLow / postBase - 1,
    preBarCount: pre.length,
    postBarCount: post.length,
    qualityStatus: 'VALID',
    reasonCodes: [],
  };

  if (
    result.preRealizedVol !== null &&
    result.postRealizedVol !== null &&
    result.preRealizedVol > 0
  ) {
    result.realizedVolRatio = result.postRealizedVol / result.preRealizedVol;
  }

  if (gap) {
    result.qualityStatus = incomplete ? 'INSUFFICIENT' : 'GAP';
    result.reasonCodes.push(
      result.qualityStatus === 'GAP' ? 'NON_CONTIGUOUS_BARS' : 'INSUFFICIENT_WINDOW_BARS',
    );

    // Abstain completely on incomplete windows: partial metrics must not look like valid event effects.
    result.preReturn = null;
    result.postReturn = null;
    result.preQuoteTurnover = null;
    result.postQuoteTurnover = null;
    result.turnoverRatio = null;
    result.preRealizedVol = null;
    result.postRealizedVol = null;
    result.realizedVolRatio = null;
    result.maxFavourableExcursion = null;
    result.maxAdverseExcursion = null;
  }

  return result;
}
