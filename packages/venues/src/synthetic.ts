import { createHash } from 'node:crypto';
import {
  Decimal,
  OBSERVATION_TRANSFORM_VERSION,
  type EquivalenceReview,
  type Instrument,
  type MarketObservation,
  type SourceRightsPolicy,
  type ThresholdTerms,
  type UnderlyingAsset,
} from '@synodos/domain';

/**
 * SYNTHETIC underlying-market fixtures (Notion 17 §3). Every asset, exchange and index here is FICTIONAL
 * (MCK "Mockcoin", SYN "Synthcoin", "Fictional Index Provider (FIX)", "Exchange X/Y/Z"), so no output can
 * be mistaken for real market data. Series are a deterministic function of (instrument, bar index), so
 * the same instant always yields the same bar: replays are reproducible and look-ahead is impossible
 * (a bar is only produced once its end time has passed).
 */

export const SYNTHETIC_TIMEFRAME_SEC = 300;
const ANCHOR_MS = Date.parse('2026-11-01T00:00:00Z');

export const SYNTHETIC_ASSETS: readonly UnderlyingAsset[] = [
  { assetId: 'mck', symbol: 'MCK', name: 'Mockcoin (fictional)', dataClass: 'SYNTHETIC' },
  { assetId: 'syn', symbol: 'SYN', name: 'Synthcoin (fictional)', dataClass: 'SYNTHETIC' },
];

export interface GeneratorSpec {
  instrument: Instrument;
  s0: string;
  /** Per-bar volatility in micro-log units (1e-6). */
  sigmaMicro: number;
  /** Mean reversion per bar towards s0 (keeps the fixture in a plausible band). */
  theta: number;
  /** Perpetual: basis over the index in micro units; null for spot/index. */
  basisMicro: number | null;
  /** The feed stops this many seconds before "now" (a STALE fixture); 0 = live. */
  lagSeconds: number;
  /** Shares the random path of another instrument (index ↔ spot ↔ perp of one asset). */
  pathOf: string;
  /** Missing-observation fixture: every bar whose index is a multiple of this is never published. */
  gapEvery?: number;
}

const inst = (
  instrumentId: string,
  assetId: string,
  kind: Instrument['kind'],
  exchange: string,
  sourceId: string,
): Instrument => ({
  instrumentId,
  assetId,
  kind,
  exchange,
  priceUnit: 'MCU',
  baseUnit: assetId.toUpperCase(),
  quoteUnit: 'MCU',
  sourceId,
  dataClass: 'SYNTHETIC',
});

/** σ ≈ 50% annualised on 5-minute bars ⇒ 0.5·sqrt(300/31.536e6) ≈ 0.00154 per bar. */
const SPECS: readonly GeneratorSpec[] = [
  {
    instrument: inst(
      'mck-index',
      'mck',
      'INDEX',
      'Fictional Index Provider (FIX)',
      'synthetic-fix',
    ),
    s0: '1500',
    sigmaMicro: 1542,
    theta: 1 / 4032,
    basisMicro: null,
    lagSeconds: 0,
    pathOf: 'mck',
  },
  {
    instrument: inst('mck-spot-x', 'mck', 'SPOT', 'Fictional Exchange X', 'synthetic-exchange-x'),
    s0: '1500',
    sigmaMicro: 1542,
    theta: 1 / 4032,
    basisMicro: null,
    lagSeconds: 0,
    pathOf: 'mck',
  },
  {
    instrument: inst(
      'mck-perp-y',
      'mck',
      'PERPETUAL',
      'Fictional Exchange Y',
      'synthetic-exchange-y',
    ),
    s0: '1500',
    sigmaMicro: 1542,
    theta: 1 / 4032,
    basisMicro: 600,
    lagSeconds: 0,
    pathOf: 'mck',
  },
  // SYN index feed is stale (stopped 3 hours ago): signals on it must abstain.
  {
    instrument: inst(
      'syn-index',
      'syn',
      'INDEX',
      'Fictional Index Provider (FIX)',
      'synthetic-fix',
    ),
    s0: '40',
    sigmaMicro: 2400,
    theta: 1 / 2016,
    basisMicro: null,
    lagSeconds: 3 * 3600,
    pathOf: 'syn',
  },
  // Exchange Z has UNKNOWN rights: its data must never produce a customer-facing signal.
  {
    instrument: inst('syn-spot-z', 'syn', 'SPOT', 'Fictional Exchange Z', 'synthetic-exchange-z'),
    s0: '40',
    sigmaMicro: 2400,
    theta: 1 / 2016,
    basisMicro: null,
    lagSeconds: 0,
    pathOf: 'syn',
  },
];

