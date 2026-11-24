import {
  evaluateSourceRights,
  matchThresholdContract,
  SourceRightsPolicy,
  termsHash,
  ThresholdTerms,
  type Instrument,
  type MarketObservation,
  type UnderlyingAsset,
} from '@synodos/domain';
import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_INSTRUMENTS,
  SYNTHETIC_LISTINGS,
  SYNTHETIC_PROPOSITIONS,
  SYNTHETIC_SOURCE_POLICIES,
  syntheticBars,
  type MarketDataProvider,
  type SyntheticListing,
  type SyntheticProposition,
} from '@synodos/venues';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';
import { upsertMarket } from '../trading/repository';

/**
 * Provider-independent source of underlying observations. The synthetic adapter is the only one in the
 * MVP; a licensed provider would implement the same interface without changing the domain layer.
 */
export interface ObservationSource {
  readonly assets: readonly UnderlyingAsset[];
  readonly instruments: readonly Instrument[];
  readonly policies: readonly SourceRightsPolicy[];
  /** Completed bars as of `asOf` (never bars that end after it). */
  fetchBars(instrumentId: string, asOf: Date, count: number): Promise<MarketObservation[]>;
}

export const syntheticObservationSource: ObservationSource = {
  assets: SYNTHETIC_ASSETS,
  instruments: SYNTHETIC_INSTRUMENTS,
  policies: SYNTHETIC_SOURCE_POLICIES,
  fetchBars: async (id, asOf, count) => syntheticBars(id, asOf, count),
};

export interface Catalog {
  propositions: readonly SyntheticProposition[];
  listings: readonly SyntheticListing[];
}
export const SYNTHETIC_CATALOG: Catalog = {
  propositions: SYNTHETIC_PROPOSITIONS,
  listings: SYNTHETIC_LISTINGS,
};

/** Latest recorded rights policy for an underlying source, or null (fail closed). */
export async function loadSourcePolicy(
  q: Queryable,
  sourceId: string,
): Promise<SourceRightsPolicy | null> {
  const { rows } = await q.query<{ policy: unknown }>(
    `SELECT policy FROM data_source_policies WHERE source_id = $1 ORDER BY recorded_at DESC, version DESC LIMIT 1`,
    [sourceId],
  );
  const parsed = rows[0] ? SourceRightsPolicy.safeParse(rows[0].policy) : null;
  return parsed?.success ? parsed.data : null;
}

export async function insertProposition(
  q: Queryable,
  p: SyntheticProposition,
  mode: 'LIVE_SYNTHETIC' | 'REPLAY',
): Promise<void> {
  const terms = ThresholdTerms.parse(p.terms);
  await q.query(
    `INSERT INTO propositions (proposition_id, kind, title, category, terms, terms_hash, feature_instruments, observe_at, mode)
     VALUES ($1, 'THRESHOLD', $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (proposition_id) DO NOTHING`,
    [
      p.propositionId,
      p.title,
      p.category,
      JSON.stringify(terms),
      termsHash(terms),
      p.featureInstruments,
      terms.observeAt,
      mode,
    ],
  );
}

/**
 * Idempotent sync of the intelligence catalogue: assets, instruments, source policies, propositions,
 * venue listings (markets fetched from the read-only provider) and contract matches. Insert-only for
 * history tables; a changed definition must carry a new id/version.
 */
