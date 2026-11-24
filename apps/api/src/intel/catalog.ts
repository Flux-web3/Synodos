import { createHash } from 'node:crypto';
import {
  assessObservationQuality,
  BinaryEventTerms,
  binaryTermsHash,
  deriveUnderlyingFeatures,
  evaluateSourceRights,
  FEATURE_SET_VERSION,
  matchBinaryEvent,
  matchThresholdContract,
  termsHash,
  ThresholdTerms,
  type EquivalenceReview,
  type Instrument,
  type MarketObservation,
  type SourceRightsPolicy,
} from '@synodos/domain';
import type { CanonicalMarket } from '@synodos/domain';
import type { MarketDataProvider } from '@synodos/venues';
import type { Db, Queryable, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { upsertMarket } from '../trading/repository';
import { lockSources, loadCurrentSourcePolicy, recordSourcePolicy } from './currentRights';
import { errorCategory } from './jobs';
import { KeyedLimiter, settleBounded } from './limit';
import {
  createIntelUniverse,
  type CatalogItem,
  type CatalogListingItem,
  type CatalogPropositionItem,
  type IntelUniverse,
  type ObservationSource,
} from './universe';

export type { ObservationSource } from './universe';

/** Curated demonstration catalogue only (PR #5 behaviour); the pipeline passes the configured universe. */
export const syntheticObservationSource: ObservationSource =
  createIntelUniverse('demo').observation;

/** Latest recorded rights policy for an underlying source, or null (fail closed: missing/malformed/ambiguous). */
export async function loadSourcePolicy(
  q: Queryable,
  sourceId: string,
): Promise<SourceRightsPolicy | null> {
  return (await loadCurrentSourcePolicy(q, sourceId)).policy;
}

const iso = (d: Date) => d.toISOString();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Insert a proposition (identity + immutable research terms). Idempotent. */
export async function insertProposition(
  q: Queryable,
  p: {
    propositionId: string;
    title: string;
    category: string;
    featureInstruments: string[];
    terms: unknown;
    kind?: 'THRESHOLD' | 'BINARY_EVENT';
  },
  mode: 'LIVE_SYNTHETIC' | 'REPLAY',
): Promise<void> {
  const kind = p.kind ?? 'THRESHOLD';
  const parsed =
    kind === 'THRESHOLD' ? ThresholdTerms.parse(p.terms) : BinaryEventTerms.parse(p.terms);
  const hash =
    kind === 'THRESHOLD'
      ? termsHash(parsed as ThresholdTerms)
      : binaryTermsHash(parsed as BinaryEventTerms);
  const at =
    kind === 'THRESHOLD'
      ? (parsed as ThresholdTerms).observeAt
      : (parsed as BinaryEventTerms).resolveAt;
  await q.query(
    `INSERT INTO propositions (proposition_id, kind, title, category, terms, terms_hash, feature_instruments, observe_at, mode)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (proposition_id) DO NOTHING`,
    [
      p.propositionId,
      kind,
      p.title,
      p.category,
      JSON.stringify(parsed),
      hash,
      p.featureInstruments,
      at,
      mode,
    ],
  );
}

async function upsertState(
  tx: Queryable,
  kind: 'PROPOSITION' | 'LISTING',
  id: string,
  status: string,
  runId: string,
  now: Date,
  version = 1,
  error: { category: string; message: string } | null = null,
): Promise<void> {
  await tx.query(
    `INSERT INTO catalog_entity_state (entity_kind, entity_id, current_version, status, last_seen_at, seen_in_run, last_error_category, last_error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (entity_kind, entity_id) DO UPDATE SET current_version = GREATEST(catalog_entity_state.current_version, EXCLUDED.current_version),
       status = EXCLUDED.status, last_seen_at = EXCLUDED.last_seen_at, seen_in_run = EXCLUDED.seen_in_run,
       last_error_category = EXCLUDED.last_error_category, last_error = EXCLUDED.last_error, updated_at = now()`,
    [
      kind,
      id,
      version,
      status,
      iso(now),
      runId,
      error?.category ?? null,
      error?.message.slice(0, 300) ?? null,
    ],
  );
}

/** Reference data (assets, instruments, source policies) for the universe. Idempotent. */
export async function syncReference(tx: Queryable, source: ObservationSource): Promise<void> {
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
  for (const p of source.policies) await recordSourcePolicy(tx, p);
}

async function syncProposition(
  tx: Tx,
  it: CatalogPropositionItem,
  runId: string,
  now: Date,
): Promise<void> {
  await insertProposition(tx, { ...it, kind: it.propKind }, 'LIVE_SYNTHETIC');
  const { rows } = await tx.query<{ observe_at: Date; resolved: boolean }>(
    `SELECT p.observe_at, EXISTS (SELECT 1 FROM proposition_resolutions r WHERE r.proposition_id = p.proposition_id) AS resolved
       FROM propositions p WHERE p.proposition_id = $1`,
    [it.propositionId],
  );
  const r = rows[0]!;
  const status = r.resolved
    ? 'RESOLVED'
    : it.lifecycle === 'DISPUTED'
      ? 'DISPUTED'
      : r.observe_at.getTime() <= now.getTime()
        ? 'EXPIRED'
        : 'ACTIVE';
  await upsertState(tx, 'PROPOSITION', it.propositionId, status, runId, now);
}

/**
 * A listing is versioned: a change of wording, terms or status creates a NEW listing version and a new
 * contract match for its terms hash. Signal actions and paper reports keep the version they referenced.
 */
async function syncListing(
  tx: Tx,
  it: CatalogListingItem,
  market: CanonicalMarket | null,
  runId: string,
  now: Date,
): Promise<void> {
  if (!market)
    throw Object.assign(new Error(`market ${it.marketId} not served by the provider`), {
      name: 'MarketNotServed',
    });
  if (market.venue !== it.venueId)
    throw Object.assign(new Error('market venue mismatch'), { name: 'VenueMismatch' });
  const { rows: pr } = await tx.query<{ kind: 'THRESHOLD' | 'BINARY_EVENT'; terms: unknown }>(
    `SELECT kind, terms FROM propositions WHERE proposition_id = $1`,
    [it.propositionId],
  );
  const prop = pr[0];
  if (!prop)
    throw Object.assign(new Error(`unknown proposition ${it.propositionId}`), {
      name: 'UnknownProposition',
    });
  const review = (it.review ?? null) as EquivalenceReview | null;
  let listingTerms: ThresholdTerms | BinaryEventTerms;
  let hash: string;
  let propHash: string;
  let match;
  if (prop.kind === 'THRESHOLD') {
    const lt = ThresholdTerms.parse(it.terms);
    const pt = ThresholdTerms.parse(prop.terms);
    listingTerms = lt;
    hash = termsHash(lt);
    propHash = termsHash(pt);
    match = matchThresholdContract(pt, lt, review);
  } else {
    const lt = BinaryEventTerms.parse(it.terms);
    const pt = BinaryEventTerms.parse(prop.terms);
    listingTerms = lt;
    hash = binaryTermsHash(lt);
    propHash = binaryTermsHash(pt);
    match = matchBinaryEvent(pt, lt, review);
  }
  await upsertMarket(tx, market);
  await tx.query(
    `INSERT INTO venue_listings (listing_id, venue_id, market_id, proposition_id, yes_outcome_id, wording, terms, terms_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (listing_id) DO NOTHING`,
    [
      it.listingId,
      it.venueId,
      it.marketId,
      it.propositionId,
      it.yesOutcomeId,
      it.wording,
      JSON.stringify(listingTerms),
      hash,
    ],
  );
  // Serialise versioning of this listing (concurrent syncs cannot assign the same version twice).
  // (Advisory lock, not FOR UPDATE: venue_listings is append-only and the runtime role has no UPDATE.)
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `listing-version:${it.listingId}`,
  ]);
  const contentHash = sha(`${it.wording}|${hash}|${it.status}`);
  const { rows: vr } = await tx.query<{ version: number; content_hash: string }>(
    `SELECT version, content_hash FROM venue_listing_versions WHERE listing_id = $1 ORDER BY version DESC LIMIT 1`,
    [it.listingId],
  );
  let version = vr[0]?.version ?? 0;
  if (vr[0]?.content_hash !== contentHash) {
    // Duplicate detection: an exact earlier content (e.g. a flip back) is recorded as a new version too,
    // because history must show the change sequence; identical-to-latest content is a no-op.
    const ins = await tx.query(
      `INSERT INTO venue_listing_versions (listing_id, version, wording, terms, terms_hash, status, content_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (listing_id, content_hash) DO NOTHING`,
      [
        it.listingId,
        version + 1,
        it.wording,
        JSON.stringify(listingTerms),
        hash,
        it.status,
        contentHash,
      ],
    );
    if (ins.rowCount) version += 1;
  }
  await tx.query(
    `INSERT INTO contract_matches (listing_id, proposition_id, grade, actionable, result, matcher_version, listing_terms_hash, proposition_terms_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
    [
      it.listingId,
      it.propositionId,
      match.grade,
      match.actionable,
      JSON.stringify(match),
      match.matcherVersion,
      hash,
      propHash,
    ],
  );
  await upsertState(
    tx,
    'LISTING',
    it.listingId,
    it.status === 'DELISTED' ? 'DELISTED' : 'ACTIVE',
    runId,
    now,
    Math.max(1, version),
  );
}

export interface CatalogPageResult {
  processed: number;
  failed: number;
  next: string | null;
  errors: { id: string; category: string }[];
}

/**
 * One page of incremental, idempotent catalogue sync. Each item runs in its own SAVEPOINT: a malformed or
 * unavailable item is recorded as ERROR and never blocks the rest of the page. Market metadata is
 * prefetched with bounded per-venue concurrency.
 */
export async function syncCatalogPage(
  db: Db,
  provider: MarketDataProvider,
  universe: IntelUniverse,
  o: {
    runId: string;
    cursor: string | null;
    limit: number;
    now: Date;
    fence?: (tx: Queryable) => Promise<void>;
    limiter?: KeyedLimiter;
  },
): Promise<CatalogPageResult> {
  const { items, next } = universe.catalog.page(o.cursor, o.limit);
  const limiter = o.limiter ?? new KeyedLimiter(4, 16);
  const listingItems = items.filter((i): i is CatalogListingItem => i.kind === 'LISTING');
  const markets = await settleBounded(listingItems, 32, (l) =>
    limiter.run(`venue:${l.venueId}`, () => provider.getMarket(l.marketId)),
  );
  const marketOf = new Map(
    listingItems.map((l, i) => [
      l.listingId,
      markets[i]!.ok ? (markets[i] as { value: CanonicalMarket | null }).value : null,
    ]),
  );
  const res: CatalogPageResult = { processed: 0, failed: 0, next, errors: [] };
  await withTransaction(db, async (tx) => {
    if (o.fence) await o.fence(tx);
    if (o.cursor === null) await syncReference(tx, universe.observation);
    for (const it of items as CatalogItem[]) {
      const id = it.kind === 'PROPOSITION' ? it.propositionId : it.listingId;
      await tx.query('SAVEPOINT item');
      try {
        if (it.kind === 'PROPOSITION') await syncProposition(tx, it, o.runId, o.now);
        else await syncListing(tx, it, marketOf.get(it.listingId) ?? null, o.runId, o.now);
        await tx.query('RELEASE SAVEPOINT item');
        res.processed += 1;
      } catch (err) {
        await tx.query('ROLLBACK TO SAVEPOINT item');
        const category = errorCategory(err);
        // Only record state for entities whose identity is known to the database (FK-free state table).
        await upsertState(tx, it.kind, id, 'ERROR', o.runId, o.now, 1, {
          category,
          message: String((err as Error).message),
        });
        res.failed += 1;
        res.errors.push({ id, category });
      }
    }
    await tx.query(
      `INSERT INTO pipeline_checkpoints (name, run_id, cursor, batch, completed, failed, state, details)
       VALUES ('catalog-sync', $1, $2, 1, $3, $4, $5, $6)
       ON CONFLICT (name) DO UPDATE SET
         batch = CASE WHEN pipeline_checkpoints.run_id = EXCLUDED.run_id THEN pipeline_checkpoints.batch + 1 ELSE 1 END,
         completed = CASE WHEN pipeline_checkpoints.run_id = EXCLUDED.run_id THEN pipeline_checkpoints.completed ELSE 0 END + EXCLUDED.completed,
         failed = CASE WHEN pipeline_checkpoints.run_id = EXCLUDED.run_id THEN pipeline_checkpoints.failed ELSE 0 END + EXCLUDED.failed,
         run_id = EXCLUDED.run_id, cursor = EXCLUDED.cursor, state = EXCLUDED.state, details = EXCLUDED.details,
         last_success_at = CASE WHEN EXCLUDED.state = 'COMPLETED' THEN now() ELSE pipeline_checkpoints.last_success_at END,
         updated_at = now()`,
      [
        o.runId,
        next,
        res.processed,
        res.failed,
        next ? 'RUNNING' : 'COMPLETED',
        JSON.stringify({
          revision: universe.catalog.revision,
          lastErrors: res.errors.slice(0, 20),
        }),
      ],
    );
    if (!next) await finalizeCatalogRun(tx, o.runId, o.now);
  });
  return res;
}

/** After a full pass: unseen ACTIVE entities → STALE; propositions past their instant → EXPIRED. */
export async function finalizeCatalogRun(tx: Queryable, runId: string, now: Date): Promise<void> {
  await tx.query(
    `UPDATE catalog_entity_state SET status = 'STALE', updated_at = now()
      WHERE status = 'ACTIVE' AND seen_in_run IS DISTINCT FROM $1`,
    [runId],
  );
  await tx.query(
    `UPDATE catalog_entity_state c SET status = 'EXPIRED', updated_at = now() FROM propositions p
      WHERE c.entity_kind = 'PROPOSITION' AND c.entity_id = p.proposition_id AND c.status = 'ACTIVE' AND p.observe_at <= $1`,
    [iso(now)],
  );
}

/** Full sync in one call (tests, first pipeline tick). The pipeline normally runs SYNC_CATALOG page jobs. */
export async function syncIntelCatalog(
  db: Db,
  provider: MarketDataProvider,
  universe: IntelUniverse = createIntelUniverse('demo'),
  now: Date = new Date(),
  pageSize = 200,
): Promise<{ processed: number; failed: number; pages: number }> {
  const runId = `catalog-full-${now.getTime()}`;
  let cursor: string | null = null;
  const total = { processed: 0, failed: 0, pages: 0 };
  do {
    const r = await syncCatalogPage(db, provider, universe, {
      runId,
      cursor,
      limit: pageSize,
      now,
    });
    total.processed += r.processed;
    total.failed += r.failed;
    total.pages += 1;
    cursor = r.next;
  } while (cursor);
  return total;
}

// ---------------------------------------------------------------------------------------------------
// Ingestion (batched, incremental, rights-aware) and feature snapshots
// ---------------------------------------------------------------------------------------------------

export interface IngestionResult {
  inserted: number;
  skippedByRights: string[];
}

export const INGEST_BATCH_ROWS = 500;

/** Multi-row idempotent insert of bars (one statement per chunk; provenance preserved per row). */
export async function insertBarsBatch(q: Queryable, bars: MarketObservation[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < bars.length; i += INGEST_BATCH_ROWS) {
    const c = bars.slice(i, i + INGEST_BATCH_ROWS);
    const col = <K extends keyof MarketObservation>(k: K) => c.map((b) => b[k]);
    const { rowCount } = await q.query(
      `INSERT INTO market_observations (instrument_id, timeframe_sec, observed_at, received_at, open, high, low, close,
         base_volume, quote_turnover, trade_count, taker_buy_base, taker_sell_base, open_interest_base, funding_rate,
         units, source_id, data_class, transform_version)
       SELECT * FROM unnest($1::text[], $2::int[], $3::timestamptz[], $4::timestamptz[], $5::numeric[], $6::numeric[], $7::numeric[],
         $8::numeric[], $9::numeric[], $10::numeric[], $11::int[], $12::numeric[], $13::numeric[], $14::numeric[], $15::numeric[],
         $16::jsonb[], $17::text[], $18::text[], $19::text[])
       ON CONFLICT (instrument_id, timeframe_sec, observed_at) DO NOTHING`,
      [
        col('instrumentId'),
        col('timeframeSec'),
        col('observedAt'),
        col('receivedAt'),
        col('open'),
        col('high'),
        col('low'),
        col('close'),
        col('baseVolume'),
        col('quoteTurnover'),
        col('tradeCount'),
        col('takerBuyBase'),
        col('takerSellBase'),
        col('openInterestBase'),
        col('fundingRate'),
        c.map((b) => JSON.stringify(b.units)),
        col('sourceId'),
        col('dataClass'),
        col('transformVersion'),
      ],
    );
    inserted += rowCount ?? 0;
  }
  return inserted;
}

/** Row-by-row insert (PR #5 behaviour) kept ONLY as the load-test baseline. */
export async function insertBarsRowByRow(q: Queryable, bars: MarketObservation[]): Promise<number> {
  let inserted = 0;
  for (const b of bars) inserted += await insertBarsBatch(q, [b]);
  return inserted;
}

/**
 * Ingest ONE instrument incrementally. Rights are checked BEFORE the fetch and again, under a shared
 * rights lock, in the transaction that persists the bars (a revocation in between wins).
 */
export async function ingestInstrument(
  db: Db,
  source: ObservationSource,
  inst: Instrument,
  now: Date,
  o: { fence?: (tx: Queryable) => Promise<void>; maxBars?: number; rowByRow?: boolean } = {},
): Promise<{ inserted: number; skipped: boolean; reasons: string[] }> {
  const ref = [{ kind: 'UNDERLYING' as const, id: inst.sourceId }];
  const ingestOk = async (q: Queryable) => {
    const l = await loadCurrentSourcePolicy(q, inst.sourceId);
    return (['INGESTION', 'STORAGE'] as const).every(
      (p) => evaluateSourceRights(l.policy, p, now).outcome === 'ALLOW',
    );
  };
  if (!(await ingestOk(db))) return { inserted: 0, skipped: true, reasons: ['SOURCE_RIGHTS'] };
  const { rows } = await db.query<{ last: Date | null }>(
    `SELECT max(observed_at) AS last FROM market_observations WHERE instrument_id = $1 AND timeframe_sec = 300`,
    [inst.instrumentId],
  );
  const max = o.maxBars ?? 288;
  const last = rows[0]?.last ?? null;
  const count = last
    ? Math.min(max, Math.max(1, Math.ceil((now.getTime() - last.getTime()) / 300_000) + 1))
    : max;
  const bars = await source.fetchBars(inst.instrumentId, now, count);
  const inserted = await withTransaction(db, async (tx) => {
    if (o.fence) await o.fence(tx);
    await lockSources(tx, ref, 'shared');
    if (!(await ingestOk(tx))) return -1;
    return o.rowByRow ? insertBarsRowByRow(tx, bars) : insertBarsBatch(tx, bars);
  });
  if (inserted < 0)
    return { inserted: 0, skipped: true, reasons: ['SOURCE_RIGHTS_REVOKED_DURING_FETCH'] };
  return { inserted, skipped: false, reasons: [] };
}

/** Sequential ingestion of every instrument (compat for tests; the pipeline fans out per instrument). */
export async function ingestObservations(
  db: Db,
  now: Date,
  source: ObservationSource = syntheticObservationSource,
): Promise<IngestionResult> {
  let inserted = 0;
  const skippedByRights: string[] = [];
  for (const inst of source.instruments) {
    const r = await ingestInstrument(db, source, inst, now);
    inserted += r.inserted;
    if (r.skipped) skippedByRights.push(inst.instrumentId);
  }
  return { inserted, skippedByRights };
}

export const FEATURE_BUCKET_MS = 300_000;

/**
 * Feature snapshot for ONE instrument at the 5-minute bucket containing `now` (computed once, reused by
 * every proposition on that instrument). A source without FEATURE_CALCULATION rights gets an UNUSABLE
 * snapshot with no derived values.
 */
export async function computeFeatureSnapshot(
  db: Db,
  inst: Instrument,
  now: Date,
  o: { fence?: (tx: Queryable) => Promise<void> } = {},
): Promise<{ state: string; inserted: boolean }> {
  const asOf = new Date(Math.floor(now.getTime() / FEATURE_BUCKET_MS) * FEATURE_BUCKET_MS);
  const policy = await loadCurrentSourcePolicy(db, inst.sourceId);
  const allowed =
    evaluateSourceRights(policy.policy, 'FEATURE_CALCULATION', now).outcome === 'ALLOW';
  let quality;
  let features = null;
  let barCount = 0;
  if (!allowed) {
    quality = {
      state: 'UNUSABLE',
      issues: [
        {
          code: 'EMPTY_SERIES',
          detail: 'feature calculation not permitted by current source rights',
        },
      ],
      latestAgeMs: null,
      barCount: 0,
      checkedAt: iso(now),
    };
  } else {
    const bars = await loadBars(db, inst.instrumentId, now, 288);
    barCount = bars.length;
    quality = assessObservationQuality(bars, { now, maxAgeMs: 15 * 60_000 });
    if (quality.state !== 'UNUSABLE') features = deriveUnderlyingFeatures(inst, bars);
  }
  const inserted = await withTransaction(db, async (tx) => {
    if (o.fence) await o.fence(tx);
    const r = await tx.query(
      `INSERT INTO feature_snapshots (instrument_id, feature_set_version, as_of, bar_count, quality, features, source_id, policy_version, data_class)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
      [
        inst.instrumentId,
        FEATURE_SET_VERSION,
        iso(asOf),
        barCount,
        JSON.stringify(quality),
        features ? JSON.stringify(features) : null,
        inst.sourceId,
        policy.policy?.version ?? null,
        inst.dataClass,
      ],
    );
    return (r.rowCount ?? 0) > 0;
  });
  return { state: quality.state, inserted };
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
    `SELECT * FROM (SELECT * FROM market_observations WHERE instrument_id = $1 AND timeframe_sec = 300 AND observed_at <= $2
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