export const SYNTHETIC_INSTRUMENTS: readonly Instrument[] = SPECS.map((s) => s.instrument);

/** Rights for the underlying sources. Synthetic sources carry an internal fixture licence; Z is UNKNOWN. */
export const SYNTHETIC_SOURCE_POLICIES: readonly SourceRightsPolicy[] = [
  ...['synthetic-fix', 'synthetic-exchange-x', 'synthetic-exchange-y'].map(
    (sourceId): SourceRightsPolicy => ({
      sourceId,
      version: '2026-11-24.1',
      dataClass: 'SYNTHETIC',
      status: 'GRANTED',
      purposes: [
        'INGESTION',
        'STORAGE',
        'FEATURE_CALCULATION',
        'SIGNAL_GENERATION',
        'CUSTOMER_DISPLAY',
        'ALERT_DELIVERY',
        'EXPORT',
      ],
      approvalReference: 'SYNTHETIC-IN-REPO: generated data, no third-party source',
      expiresAt: '2027-12-31T00:00:00Z',
      notes: 'Synthetic fixture only. Grants nothing for any real provider.',
    }),
  ),
  {
    sourceId: 'synthetic-exchange-z',
    version: '2026-11-24.1',
    dataClass: 'SYNTHETIC',
    status: 'UNKNOWN',
    purposes: [],
    approvalReference: null,
    expiresAt: null,
    notes:
      'Deliberately UNKNOWN: demonstrates that unknown rights are never treated as permission.',
  },
];

function hashInt(...parts: (string | number)[]): number {
  return createHash('sha256').update(parts.join('|')).digest().readUInt32BE(0);
}
/** Approx. N(0,1) from four hashed uniforms (Irwin–Hall, variance-corrected). */
function z(path: string, k: number): number {
  let acc = 0;
  for (let i = 0; i < 4; i += 1) acc += hashInt(path, k, i) / 0xffffffff - 0.5;
  return acc * Math.sqrt(3);
}

/** Memoised integer log-price path (micro units) per asset path; deterministic and exact. */
const PATHS = new Map<string, number[]>();
function logPath(spec: GeneratorSpec, k: number): number {
  const key = `${spec.pathOf}|${spec.sigmaMicro}|${spec.theta}`;
  let arr = PATHS.get(key);
  if (!arr) PATHS.set(key, (arr = [0]));
  const k0 = Math.floor(ANCHOR_MS / (SYNTHETIC_TIMEFRAME_SEC * 1000));
  const idx = k - k0;
  if (idx < 0) return 0;
  for (let i = arr.length; i <= idx; i += 1) {
    const day = Math.floor(((k0 + i) * SYNTHETIC_TIMEFRAME_SEC) / 86_400);
    const regime = day % 7 === 3 ? 2 : 1; // one high-volatility day a week (volatility regimes)
    const prev = arr[i - 1]!;
    arr.push(
      prev -
        Math.round(prev * spec.theta) +
        Math.round(spec.sigmaMicro * regime * z(spec.pathOf, k0 + i)),
    );
  }
  return arr[idx]!;
}

