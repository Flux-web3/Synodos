import { createHash } from 'node:crypto';
import type {
  BinaryEventTerms,
  Decimal,
  EquivalenceReview,
  Instrument,
  MarketObservation,
  SourceRightsPolicy,
  ThresholdTerms,
  UnderlyingAsset,
} from '@synodos/domain';
import type { MockMarketSeed } from './mock';
import {
  barsForSpec,
  CURATED_GENERATOR_SPECS,
  observedValueForSpec,
  SYNTHETIC_ASSETS,
  SYNTHETIC_SOURCE_POLICIES,
  type GeneratorSpec,
} from './synthetic';

/**
 * Deterministic SYNTHETIC research universe (Workstream A2). Every asset, index, exchange, team, country,
 * company and parliament is FICTIONAL; nothing here is, or resembles, a real market or a real price.
 * The same (seed, size, revision) always yields byte-identical fixtures, so tests and replays are
 * reproducible. `revision` models catalogue updates: revision 2 changes some listing wording/terms and
 * delists others, so versioning and "never mutate history" can be exercised.
 */

export const UNIVERSE_PROFILES = {
  demo: 0,
  small: 50,
  medium: 500,
  large: 2500,
  stress: 10_000,
} as const;
export type UniverseProfile = keyof typeof UNIVERSE_PROFILES;

export type UniverseCategory =
  'Crypto' | 'Economics' | 'Technology' | 'Sports' | 'Politics' | 'Culture';

export interface UniverseProposition {
  propositionId: string;
  kind: 'THRESHOLD' | 'BINARY_EVENT';
  title: string;
  category: UniverseCategory;
  featureInstruments: string[];
  terms: ThresholdTerms | BinaryEventTerms;
  /** Fixture lifecycle. RESOLVED/DISPUTED propositions are already past (or contested). */
  lifecycle: 'ACTIVE' | 'RESOLVED' | 'DISPUTED';
  /** Binary events only: the synthetic recorded outcome once resolved. */
  recordedOutcome: 'YES' | 'NO' | 'VOID' | null;
  /** Fixture: deliberately malformed item (must be isolated by catalogue sync, never crash it). */
  malformed: boolean;
}

export interface UniverseListing {
  listingId: string;
  venueId: 'mock' | 'mock_alt';
  marketId: string;
  propositionId: string;
  yesOutcomeId: 'yes';
  wording: string;
  terms: ThresholdTerms | BinaryEventTerms;
  review: EquivalenceReview | null;
  status: 'ACTIVE' | 'DELISTED';
}

export interface SyntheticUniverse {
  seed: string;
  size: number;
  revision: number;
  assets: UnderlyingAsset[];
  instruments: Instrument[];
  specs: GeneratorSpec[];
  policies: SourceRightsPolicy[];
  propositions: UniverseProposition[];
  listings: UniverseListing[];
  seeds: { mock: MockMarketSeed[]; mock_alt: MockMarketSeed[] };
}

const h = (...parts: (string | number)[]) =>
  createHash('sha256').update(parts.join('|')).digest().readUInt32BE(0);
const pick = <T>(xs: readonly T[], n: number): T => xs[n % xs.length]!;
const pad = (n: number, w = 4) => String(n).padStart(w, '0');

const SYNTH_PURPOSES: SourceRightsPolicy['purposes'] = [
  'INGESTION',
  'STORAGE',
  'FEATURE_CALCULATION',
  'SIGNAL_GENERATION',
  'CUSTOMER_DISPLAY',
  'ALERT_DELIVERY',
  'EXPORT',
];
const granted = (sourceId: string, notes: string): SourceRightsPolicy => ({
  sourceId,
  version: 'universe-2026-11-25.1',
  dataClass: 'SYNTHETIC',
  status: 'GRANTED',
  purposes: SYNTH_PURPOSES,
  approvalReference: 'SYNTHETIC-IN-REPO: generated data, no third-party source',
  expiresAt: '2027-12-31T00:00:00Z',
  notes,
});

