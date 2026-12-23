import { z } from 'zod';
import { Decimal, ZERO, dec, isDecimalString } from '../decimal';
import { DataClass, DecimalString, IsoDateTime } from '../contracts/common';

/**
 * Underlying-market intelligence (Notion 17 §3). This is a RESEARCH/EVIDENCE layer for event contracts,
 * never a crypto execution feature. Spot and perpetual instruments are distinct entities and are never
 * merged into one series.
 */

export const InstrumentKind = z.enum(['SPOT', 'PERPETUAL', 'INDEX']);
export type InstrumentKind = z.infer<typeof InstrumentKind>;

export const UnderlyingAsset = z.object({
  assetId: z.string().min(1),
  symbol: z.string().min(1),
  name: z.string().min(1),
  dataClass: DataClass,
});
export type UnderlyingAsset = z.infer<typeof UnderlyingAsset>;

export const Instrument = z.object({
  instrumentId: z.string().min(1),
  assetId: z.string().min(1),
  kind: InstrumentKind,
  /** Exchange or index provider that defines this instrument. */
  exchange: z.string().min(1),
  /** Units are explicit so incompatible series cannot be combined silently. */
  priceUnit: z.string().min(1),
  baseUnit: z.string().min(1),
  quoteUnit: z.string().min(1),
  sourceId: z.string().min(1),
  dataClass: DataClass,
});
export type Instrument = z.infer<typeof Instrument>;

export const OBSERVATION_TRANSFORM_VERSION = 'obs-bar-normalize-v1';

/** One normalized OHLCV bar. `observedAt` is the bar END (UTC). Optional fields are null when unsupported. */
export const MarketObservation = z.object({
  instrumentId: z.string().min(1),
  timeframeSec: z.number().int().positive(),
  observedAt: IsoDateTime,
  receivedAt: IsoDateTime,
  open: DecimalString,
  high: DecimalString,
  low: DecimalString,
  close: DecimalString,
  /** Volume in the instrument's base unit. */
  baseVolume: DecimalString,
  /** Turnover in the instrument's quote unit. */
  quoteTurnover: DecimalString,
  tradeCount: z.number().int().nonnegative(),
  /** Aggressor (taker) volumes, base unit; null when the source does not define them. */
  takerBuyBase: DecimalString.nullable(),
  takerSellBase: DecimalString.nullable(),
  /** Perpetual-only fields; null unless the source definition is explicitly supported. */
  openInterestBase: DecimalString.nullable(),
  fundingRate: DecimalString.nullable(),
  units: z.object({ price: z.string(), base: z.string(), quote: z.string() }),
  sourceId: z.string().min(1),
  dataClass: DataClass,
  transformVersion: z.string().min(1),
});
export type MarketObservation = z.infer<typeof MarketObservation>;

export type QualityIssueCode =
  | 'EMPTY_SERIES'
  | 'STALE'
  | 'MISSING_INTERVAL'
  | 'DUPLICATE'
  | 'OUT_OF_ORDER'
  | 'INVALID_VALUE'
  | 'NON_UTC_TIMESTAMP'
  | 'MISALIGNED_TIMESTAMP'
  | 'DISCONTINUITY'
  | 'INCOMPATIBLE_UNITS'
  | 'MIXED_INSTRUMENTS'
  | 'INCOMPLETE';

export interface QualityIssue {
  code: QualityIssueCode;
  detail: string;
  at?: string;
}

export type QualityState = 'OK' | 'DEGRADED' | 'UNUSABLE';

export interface QualityAssessment {
  state: QualityState;
  issues: QualityIssue[];
  /** Age of the latest bar at assessment time, ms (null for an empty series). */
  latestAgeMs: number | null;
  barCount: number;
  checkedAt: string;
}

export interface QualityOptions {
  now: Date;
  /** Latest bar older than this is STALE (UNUSABLE). */
  maxAgeMs: number;
  /** A single-bar absolute log move above this is a suspicious DISCONTINUITY. Default 0.25. */
  maxAbsLogReturn?: Decimal;
  /** Fraction of missing intervals tolerated before the series is UNUSABLE. Default 0.05. */
  maxMissingFraction?: Decimal;
  /** Minimum bars required. Default 12. */
  minBars?: number;
}

/** Issues that make a series unusable for signal generation (fail closed). */
const BLOCKING: readonly QualityIssueCode[] = [
  'EMPTY_SERIES',
  'STALE',
  'INVALID_VALUE',
  'NON_UTC_TIMESTAMP',
  'MIXED_INSTRUMENTS',
  'INCOMPATIBLE_UNITS',
  'INCOMPLETE',
  'OUT_OF_ORDER',
];