function specOf(instrumentId: string): GeneratorSpec {
  const s = SPECS.find((x) => x.instrument.instrumentId === instrumentId);
  if (!s) throw new RangeError(`unknown synthetic instrument ${instrumentId}`);
  return s;
}

const fmt = (d: Decimal, dp = 6) => d.toDecimalPlaces(dp).toFixed(dp);

/** Close of `instrumentId` for the bar ENDING at bar index k. */
function closeAt(spec: GeneratorSpec, k: number): Decimal {
  const lp = new Decimal(logPath(spec, k)).dividedBy(1_000_000);
  let px = new Decimal(spec.s0).times(lp.exp());
  if (spec.instrument.kind === 'SPOT')
    px = px.times(
      new Decimal(1).plus(
        new Decimal((hashInt('x', spec.instrument.instrumentId, k) % 200) - 100).dividedBy(
          1_000_000,
        ),
      ),
    );
  if (spec.basisMicro !== null)
    px = px.times(
      new Decimal(1).plus(
        new Decimal(spec.basisMicro + ((hashInt('b', k) % 400) - 200)).dividedBy(1_000_000),
      ),
    );
  return px;
}

function barAt(spec: GeneratorSpec, k: number): MarketObservation {
  const tf = SYNTHETIC_TIMEFRAME_SEC;
  const end = new Date(k * tf * 1000).toISOString();
  const close = closeAt(spec, k);
  const open = closeAt(spec, k - 1);
  const hi = Decimal.max(open, close).times(
    new Decimal(1).plus(
      new Decimal(hashInt('h', spec.instrument.instrumentId, k) % 500).dividedBy(1_000_000),
    ),
  );
  const lo = Decimal.min(open, close).times(
    new Decimal(1).minus(
      new Decimal(hashInt('l', spec.instrument.instrumentId, k) % 500).dividedBy(1_000_000),
    ),
  );
  const vol = new Decimal(50 + (hashInt('v', spec.instrument.instrumentId, k) % 200));
  const buyShare = new Decimal(40 + (hashInt('t', spec.instrument.instrumentId, k) % 21)).dividedBy(
    100,
  );
  const isIndex = spec.instrument.kind === 'INDEX';
  const isPerp = spec.instrument.kind === 'PERPETUAL';
  return {
    instrumentId: spec.instrument.instrumentId,
    timeframeSec: tf,
    observedAt: end,
    receivedAt: end,
    open: fmt(open),
    high: fmt(hi),
    low: fmt(lo),
    close: fmt(close),
    // An index has no traded volume; it is reported as zero, never invented.
    baseVolume: isIndex ? '0' : fmt(vol, 4),
    quoteTurnover: isIndex ? '0' : fmt(vol.times(close), 4),
    tradeCount: isIndex ? 0 : 20 + (hashInt('n', spec.instrument.instrumentId, k) % 80),
    takerBuyBase: isIndex ? null : fmt(vol.times(buyShare), 4),
    takerSellBase: isIndex ? null : fmt(vol.times(new Decimal(1).minus(buyShare)), 4),
    openInterestBase: isPerp ? fmt(new Decimal(100_000 + (hashInt('oi', k) % 5000)), 2) : null,
    fundingRate: isPerp ? fmt(new Decimal(spec.basisMicro!).dividedBy(8_000_000), 8) : null,
    units: {
      price: spec.instrument.priceUnit,
      base: spec.instrument.baseUnit,
      quote: spec.instrument.quoteUnit,
    },
    sourceId: spec.instrument.sourceId,
    dataClass: 'SYNTHETIC',
    transformVersion: OBSERVATION_TRANSFORM_VERSION,
  };
}

/**
 * The `count` most recent COMPLETED bars of an instrument as of `asOf` (respecting the feed's lag).
 * Bars that end after `asOf` are never produced (no look-ahead).
 */