/** Underlying sources of the universe: granted, unknown (restricted) and blocked fixtures. */
export const UNIVERSE_SOURCE_POLICIES: readonly SourceRightsPolicy[] = [
  granted(
    'synthetic-fix-universe',
    'Synthetic universe index fixture. Grants nothing for any real provider.',
  ),
  granted('synthetic-exchange-v', 'Synthetic universe spot/perp venue fixture.'),
  {
    sourceId: 'synthetic-exchange-w',
    version: 'universe-2026-11-25.1',
    dataClass: 'SYNTHETIC',
    status: 'UNKNOWN',
    purposes: [],
    approvalReference: null,
    expiresAt: null,
    notes: 'Deliberately UNKNOWN rights: never ingested, computed on or displayed.',
  },
  {
    sourceId: 'synthetic-fix-restricted',
    version: 'universe-2026-11-25.1',
    dataClass: 'SYNTHETIC',
    status: 'BLOCKED_BY_TERMS',
    purposes: [],
    approvalReference: null,
    expiresAt: null,
    notes: 'Deliberately BLOCKED: models a source whose terms forbid the use case.',
  },
];

const THRESHOLD_DATES = [
  '2026-12-31T16:00:00Z',
  '2027-01-29T16:00:00Z',
  '2027-03-31T16:00:00Z',
  '2027-06-30T16:00:00Z',
  '2027-09-30T16:00:00Z',
];
const RESOLVED_DATE = '2026-11-20T16:00:00Z';
const BINARY_DATES = [
  '2026-12-15T20:00:00Z',
  '2027-02-27T18:00:00Z',
  '2027-05-31T12:00:00Z',
  '2027-10-01T09:00:00Z',
];

const BINARY: Record<
  Exclude<UniverseCategory, 'Crypto'>,
  { entities: string[]; verbs: string[]; source: string }
> = {
  Economics: {
    entities: [
      'the Republic of Arvenia',
      'the Valdorian Federation',
      'the Kingdom of Ostria',
      'the Lumen Isles',
    ],
    verbs: [
      'reports headline inflation above 3.0%',
      'cuts its policy rate',
      'reports quarterly growth above 1.0%',
      'reports unemployment below 5.0%',
    ],
    source: 'Fictional National Statistics Office',
  },
  Technology: {
    entities: [
      'Nimbus Fictional Labs',
      'Quillon Robotics (fictional)',
      'Halcyon Devices (fictional)',
      'Orrery Software (fictional)',
    ],
    verbs: [
      'ships its announced headset',
      'publishes its open model',
      'opens its second factory',
      'reaches 10 million users',
    ],
    source: 'Fictional Tech Registry',
  },
  Sports: {
    entities: [
      'Rivermouth FC (fictional)',
      'Harbour City Comets (fictional)',
      'Ashdale Rovers (fictional)',
      'Northpoint Wolves (fictional)',
    ],
    verbs: [
      'wins the Fictional League final',
      'finishes in the top four of the Fictional Premier Division',
      'wins the Fictional Cup',
      'is promoted',
    ],
    source: 'Fictional League Authority',
  },
  Politics: {
    entities: [
      'the Parliament of Valdoria',
      'the Senate of Arvenia',
      'the Council of Ostria',
      'the Assembly of the Lumen Isles',
    ],
    verbs: [
      'passes the Fictional Budget Act',
      'confirms a new prime minister',
      'calls an early election',
      'ratifies the Fictional Trade Accord',
    ],
    source: 'Fictional Electoral Commission',
  },
  Culture: {
    entities: [
      'the film "Fictional Tides"',
      'the album "Glass Harbour" (fictional)',
      'the novel "Paper Moons" (fictional)',
      'the series "North Light" (fictional)',
    ],
    verbs: [
      'wins the Fictional Arts Award',
      'tops the Fictional Charts',
      'is renewed for a second season',
      'sells one million copies',
    ],
    source: 'Fictional Arts Academy',
  },
};

export function universeSize(profile: string | number): number {
  if (typeof profile === 'number') return profile;
  if (/^\d+$/.test(profile)) return Number(profile);
  if (!(profile in UNIVERSE_PROFILES)) throw new RangeError(`unknown universe profile ${profile}`);
  return UNIVERSE_PROFILES[profile as UniverseProfile];
}

