import { dec, type Decimal, max, min, roundTo, sum, toDecimalString, ZERO } from '@synodos/domain';

/** Prices and turnover are decimal strings, as the database returns them. */
export interface EventStudyBar {
  observedAt: string;
  open: string;
  high: string;
  low: string;
  close: string;
  quoteTurnover: string;
}

/** The metrics as exact decimal strings, rounded (half to even) to the scale of their columns. */
export interface ExactEventStudyMetrics {
  preReturn: string | null;
  postReturn: string | null;
  preQuoteTurnover: string | null;
  postQuoteTurnover: string | null;
  turnoverRatio: string | null;
  preRealizedVol: string | null;
  postRealizedVol: string | null;
  realizedVolRatio: string | null;
  maxFavourableExcursion: string | null;
  maxAdverseExcursion: string | null;
}
export type ExactMetric = keyof ExactEventStudyMetrics;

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
export type EventStudyResult = EventStudyMetrics & { exact: ExactEventStudyMetrics };

/** numeric(30,10) for turnover, numeric(24,12) for everything else (migration 0022). */
export const metricScale = (metric: ExactMetric) =>
  metric === 'preQuoteTurnover' || metric === 'postQuoteTurnover' ? 10 : 12;

export class EventStudyInputError extends Error {
  readonly code = 'INVALID_EVENT_STUDY_INPUT';
}

function decimal(value: string): Decimal {
  try {
    return dec(value);
  } catch {
    throw new EventStudyInputError('Invalid OHLCV bar.');
  }
}

/** Standard deviation of the log returns (of the population, as before). */
function volatility(closes: Decimal[]): Decimal | null {
  if (closes.length < 3) return null;
  const returns = closes.slice(1).map((value, index) => value.div(closes[index]!).ln());
  const mean = sum(returns).div(returns.length);
  return sum(returns.map((value) => value.minus(mean).pow(2)))
    .div(returns.length)
    .sqrt();
}

/** Deterministic descriptive event-window calculation; never an inference of causality. */
export function calculateEventStudy(input: {
  bars: EventStudyBar[];
  anchorAt: string;
  timeframeSec: number;
  preBars: number;
  postBars: number;
}): EventStudyResult {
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

  const bars = input.bars
    .map((bar) => ({
      observedAt: bar.observedAt,
      open: decimal(bar.open),
      high: decimal(bar.high),
      low: decimal(bar.low),
      close: decimal(bar.close),
      quoteTurnover: decimal(bar.quoteTurnover),
    }))
    .sort((left, right) => Date.parse(left.observedAt) - Date.parse(right.observedAt));
  const seen = new Set<number>();

  for (const bar of bars) {
    const timestamp = Date.parse(bar.observedAt);
    const invalid =
      !Number.isFinite(timestamp) ||
      timestamp % (input.timeframeSec * 1000) !== 0 ||
      seen.has(timestamp) ||
      ![bar.open, bar.high, bar.low, bar.close].every((price) => price.greaterThan(ZERO)) ||
      bar.high.lessThan(max(max(bar.open, bar.close), bar.low)) ||
      bar.low.greaterThan(min(min(bar.open, bar.close), bar.high)) ||
      bar.quoteTurnover.lessThan(ZERO);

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
  const seriesContiguous = (series: typeof bars) =>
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

  const reasonCodes: string[] = [];
  // Abstain completely on incomplete windows: partial metrics must not look like valid event effects.
  if (gap) reasonCodes.push(incomplete ? 'INSUFFICIENT_WINDOW_BARS' : 'NON_CONTIGUOUS_BARS');
  const metrics = gap ? null : windowMetrics(pre, post);
  const rounded = (metric: ExactMetric) => {
    const value = metrics?.[metric] ?? null;
    return value && toDecimalString(roundTo(value, metricScale(metric), 'HALF_EVEN'));
  };
  /** The JSON number nearest to the decimal result: only for reading, nothing is calculated with it. */
  const approximate = (metric: ExactMetric) => metrics?.[metric]?.toNumber() ?? null;

  return {
    preReturn: approximate('preReturn'),
    postReturn: approximate('postReturn'),
    preQuoteTurnover: approximate('preQuoteTurnover'),
    postQuoteTurnover: approximate('postQuoteTurnover'),
    turnoverRatio: approximate('turnoverRatio'),
    preRealizedVol: approximate('preRealizedVol'),
    postRealizedVol: approximate('postRealizedVol'),
    realizedVolRatio: approximate('realizedVolRatio'),
    maxFavourableExcursion: approximate('maxFavourableExcursion'),
    maxAdverseExcursion: approximate('maxAdverseExcursion'),
    preBarCount: pre.length,
    postBarCount: post.length,
    qualityStatus: gap ? (incomplete ? 'INSUFFICIENT' : 'GAP') : 'VALID',
    reasonCodes,
    exact: {
      preReturn: rounded('preReturn'),
      postReturn: rounded('postReturn'),
      preQuoteTurnover: rounded('preQuoteTurnover'),
      postQuoteTurnover: rounded('postQuoteTurnover'),
      turnoverRatio: rounded('turnoverRatio'),
      preRealizedVol: rounded('preRealizedVol'),
      postRealizedVol: rounded('postRealizedVol'),
      realizedVolRatio: rounded('realizedVolRatio'),
      maxFavourableExcursion: rounded('maxFavourableExcursion'),
      maxAdverseExcursion: rounded('maxAdverseExcursion'),
    },
  };
}

type Window = { high: Decimal; low: Decimal; close: Decimal; quoteTurnover: Decimal }[];

/** Both windows are complete here, with at least two bars each. */
function windowMetrics(pre: Window, post: Window): Record<ExactMetric, Decimal | null> {
  const change = (value: Decimal, base: Decimal) => value.div(base).minus(1);
  const base = pre[pre.length - 1]!.close; // the last price before the event
  const preQuoteTurnover = sum(pre.map((bar) => bar.quoteTurnover));
  const postQuoteTurnover = sum(post.map((bar) => bar.quoteTurnover));
  const preRealizedVol = volatility(pre.map((bar) => bar.close));
  const postRealizedVol = volatility(post.map((bar) => bar.close));
  return {
    preReturn: change(base, pre[0]!.close),
    postReturn: change(post[post.length - 1]!.close, base),
    preQuoteTurnover,
    postQuoteTurnover,
    turnoverRatio: preQuoteTurnover.isZero() ? null : postQuoteTurnover.div(preQuoteTurnover),
    preRealizedVol,
    postRealizedVol,
    realizedVolRatio:
      preRealizedVol && postRealizedVol && !preRealizedVol.isZero()
        ? postRealizedVol.div(preRealizedVol)
        : null,
    maxFavourableExcursion: change(post.map((bar) => bar.high).reduce(max), base),
    maxAdverseExcursion: change(post.map((bar) => bar.low).reduce(min), base),
  };
}