/**
 * The `count` most recent COMPLETED bars of a generator spec as of `asOf` (respecting the feed's lag and
 * any gap fixture). Bars that end after `asOf` are never produced (no look-ahead).
 */
export function barsForSpec(spec: GeneratorSpec, asOf: Date, count: number): MarketObservation[] {
  const tfMs = SYNTHETIC_TIMEFRAME_SEC * 1000;
  const lastK = Math.floor((asOf.getTime() - spec.lagSeconds * 1000) / tfMs);
  const out: MarketObservation[] = [];
  for (let k = lastK - count + 1; k <= lastK; k += 1) {
    if (spec.gapEvery && k % spec.gapEvery === 0) continue;
    out.push(barAt(spec, k));
  }
  return out;
}

/** The value a synthetic oracle reports for the bar ending exactly at `at` (null if not available). */
export function observedValueForSpec(spec: GeneratorSpec, at: Date, asOf: Date): Decimal | null {
  const tfMs = SYNTHETIC_TIMEFRAME_SEC * 1000;
  if (at.getTime() % tfMs !== 0) return null;
  if (at.getTime() + spec.lagSeconds * 1000 > asOf.getTime()) return null;
  const k = at.getTime() / tfMs;
  if (spec.gapEvery && k % spec.gapEvery === 0) return null;
  return new Decimal(barAt(spec, k).close);
}

/** Curated-catalogue bars (see barsForSpec). */
export function syntheticBars(
  instrumentId: string,
  asOf: Date,
  count: number,
): MarketObservation[] {
  return barsForSpec(specOf(instrumentId), asOf, count);
}

/** Curated-catalogue oracle value (see observedValueForSpec). */
export function syntheticObservedValue(instrumentId: string, at: Date, asOf: Date): Decimal | null {
  return observedValueForSpec(specOf(instrumentId), at, asOf);
}

/** Generator specs of the curated catalogue (used by the universe builder). */
export const CURATED_GENERATOR_SPECS: readonly GeneratorSpec[] = SPECS;

// ---------------------------------------------------------------------------------------------------
// Propositions (research view) and venue listings (each venue's own wording)
// ---------------------------------------------------------------------------------------------------

export interface SyntheticProposition {
  propositionId: string;
  title: string;
  category: 'Crypto';
  /** Underlying instruments the strategy may use as evidence/features (the reference first). */
  featureInstruments: string[];
  terms: ThresholdTerms;
}

const FIX_ORACLE = 'Fictional Index Provider (FIX)';
const base = (
  assetId: string,
  ref: string,
  comparator: ThresholdTerms['comparator'],
  threshold: string,
  observeAt: string,
): ThresholdTerms => ({
  assetId,
  referenceId: ref,
  priceDefinition: 'INDEX_CLOSE_5M',
  comparator,
  threshold,
  observeAt,
  timezone: 'UTC',
  precisionDecimals: 2,
  rounding: 'HALF_UP',
  oracle: FIX_ORACLE,
  missingData: 'FALLBACK_SOURCE',
  fallbackOracle: 'FIX secondary feed',
});