export async function syncIntelCatalog(
  db: Db,
  provider: MarketDataProvider,
  source: ObservationSource = syntheticObservationSource,
  catalog: Catalog = SYNTHETIC_CATALOG,
): Promise<void> {
  const markets = await Promise.all(catalog.listings.map((l) => provider.getMarket(l.marketId)));
  await withTransaction(db, async (tx) => {
    for (const a of source.assets)
      await tx.query(
        `INSERT INTO underlying_assets (asset_id, symbol, name, data_class) VALUES ($1, $2, $3, $4)
         ON CONFLICT (asset_id) DO UPDATE SET symbol = EXCLUDED.symbol, name = EXCLUDED.name`,
        [a.assetId, a.symbol, a.name, a.dataClass],
      );
    for (const i of source.instruments)
      await tx.query(
        `INSERT INTO instruments (instrument_id, asset_id, kind, exchange, price_unit, base_unit, quote_unit, source_id, data_class)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (instrument_id) DO NOTHING`,
        [
          i.instrumentId,
          i.assetId,
          i.kind,
          i.exchange,
          i.priceUnit,
          i.baseUnit,
          i.quoteUnit,
          i.sourceId,
          i.dataClass,
        ],
      );
    for (const p of source.policies)
      await tx.query(
        `INSERT INTO data_source_policies (source_id, version, status, policy) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [p.sourceId, p.version, p.status, JSON.stringify(p)],
      );
    for (const p of catalog.propositions) await insertProposition(tx, p, 'LIVE_SYNTHETIC');
    for (const [i, l] of catalog.listings.entries()) {
      const market = markets[i];
      if (!market) continue; // listing whose market is not served: not catalogued (never invented)
      await upsertMarket(tx, market);
      const terms = ThresholdTerms.parse(l.terms);
      await tx.query(
        `INSERT INTO venue_listings (listing_id, venue_id, market_id, proposition_id, yes_outcome_id, wording, terms, terms_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (listing_id) DO NOTHING`,
        [
          l.listingId,
          l.venueId,
          l.marketId,
          l.propositionId,
          l.yesOutcomeId,
          l.wording,
          JSON.stringify(terms),
          termsHash(terms),
        ],
      );
      const prop = catalog.propositions.find((p) => p.propositionId === l.propositionId)!;
      const m = matchThresholdContract(prop.terms, terms, l.review);
      await tx.query(
        `INSERT INTO contract_matches (listing_id, proposition_id, grade, actionable, result, matcher_version, listing_terms_hash, proposition_terms_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [
          l.listingId,
          l.propositionId,
          m.grade,
          m.actionable,
          JSON.stringify(m),
          m.matcherVersion,
          termsHash(terms),
          termsHash(prop.terms),
        ],
      );
    }
  });
}

export interface IngestionResult {
  inserted: number;
  skippedByRights: string[];
}

/**
 * Rights-aware ingestion: a source without INGESTION + STORAGE rights is not fetched or stored.
 * Inserts are idempotent (UNIQUE instrument/timeframe/observed_at), so retries never duplicate bars.
 */
export async function ingestObservations(
  db: Db,
  now: Date,
  source: ObservationSource = syntheticObservationSource,
  count = 288,
): Promise<IngestionResult> {
  let inserted = 0;
  const skippedByRights: string[] = [];
  for (const inst of source.instruments) {
    const policy = await loadSourcePolicy(db, inst.sourceId);
    const ok = (['INGESTION', 'STORAGE'] as const).every(
      (p) => evaluateSourceRights(policy, p, now).outcome === 'ALLOW',
    );
    if (!ok) {
      skippedByRights.push(inst.instrumentId);
      continue;
    }
    const bars = await source.fetchBars(inst.instrumentId, now, count);
    for (const b of bars) {
      const { rowCount } = await db.query(
        `INSERT INTO market_observations (instrument_id, timeframe_sec, observed_at, received_at, open, high, low, close,
           base_volume, quote_turnover, trade_count, taker_buy_base, taker_sell_base, open_interest_base, funding_rate,
           units, source_id, data_class, transform_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT (instrument_id, timeframe_sec, observed_at) DO NOTHING`,
        [
          b.instrumentId,
          b.timeframeSec,
          b.observedAt,
          b.receivedAt,
          b.open,
          b.high,
          b.low,
          b.close,
          b.baseVolume,
          b.quoteTurnover,
          b.tradeCount,
          b.takerBuyBase,
          b.takerSellBase,
          b.openInterestBase,
          b.fundingRate,
          JSON.stringify(b.units),
          b.sourceId,
          b.dataClass,
          b.transformVersion,
        ],
      );
      inserted += rowCount ?? 0;
    }
  }
  return { inserted, skippedByRights };
}

const ts = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

/** The latest `count` stored bars of an instrument up to `asOf`, oldest first, as domain observations. */
export async function loadBars(
  q: Queryable,
  instrumentId: string,
  asOf: Date,
  count = 288,
): Promise<MarketObservation[]> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT * FROM (SELECT * FROM market_observations WHERE instrument_id = $1 AND observed_at <= $2
       ORDER BY observed_at DESC LIMIT $3) s ORDER BY observed_at`,
    [instrumentId, asOf.toISOString(), count],
  );
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return rows.map((r) => ({
    instrumentId: String(r.instrument_id),
    timeframeSec: Number(r.timeframe_sec),
    observedAt: ts(r.observed_at),
    receivedAt: ts(r.received_at),
    open: String(r.open),
    high: String(r.high),
    low: String(r.low),
    close: String(r.close),
    baseVolume: String(r.base_volume),
    quoteTurnover: String(r.quote_turnover),
    tradeCount: Number(r.trade_count),
    takerBuyBase: str(r.taker_buy_base),
    takerSellBase: str(r.taker_sell_base),
    openInterestBase: str(r.open_interest_base),
    fundingRate: str(r.funding_rate),
    units: r.units as MarketObservation['units'],
    sourceId: String(r.source_id),
    dataClass: r.data_class as MarketObservation['dataClass'],
    transformVersion: String(r.transform_version),
  }));
}