/**
 * Data-quality assessment for ONE instrument's bar series. Deterministic and pure. Freshness and quality
 * are first-class inputs: the signal pipeline abstains on UNUSABLE and discloses DEGRADED.
 */
export function assessObservationQuality(
  series: readonly MarketObservation[],
  opts: QualityOptions,
): QualityAssessment {
  const issues: QualityIssue[] = [];
  const checkedAt = opts.now.toISOString();
  const maxAbs = opts.maxAbsLogReturn ?? dec('0.25');
  const minBars = opts.minBars ?? 12;
  if (series.length === 0) {
    return {
      state: 'UNUSABLE',
      issues: [{ code: 'EMPTY_SERIES', detail: 'no observations' }],
      latestAgeMs: null,
      barCount: 0,
      checkedAt,
    };
  }
  const first = series[0]!;
  const ids = new Set(series.map((o) => o.instrumentId));
  if (ids.size > 1)
    issues.push({ code: 'MIXED_INSTRUMENTS', detail: `series mixes ${[...ids].join(', ')}` });
  const unitKeys = new Set(series.map((o) => `${o.units.price}|${o.units.base}|${o.units.quote}`));
  const tfs = new Set(series.map((o) => o.timeframeSec));
  if (unitKeys.size > 1 || tfs.size > 1)
    issues.push({
      code: 'INCOMPATIBLE_UNITS',
      detail: 'units or timeframe differ within the series',
    });
  const tf = first.timeframeSec * 1000;

  const seen = new Set<string>();
  let prevTs: number | null = null;
  let prevClose: Decimal | null = null;
  let missing = 0;
  for (const o of series) {
    if (!o.observedAt.endsWith('Z') || !o.receivedAt.endsWith('Z'))
      issues.push({
        code: 'NON_UTC_TIMESTAMP',
        detail: 'timestamps must be UTC (Z)',
        at: o.observedAt,
      });
    const ts = Date.parse(o.observedAt);
    if (Number.isNaN(ts)) {
      issues.push({ code: 'INVALID_VALUE', detail: 'unparseable observedAt', at: o.observedAt });
      continue;
    }
    if (ts % tf !== 0)
      issues.push({
        code: 'MISALIGNED_TIMESTAMP',
        detail: 'bar end not on the timeframe grid',
        at: o.observedAt,
      });
    if (seen.has(o.observedAt)) {
      issues.push({ code: 'DUPLICATE', detail: 'duplicate bar', at: o.observedAt });
      continue;
    }
    seen.add(o.observedAt);
    if (prevTs !== null) {
      if (ts < prevTs)
        issues.push({
          code: 'OUT_OF_ORDER',
          detail: 'bar earlier than predecessor',
          at: o.observedAt,
        });
      else if (ts - prevTs > tf) {
        const gap = Math.round((ts - prevTs) / tf) - 1;
        missing += gap;
        issues.push({
          code: 'MISSING_INTERVAL',
          detail: `${gap} bar(s) missing`,
          at: o.observedAt,
        });
      }
    }
    const fields = [o.open, o.high, o.low, o.close, o.baseVolume, o.quoteTurnover];
    if (!fields.every((f) => isDecimalString(f))) {
      issues.push({
        code: 'INCOMPLETE',
        detail: 'required numeric field missing',
        at: o.observedAt,
      });
      continue;
    }
    const [op, hi, lo, cl, vol, turn] = fields.map((f) => dec(f));
    const invalid =
      op!.lessThanOrEqualTo(0) ||
      lo!.lessThanOrEqualTo(0) ||
      hi!.lessThan(lo!) ||
      cl!.greaterThan(hi!) ||
      cl!.lessThan(lo!) ||
      op!.greaterThan(hi!) ||
      op!.lessThan(lo!) ||
      vol!.isNegative() ||
      turn!.isNegative() ||
      o.tradeCount < 0 ||
      Date.parse(o.receivedAt) < ts;
    if (invalid)
      issues.push({ code: 'INVALID_VALUE', detail: 'inconsistent OHLCV values', at: o.observedAt });
    if (prevClose && !invalid) {
      const move = cl!.dividedBy(prevClose).ln().abs();
      if (move.greaterThan(maxAbs))
        issues.push({
          code: 'DISCONTINUITY',
          detail: `|log return| ${move.toFixed(4)}`,
          at: o.observedAt,
        });
    }
    if (!invalid) prevClose = cl!;
    prevTs = Math.max(prevTs ?? ts, ts);
  }
  const latest = Math.max(
    ...series.map((o) => Date.parse(o.observedAt)).filter((t) => !Number.isNaN(t)),
  );
  const latestAgeMs = opts.now.getTime() - latest;
  if (latestAgeMs > opts.maxAgeMs)
    issues.push({ code: 'STALE', detail: `latest bar is ${Math.round(latestAgeMs / 1000)}s old` });
  if (seen.size < minBars)
    issues.push({ code: 'INCOMPLETE', detail: `${seen.size} bars < minimum ${minBars}` });
  const expected = seen.size + missing;
  const missingFraction = expected > 0 ? new Decimal(missing).dividedBy(expected) : ZERO;
  const tooSparse = missingFraction.greaterThan(opts.maxMissingFraction ?? dec('0.05'));
  const blocking = issues.some((i) => BLOCKING.includes(i.code)) || tooSparse;
  return {
    state: blocking ? 'UNUSABLE' : issues.length ? 'DEGRADED' : 'OK',
    issues,
    latestAgeMs,
    barCount: seen.size,
    checkedAt,
  };
}