export const SYNTHETIC_PROPOSITIONS: readonly SyntheticProposition[] = [
  {
    propositionId: 'prop-mck-gte-1550-2027-03-31',
    title: 'MCK index ≥ 1,550.00 at 2027-03-31 16:00 UTC',
    category: 'Crypto',
    featureInstruments: ['mck-index', 'mck-spot-x', 'mck-perp-y'],
    terms: base('mck', 'mck-index', 'GTE', '1550.00', '2027-03-31T16:00:00Z'),
  },
  {
    propositionId: 'prop-mck-lt-1300-2027-03-31',
    title: 'MCK index < 1,300.00 at 2027-03-31 16:00 UTC',
    category: 'Crypto',
    featureInstruments: ['mck-index', 'mck-spot-x', 'mck-perp-y'],
    terms: base('mck', 'mck-index', 'LT', '1300.00', '2027-03-31T16:00:00Z'),
  },
  {
    propositionId: 'prop-mck-gte-1600-2027-06-30',
    title: 'MCK index ≥ 1,600.00 at 2027-06-30 16:00 UTC',
    category: 'Crypto',
    featureInstruments: ['mck-index', 'mck-spot-x'],
    terms: base('mck', 'mck-index', 'GTE', '1600.00', '2027-06-30T16:00:00Z'),
  },
  {
    propositionId: 'prop-mck-gt-1700-2027-06-30',
    title: 'MCK index > 1,700.00 at 2027-06-30 16:00 UTC',
    category: 'Crypto',
    featureInstruments: ['mck-index'],
    terms: base('mck', 'mck-index', 'GT', '1700.00', '2027-06-30T16:00:00Z'),
  },
  {
    propositionId: 'prop-syn-gte-40-2027-03-31',
    title: 'SYN index ≥ 40.00 at 2027-03-31 16:00 UTC',
    category: 'Crypto',
    featureInstruments: ['syn-index'],
    terms: base('syn', 'syn-index', 'GTE', '40.00', '2027-03-31T16:00:00Z'),
  },
  {
    propositionId: 'prop-synz-gte-25-2027-03-31',
    title: 'SYN on Exchange Z ≥ 25.00 at 2027-03-31 16:00 UTC',
    category: 'Crypto',
    featureInstruments: ['syn-spot-z'],
    terms: {
      ...base('syn', 'syn-spot-z', 'GTE', '25.00', '2027-03-31T16:00:00Z'),
      priceDefinition: 'EXCHANGE_CLOSE_5M',
      oracle: 'Fictional Exchange Z',
      missingData: 'RESOLVE_NO',
      fallbackOracle: null,
    },
  },
];

export interface SyntheticListing {
  listingId: string;
  venueId: 'mock' | 'mock_alt';
  marketId: string;
  propositionId: string;
  /** Outcome of the listed contract that is TRUE when the proposition is true. */
  yesOutcomeId: 'yes';
  wording: string;
  terms: ThresholdTerms;
  review: EquivalenceReview | null;
}

const prop = (id: string) => SYNTHETIC_PROPOSITIONS.find((p) => p.propositionId === id)!.terms;