export function buildSyntheticUniverse(opts: {
  size: number;
  seed?: string;
  revision?: number;
}): SyntheticUniverse {
  const seed = opts.seed ?? 'synodos-universe-v1';
  const revision = opts.revision ?? 1;
  const size = Math.max(0, Math.floor(opts.size));
  const empty: SyntheticUniverse = {
    seed,
    size,
    revision,
    assets: [],
    instruments: [],
    specs: [],
    policies: [],
    propositions: [],
    listings: [],
    seeds: { mock: [], mock_alt: [] },
  };
  if (size === 0) return empty;

  // ---- Underlying assets (index / spot / perpetual each) ----
  const nAssets = Math.min(120, Math.max(3, Math.ceil(size / 25)));
  const assets: UnderlyingAsset[] = [];
  const instruments: Instrument[] = [];
  const specs: GeneratorSpec[] = [];
  const s0OfAsset = new Map<string, number>();
  for (let a = 0; a < nAssets; a += 1) {
    const assetId = `qx${pad(a + 1, 3)}`;
    const symbol = assetId.toUpperCase();
    assets.push({ assetId, symbol, name: `${symbol} (fictional asset)`, dataClass: 'SYNTHETIC' });
    const s0 = 20 + (h(seed, assetId, 's0') % 4980);
    s0OfAsset.set(assetId, s0);
    const sigma = 900 + (h(seed, assetId, 'sigma') % 1600);
    const indexSource = a % 9 === 8 ? 'synthetic-fix-restricted' : 'synthetic-fix-universe';
    const spotSource = a % 7 === 6 ? 'synthetic-exchange-w' : 'synthetic-exchange-v';
    const lag = a % 11 === 10 ? 2 * 3600 : 0; // stale index fixture
    const gap = a % 13 === 12 ? 7 : a % 13 === 5 ? 40 : undefined; // missing observations (unusable / degraded)
    const mk = (
      kind: Instrument['kind'],
      suffix: string,
      exchange: string,
      sourceId: string,
      basis: number | null,
    ): void => {
      const inst: Instrument = {
        instrumentId: `${assetId}-${suffix}`,
        assetId,
        kind,
        exchange,
        priceUnit: 'FCU',
        baseUnit: symbol,
        quoteUnit: 'FCU',
        sourceId,
        dataClass: 'SYNTHETIC',
      };
      instruments.push(inst);
      specs.push({
        instrument: inst,
        s0: String(s0),
        sigmaMicro: sigma,
        theta: 1 / 4032,
        basisMicro: basis,
        lagSeconds: kind === 'INDEX' ? lag : 0,
        pathOf: `universe-${seed}-${assetId}`,
        gapEvery: kind === 'INDEX' ? gap : undefined,
      });
    };
    mk('INDEX', 'index', 'Fictional Index Provider (FIX)', indexSource, null);
    mk(
      'SPOT',
      'spot',
      a % 7 === 6 ? 'Fictional Exchange W' : 'Fictional Exchange V',
      spotSource,
      null,
    );
    mk(
      'PERPETUAL',
      'perp',
      'Fictional Exchange V',
      'synthetic-exchange-v',
      300 + (h(seed, assetId, 'basis') % 900),
    );
  }

  // ---- Propositions ----
  const propositions: UniverseProposition[] = [];
  const nonCrypto: Exclude<UniverseCategory, 'Crypto'>[] = [
    'Economics',
    'Technology',
    'Sports',
    'Politics',
    'Culture',
  ];
  for (let i = 0; i < size; i += 1) {
    const r = h(seed, 'prop', i);
    const isThreshold = i % 5 < 3; // 60% crypto threshold, 40% binary events
    const malformed = i % 97 === 96;
    if (isThreshold) {
      const asset = assets[i % nAssets]!;
      const s0 = s0OfAsset.get(asset.assetId)!;
      const pct = [-0.1, -0.05, 0, 0.05, 0.1][r % 5]!;
      const threshold = (s0 * (1 + pct)).toFixed(2);
      const resolved = i % 31 === 30;
      const observeAt = resolved ? RESOLVED_DATE : pick(THRESHOLD_DATES, r >>> 3);
      const comparator = (r >>> 7) % 4 === 0 ? 'LT' : 'GTE';
      const terms: ThresholdTerms = {
        assetId: asset.assetId,
        referenceId: `${asset.assetId}-index`,
        priceDefinition: 'INDEX_CLOSE_5M',
        comparator,
        threshold,
        observeAt,
        timezone: 'UTC',
        precisionDecimals: 2,
        rounding: 'HALF_UP',
        oracle: 'Fictional Index Provider (FIX)',
        missingData: 'FALLBACK_SOURCE',
        fallbackOracle: 'FIX secondary feed',
      };
      propositions.push({
        propositionId: `u${pad(i)}-${asset.assetId}-${comparator.toLowerCase()}-${threshold.replace('.', 'p')}-${observeAt.slice(0, 10)}`,
        kind: 'THRESHOLD',
        title: `${asset.symbol} index ${comparator === 'LT' ? '<' : '≥'} ${threshold} at ${observeAt.slice(0, 16).replace('T', ' ')} UTC (fictional)`,
        category: 'Crypto',
        featureInstruments: [
          `${asset.assetId}-index`,
          `${asset.assetId}-spot`,
          `${asset.assetId}-perp`,
        ],
        terms: malformed ? ({ ...terms, threshold: 'not-a-number' } as ThresholdTerms) : terms,
        lifecycle: resolved ? 'RESOLVED' : 'ACTIVE',
        recordedOutcome: null,
        malformed,
      });
    } else {
      const category = pick(nonCrypto, r >>> 13);
      const spec = BINARY[category];
      const entity = pick(spec.entities, r);
      const verb = pick(spec.verbs, r >>> 4);
      const resolved = i % 29 === 28;
      const disputed = i % 37 === 36;
      const resolveAt = resolved ? RESOLVED_DATE : pick(BINARY_DATES, r >>> 9);
      const terms: BinaryEventTerms = {
        event: `${entity} ${verb} by ${resolveAt.slice(0, 10)}`,
        resolutionSource: spec.source,
        resolveAt,
        timezone: 'UTC',
        cancellationRule: 'VOID',
      };
      propositions.push({
        propositionId: `u${pad(i)}-${category.toLowerCase()}-${resolveAt.slice(0, 10)}`,
        kind: 'BINARY_EVENT',
        title: `Will ${terms.event}? (fictional)`,
        category,
        featureInstruments: [],
        terms: malformed ? ({ ...terms, resolveAt: 'never' } as BinaryEventTerms) : terms,
        lifecycle: disputed ? 'DISPUTED' : resolved ? 'RESOLVED' : 'ACTIVE',
        recordedOutcome: resolved ? (r % 2 === 0 ? 'YES' : 'NO') : null,
        malformed,
      });
    }
  }

  // ---- Listings and venue market seeds ----
  const listings: UniverseListing[] = [];
  const seeds: SyntheticUniverse['seeds'] = { mock: [], mock_alt: [] };
  propositions.forEach((p, i) => {
    const r = h(seed, 'list', i);
    const closeTime =
      p.kind === 'THRESHOLD'
        ? (p.terms as ThresholdTerms).observeAt
        : (p.terms as BinaryEventTerms).resolveAt;
    const status =
      p.lifecycle === 'RESOLVED' ? 'RESOLVED' : p.lifecycle === 'DISPUTED' ? 'HALTED' : 'OPEN';
    const resolvedOutcome =
      p.lifecycle === 'RESOLVED' && p.recordedOutcome
        ? p.recordedOutcome === 'YES'
          ? 'yes'
          : 'no'
        : undefined;
    const base = 8 + (r % 84);
    const half = 1 + ((r >>> 5) % 3);
    const seedOf = (venue: 'mock' | 'mock_alt', id: string, baseTicks: number): MockMarketSeed => ({
      id,
      question: p.title,
      category: p.category,
      family: 'BINARY_OUTCOME',
      status,
      baseYesTicks: Math.min(95, Math.max(5, baseTicks)),
      halfSpreadTicks: venue === 'mock' ? half : half + 1,
      closeTime,
      rules: `SYNTHETIC fixture. Resolves per the canonical proposition ${p.propositionId}.`,
      ...(resolvedOutcome ? { resolvedOutcome } : {}),
      pattern: i % 6 === 0 ? 'SAWTOOTH' : 'NOISE',
      depthScale: i % 10 === 9 ? 0.02 : 1, // low-liquidity fixture
      quoteLagMs: i % 29 === 14 ? 10 * 60_000 : 0, // stale venue quote fixture
    });
    const revisionDelist = revision >= 2 && i % 23 === 22;
    const revisionWording = revision >= 2 && i % 19 === 18;
    if (i % 17 !== 16) {
      const marketId = `u-mock-${p.propositionId}`;
      seeds.mock.push(seedOf('mock', marketId, base));
      listings.push({
        listingId: `ul-mock-${p.propositionId}`,
        venueId: 'mock',
        marketId,
        propositionId: p.propositionId,
        yesOutcomeId: 'yes',
        wording: revisionWording ? `${p.title} — rules clarified (revision 2)` : p.title,
        terms: p.terms,
        review: null,
        status: revisionDelist ? 'DELISTED' : 'ACTIVE',
      });
    }
    const altKind = i % 5; // 0 EXACT, 1 EQUIVALENT (reviewed), 2 RELATED, 3 UNVERIFIED, 4 not listed
    if (altKind !== 4) {
      const marketId = `u-alt-${p.propositionId}`;
      // Conflicting price paths: some alt books sit far from the primary venue.
      const altBase = i % 7 === 3 ? base + (base > 50 ? -30 : 30) : base + ((r >>> 11) % 5) - 2;
      seeds.mock_alt.push(seedOf('mock_alt', marketId, altBase));
      let terms = p.terms;
      let review: EquivalenceReview | null = null;
      let wording = `${p.title} [alt venue wording]`;
      if (p.kind === 'THRESHOLD') {
        const t = p.terms as ThresholdTerms;
        if (altKind === 1) {
          // New York wording of the same instant: UTC−04:00 (EDT) from April to October, else UTC−05:00.
          const month = Number(t.observeAt.slice(5, 7));
          const edt = month >= 4 && month <= 10;
          terms = {
            ...t,
            observeAt: t.observeAt.replace('16:00:00Z', edt ? '12:00:00-04:00' : '11:00:00-05:00'),
            timezone: 'America/New_York',
          };
          review = {
            reviewedBy: 'synthetic-fixture-review',
            reviewedAt: '2026-11-25T00:00:00Z',
            normalization: `${edt ? '12:00' : '11:00'} America/New_York (UTC${edt ? '−04:00' : '−05:00'}) on the stated date is 16:00 UTC`,
          };
          wording = `${p.title} [New York time]`;
        } else if (altKind === 2)
          terms = {
            ...t,
            oracle: 'Fictional Exchange V',
            referenceId: `${t.assetId}-spot`,
            priceDefinition: 'LAST_TRADE',
          };
        else if (altKind === 3)
          terms = { ...t, oracle: null, missingData: 'UNSPECIFIED', fallbackOracle: null };
      } else {
        const t = p.terms as BinaryEventTerms;
        if (altKind === 1) {
          terms = { ...t, event: t.event.replace(' by ', ', by ') };
          review = {
            reviewedBy: 'synthetic-fixture-review',
            reviewedAt: '2026-11-25T00:00:00Z',
            normalization: 'punctuation-only rewording of the same event, source and instant',
          };
        } else if (altKind === 2) terms = { ...t, resolutionSource: 'Fictional Fan Poll' };
        else if (altKind === 3)
          terms = { ...t, resolutionSource: null, cancellationRule: 'UNSPECIFIED' };
      }
      listings.push({
        listingId: `ul-alt-${p.propositionId}`,
        venueId: 'mock_alt',
        marketId,
        propositionId: p.propositionId,
        yesOutcomeId: 'yes',
        wording,
        terms,
        review,
        status: 'ACTIVE',
      });
    }
  });

  return {
    seed,
    size,
    revision,
    assets,
    instruments,
    specs,
    policies: [...UNIVERSE_SOURCE_POLICIES],
    propositions,
    listings,
    seeds,
  };
}

/** Bars/oracle for curated + universe instruments (one lookup table; no look-ahead, see barsForSpec). */
export function universeObservations(u: SyntheticUniverse) {
  const all = new Map<string, GeneratorSpec>();
  for (const s of CURATED_GENERATOR_SPECS) all.set(s.instrument.instrumentId, s);
  for (const s of u.specs) all.set(s.instrument.instrumentId, s);
  return {
    assets: [...SYNTHETIC_ASSETS, ...u.assets],
    instruments: [...all.values()].map((s) => s.instrument),
    policies: [...SYNTHETIC_SOURCE_POLICIES, ...u.policies],
    bars(instrumentId: string, asOf: Date, count: number): MarketObservation[] {
      const s = all.get(instrumentId);
      if (!s) throw new RangeError(`unknown synthetic instrument ${instrumentId}`);
      return barsForSpec(s, asOf, count);
    },
    observedValue(instrumentId: string, at: Date, asOf: Date): Decimal | null {
      const s = all.get(instrumentId);
      return s ? observedValueForSpec(s, at, asOf) : null;
    },
  };
}