export const FEATURE_SET_VERSION = 'underlying-features-v1';

export interface UnderlyingFeatures {
  featureSetVersion: typeof FEATURE_SET_VERSION;
  instrumentId: string;
  kind: InstrumentKind;
  lastClose: string;
  lastObservedAt: string;
  barCount: number;
  timeframeSec: number;
  /** Realized volatility of log returns per bar (sample std. dev.). */
  volPerBar: string;
  /** volPerBar scaled to one second: volPerBar / sqrt(timeframeSec). */
  volPerSqrtSecond: string;
  /** Simple return over the window. */
  windowReturn: string;
  vwap: string;
  totalBaseVolume: string;
  totalQuoteTurnover: string;
  tradeCount: number;
  /** Cumulative volume delta (taker buy − taker sell, base units); null if the source lacks taker fields. */
  cvd: string | null;
  units: MarketObservation['units'];
  sourceId: string;
  dataClass: MarketObservation['dataClass'];
}

/**
 * Feature calculation for ONE instrument (refuses mixed series). Volume is evidence, never a directional
 * signal by itself (Notion 17 §3).
 */
export function deriveUnderlyingFeatures(
  instrument: Instrument,
  series: readonly MarketObservation[],
): UnderlyingFeatures {
  if (series.length < 3) throw new RangeError('at least 3 bars are required');
  if (series.some((o) => o.instrumentId !== instrument.instrumentId))
    throw new RangeError('series contains another instrument; Spot and perpetual are never merged');
  const sorted = [...series].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const closes = sorted.map((o) => dec(o.close));
  const rets: Decimal[] = [];
  for (let i = 1; i < closes.length; i += 1) rets.push(closes[i]!.dividedBy(closes[i - 1]!).ln());
  const mean = rets.reduce((a, b) => a.plus(b), ZERO).dividedBy(rets.length);
  const variance = rets
    .reduce((a, r) => a.plus(r.minus(mean).pow(2)), ZERO)
    .dividedBy(Math.max(1, rets.length - 1));
  const volPerBar = variance.sqrt();
  const tf = sorted[0]!.timeframeSec;
  let vol = ZERO;
  let turnover = ZERO;
  let trades = 0;
  let cvd: Decimal | null = ZERO;
  for (const o of sorted) {
    vol = vol.plus(dec(o.baseVolume));
    turnover = turnover.plus(dec(o.quoteTurnover));
    trades += o.tradeCount;
    if (cvd && o.takerBuyBase !== null && o.takerSellBase !== null)
      cvd = cvd.plus(dec(o.takerBuyBase)).minus(dec(o.takerSellBase));
    else cvd = null;
  }
  const last = sorted[sorted.length - 1]!;
  return {
    featureSetVersion: FEATURE_SET_VERSION,
    instrumentId: instrument.instrumentId,
    kind: instrument.kind,
    lastClose: last.close,
    lastObservedAt: last.observedAt,
    barCount: sorted.length,
    timeframeSec: tf,
    volPerBar: volPerBar.toFixed(10),
    volPerSqrtSecond: volPerBar.dividedBy(new Decimal(tf).sqrt()).toFixed(12),
    windowReturn: closes[closes.length - 1]!.dividedBy(closes[0]!).minus(1).toFixed(10),
    vwap: vol.isZero() ? last.close : turnover.dividedBy(vol).toFixed(10),
    totalBaseVolume: vol.toFixed(10),
    totalQuoteTurnover: turnover.toFixed(10),
    tradeCount: trades,
    cvd: cvd ? cvd.toFixed(10) : null,
    units: last.units,
    sourceId: last.sourceId,
    dataClass: last.dataClass,
  };
}