export const SYNTHETIC_LISTINGS: readonly SyntheticListing[] = [
  {
    listingId: 'lst-mock-mck-1550',
    venueId: 'mock',
    marketId: 'syn-mck-1550-mar27',
    propositionId: 'prop-mck-gte-1550-2027-03-31',
    yesOutcomeId: 'yes',
    wording:
      'At or above 1550.00 on the FIX MCK index, 5-minute close ending 16:00 UTC, 31 Mar 2027',
    terms: prop('prop-mck-gte-1550-2027-03-31'),
    review: null,
  },
  {
    listingId: 'lst-alt-mck-1550',
    venueId: 'mock_alt',
    marketId: 'alt-mck-1550-mar27',
    propositionId: 'prop-mck-gte-1550-2027-03-31',
    yesOutcomeId: 'yes',
    wording: '≥ 1,550.00 at 12:00 America/New_York (UTC−04:00), 31 Mar 2027',
    terms: {
      ...prop('prop-mck-gte-1550-2027-03-31'),
      observeAt: '2027-03-31T12:00:00-04:00',
      timezone: 'America/New_York',
    },
    review: {
      reviewedBy: 'synthetic-fixture-review',
      reviewedAt: '2026-11-24T00:00:00Z',
      normalization:
        '12:00 America/New_York on 31 Mar 2027 (EDT, UTC−04:00) is exactly 16:00 UTC; all other terms identical',
    },
  },
  {
    listingId: 'lst-mock-mck-lt1300',
    venueId: 'mock',
    marketId: 'syn-mck-below-1300-mar27',
    propositionId: 'prop-mck-lt-1300-2027-03-31',
    yesOutcomeId: 'yes',
    wording: 'Below 1300.00 on the FIX MCK index at 16:00 UTC, 31 Mar 2027',
    terms: prop('prop-mck-lt-1300-2027-03-31'),
    review: null,
  },
  {
    listingId: 'lst-alt-mck-lt1300',
    venueId: 'mock_alt',
    marketId: 'alt-mck-below-1300-mar27',
    propositionId: 'prop-mck-lt-1300-2027-03-31',
    yesOutcomeId: 'yes',
    wording: 'Exchange X last trade before 16:00 UTC below 1300 (different reference and oracle)',
    terms: {
      ...prop('prop-mck-lt-1300-2027-03-31'),
      referenceId: 'mck-spot-x',
      priceDefinition: 'LAST_TRADE',
      oracle: 'Fictional Exchange X',
    },
    review: null,
  },
  {
    listingId: 'lst-mock-mck-1600',
    venueId: 'mock',
    marketId: 'syn-mck-1600-jun27',
    propositionId: 'prop-mck-gte-1600-2027-06-30',
    yesOutcomeId: 'yes',
    wording: 'At or above 1600.00 on the FIX MCK index at 16:00 UTC, 30 Jun 2027',
    terms: prop('prop-mck-gte-1600-2027-06-30'),
    review: null,
  },
  {
    listingId: 'lst-alt-mck-1700',
    venueId: 'mock_alt',
    marketId: 'alt-mck-1700-jun27',
    propositionId: 'prop-mck-gt-1700-2027-06-30',
    yesOutcomeId: 'yes',
    wording: '"Above 1700 at the end of June" — oracle and missing-data rule not stated',
    terms: {
      ...prop('prop-mck-gt-1700-2027-06-30'),
      oracle: null,
      missingData: 'UNSPECIFIED',
      fallbackOracle: null,
    },
    review: null,
  },
  {
    listingId: 'lst-mock-syn-40',
    venueId: 'mock',
    marketId: 'syn-syn-40-mar27',
    propositionId: 'prop-syn-gte-40-2027-03-31',
    yesOutcomeId: 'yes',
    wording: 'At or above 40.00 on the FIX SYN index at 16:00 UTC, 31 Mar 2027',
    terms: prop('prop-syn-gte-40-2027-03-31'),
    review: null,
  },
  {
    listingId: 'lst-mock-synz-25',
    venueId: 'mock',
    marketId: 'syn-synz-25-mar27',
    propositionId: 'prop-synz-gte-25-2027-03-31',
    yesOutcomeId: 'yes',
    wording: 'Exchange Z SYN close at or above 25.00 at 16:00 UTC, 31 Mar 2027',
    terms: prop('prop-synz-gte-25-2027-03-31'),
    review: null,
  },
];

/**
 * Replay (walk-forward) propositions: one per day at 16:00 UTC with thresholds at the spot level and
 * ±2% / ±4% around a FIXED reference (1500), so the set does not depend on the outcome (no selection
 * look-ahead). Used only by the replay harness; never listed on a venue.
 */
export function replayPropositions(fromDay: string, days: number): SyntheticProposition[] {
  const out: SyntheticProposition[] = [];
  const start = Date.parse(`${fromDay}T16:00:00Z`);
  for (let d = 0; d < days; d += 1) {
    const at = new Date(start + d * 86_400_000).toISOString().replace('.000Z', 'Z');
    for (const k of ['1440.00', '1470.00', '1500.00', '1530.00', '1560.00'])
      out.push({
        propositionId: `replay-mck-gte-${k}-${at.slice(0, 10)}`,
        title: `REPLAY: MCK index ≥ ${k} at ${at}`,
        category: 'Crypto',
        featureInstruments: ['mck-index'],
        terms: base('mck', 'mck-index', 'GTE', k, at),
      });
  }
  return out;
}
