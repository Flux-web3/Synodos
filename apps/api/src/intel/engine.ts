import { randomUUID } from 'node:crypto';
import {
  assessObservationQuality,
  assertSignalTransition,
  buildSignalVenueAction,
  combineRightsDecisions,
  dec,
  decidePublication,
  DEFAULT_SCALP_PARAMS,
  deriveUnderlyingFeatures,
  evaluateScalpOnBook,
  evaluateSourceRights,
  evaluateValueOnBook,
  FEATURE_SET_VERSION,
  isMaterialChange,
  observationInstant,
  PROBABILITY_MODEL_VERSION,
  SCALP_STRATEGY_VERSION,
  signalActionability,
  signalDedupeKey,
  signalVersionHash,
  thresholdProbability,
  ThresholdTerms,
  BinaryEventTerms,
  type UnderlyingFeatures,
  VALUE_STRATEGY_VERSION,
  venueActionHash,
  type CanonicalMarket,
  type Decimal,
  type FeeSchedule,
  type Instrument,
  type MatchResult,
  type OrderBookSnapshot,
  type OrderCapabilityProfile,
  type ProbabilityEstimate,
  type PublicationDecision,
  type QualityAssessment,
  type RightsDecision,
  type ScalpEvaluation,
  type SignalCondition,
  type SignalState,
  type SignalStrategy,
  type SignalVenueActionPlan,
  type SignalVersionContent,
  type ValueEvaluation,
} from '@synodos/domain';
import { withTimeout, type MarketDataProvider } from '@synodos/venues';
import type { Db, Queryable, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { tradeDataRights } from '../trading/evaluation';
import { insertSnapshot, upsertMarket } from '../trading/repository';
import {
  loadBars,
  loadSourcePolicy,
  syntheticObservationSource,
  type ObservationSource,
} from './catalog';
import { enqueueJob } from './jobs';
import type { KeyedLimiter } from './limit';
import { contentSources, RightsEvaluator } from './currentRights';

/**
 * Signal generation and the Signal Registry (SYN-78). Deterministic: the same stored observations, books
 * and clock produce the same content hashes. No LLM is involved in any number.
 *
 * State policy (Notion 17 §5):
 *  - hard failures (rights, data quality, kill switch, sample, time to resolution) → NO_TRADE for a new
 *    signal; INVALIDATED (or CANCELLED for the kill switch) for a live one;
 *  - at least one ACTIONABLE venue action → ENTRY_TRIGGERED;
 *  - otherwise WATCH; a live ENTRY_TRIGGERED signal whose edge/momentum is gone → EXIT_TRIGGERED;
 *  - past its expiry → EXPIRED.
 */

export const VALUE_WINDOW_MS = 6 * 3600_000;
export const SCALP_WINDOW_MS = 15 * 60_000;
export const OBSERVATION_MAX_AGE_MS = 15 * 60_000;
export const MAX_QUOTE_AGE_MS = 120_000;
export const VALUE_HOLD_BUFFER_SECONDS = 3600;

export const VALUE_CONFIG = {
  minEdgePerUnit: '0.02',
  maxSpread: '0.05',
  plannedQuantity: '10',
  minFillRatio: '0.5',
  minSecondsToResolution: 86_400,
  minSampleSize: 48,
  stopDistance: '0.10',
} as const;
export const SCALP_PLANNED_QUANTITY = '10';

export interface IntelDeps {
  db: Db;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
  source?: ObservationSource;
  /** Per-venue + global bound on provider calls (fan-out safety). */
  venueLimiter?: KeyedLimiter;
}

export interface PropositionRow {
  propositionId: string;
  kind: 'THRESHOLD' | 'BINARY_EVENT';
  title: string;
  category: string;
  terms: ThresholdTerms | BinaryEventTerms;
  termsHash: string;
  featureInstruments: string[];
}

/** The instant a proposition is decided (threshold observation or binary-event resolution). */
export const propositionInstant = (p: Pick<PropositionRow, 'kind' | 'terms'>) =>
  p.kind === 'THRESHOLD'
    ? observationInstant(p.terms as ThresholdTerms)
    : Date.parse((p.terms as BinaryEventTerms).resolveAt);
interface ListingRow {
  listingId: string;
  venueId: string;
  marketId: string;
  propositionId: string;
  termsHash: string;
  match: MatchResult;
}

interface VenueContext {
  listing: ListingRow;
  market: CanonicalMarket;
  books: { yes: OrderBookSnapshot; no: OrderBookSnapshot };
  feeSchedule: FeeSchedule;
  profile: OrderCapabilityProfile;
  rights: RightsDecision;
  /** Clock reading once this venue's data was fetched (quote freshness is measured at this instant). */
  fetchedAt: Date;
}

type Evaluation = ({ kind: 'VALUE' } & ValueEvaluation) | ({ kind: 'SCALP' } & ScalpEvaluation);

interface Candidate {
  strategy: SignalStrategy;
  proposition: PropositionRow;
  outcomeId: 'yes' | 'no';
  content: SignalVersionContent;
  publication: PublicationDecision;
  estimate: ProbabilityEstimate | null;
  horizonSeconds: number;
  venues: { ctx: VenueContext; evaluation: Evaluation; plannedQuantity: string }[];
}

const bucketEnd = (now: Date, ms: number) => new Date(Math.floor(now.getTime() / ms) * ms + ms);
const iso = (d: Date) => d.toISOString();
const floorTo = (x: Decimal, step: string) => x.dividedBy(step).floor().times(step);

export async function killSwitchEngaged(q: Queryable): Promise<boolean> {
  const { rows } = await q.query<{ engaged: boolean }>(
    `SELECT engaged FROM system_controls WHERE key = 'KILL_SWITCH'`,
  );
  // Fail closed: a missing control row is treated as engaged.
  return rows[0]?.engaged ?? true;
}

const PROP_COLS = `p.proposition_id, p.kind, p.title, p.category, p.terms, p.terms_hash, p.feature_instruments`;
type PropRow = {
  proposition_id: string;
  kind: 'THRESHOLD' | 'BINARY_EVENT';
  title: string;
  category: string;
  terms: unknown;
  terms_hash: string;
  feature_instruments: string[];
};
const toProp = (r: PropRow): PropositionRow => ({
  propositionId: r.proposition_id,
  kind: r.kind,
  title: r.title,
  category: r.category,
  terms: r.kind === 'THRESHOLD' ? ThresholdTerms.parse(r.terms) : BinaryEventTerms.parse(r.terms),
  termsHash: r.terms_hash,
  featureInstruments: r.feature_instruments,
});

/** ACTIVE live propositions (catalogue state ACTIVE, or legacy rows without a state row). */
export async function loadActivePropositions(
  q: Queryable,
  opts: { after?: string; limit?: number } = {},
): Promise<PropositionRow[]> {
  const { rows } = await q.query<PropRow>(
    `SELECT ${PROP_COLS} FROM propositions p
       LEFT JOIN catalog_entity_state c ON c.entity_kind = 'PROPOSITION' AND c.entity_id = p.proposition_id
      WHERE p.mode = 'LIVE_SYNTHETIC' AND (c.status IS NULL OR c.status = 'ACTIVE') AND ($1::text IS NULL OR p.proposition_id > $1)
      ORDER BY p.proposition_id LIMIT $2`,
    [opts.after ?? null, opts.limit ?? 1_000_000],
  );
  return rows.map(toProp);
}

export async function loadProposition(
  q: Queryable,
  propositionId: string,
): Promise<PropositionRow | null> {
  const { rows } = await q.query<PropRow>(
    `SELECT ${PROP_COLS} FROM propositions p WHERE p.proposition_id = $1`,
    [propositionId],
  );
  return rows[0] ? toProp(rows[0]) : null;
}

/** Current ACTIVE listing versions of one proposition with their latest contract match. */
export async function loadListingsFor(q: Queryable, propositionId: string): Promise<ListingRow[]> {
  const { rows } = await q.query<{
    listing_id: string;
    venue_id: string;
    market_id: string;
    proposition_id: string;
    terms_hash: string;
    result: MatchResult;
  }>(
    `SELECT l.listing_id, l.venue_id, l.market_id, l.proposition_id, v.terms_hash, m.result
       FROM venue_listings l
       JOIN LATERAL (SELECT terms_hash, status FROM venue_listing_versions lv WHERE lv.listing_id = l.listing_id ORDER BY version DESC LIMIT 1) v ON true
       JOIN LATERAL (SELECT result FROM contract_matches cm WHERE cm.listing_id = l.listing_id AND cm.listing_terms_hash = v.terms_hash ORDER BY id DESC LIMIT 1) m ON true
      WHERE l.proposition_id = $1 AND v.status = 'ACTIVE'
      ORDER BY l.listing_id`,
    [propositionId],
  );
  return rows.map((r) => ({
    listingId: r.listing_id,
    venueId: r.venue_id,
    marketId: r.market_id,
    propositionId: r.proposition_id,
    termsHash: r.terms_hash,
    match: r.result,
  }));
}

async function loadVenueContext(
  d: IntelDeps,
  listing: ListingRow,
  now: Date,
): Promise<VenueContext | null> {
  const p = d.provider;
  const t = d.providerTimeoutMs;
  const lim = <T>(fn: () => Promise<T>) =>
    d.venueLimiter ? d.venueLimiter.run(`venue:${listing.venueId}`, fn) : fn();
  try {
    const market = await lim(() => withTimeout(p.venue, t, () => p.getMarket(listing.marketId)));
    if (!market || market.venue !== listing.venueId) return null;
    const [yes, no, feeSchedule, profile] = await lim(() =>
      Promise.all([
        withTimeout(p.venue, t, () => p.getOrderBook(listing.marketId, 'yes')),
        withTimeout(p.venue, t, () => p.getOrderBook(listing.marketId, 'no')),
        withTimeout(p.venue, t, () => p.getFeeSchedule(listing.marketId)),
        withTimeout(p.venue, t, () => p.getCapabilityProfile(listing.marketId)),
      ]),
    );
    const rights = await tradeDataRights(d.db, market, now);
    return {
      listing,
      market,
      books: { yes, no },
      feeSchedule,
      profile,
      rights,
      fetchedAt: d.now(),
    };
  } catch {
    // A venue whose data cannot be read produces no action (never a copied level from another venue).
    return null;
  }
}

function sourceRights(
  policies: Map<string, Awaited<ReturnType<typeof loadSourcePolicy>>>,
  instruments: Instrument[],
  purposes: Parameters<typeof evaluateSourceRights>[1][],
  at: Date,
): RightsDecision {
  return combineRightsDecisions(
    instruments.flatMap((i) =>
      purposes.map((p) => evaluateSourceRights(policies.get(i.sourceId) ?? null, p, at)),
    ),
  );
}

const rightsRef = (r: RightsDecision) =>
  `${r.policyId ?? 'none'}@${r.policyVersion ?? 'none'}:${r.outcome}`;

/** Build probability/value candidates (one per outcome) for a proposition. */
async function valueCandidates(
  d: IntelDeps,
  prop: PropositionRow,
  venues: VenueContext[],
  now: Date,
  killSwitch: boolean,
): Promise<Candidate[]> {
  const terms = prop.terms as ThresholdTerms;
  const source = d.source ?? syntheticObservationSource;
  const instruments = prop.featureInstruments
    .map((id) => source.instruments.find((i) => i.instrumentId === id))
    .filter((i): i is Instrument => !!i);
  const reference = source.instruments.find((i) => i.instrumentId === terms.referenceId);
  const policies = new Map<string, Awaited<ReturnType<typeof loadSourcePolicy>>>();
  for (const i of [...instruments, ...(reference ? [reference] : [])])
    if (!policies.has(i.sourceId))
      policies.set(i.sourceId, await loadSourcePolicy(d.db, i.sourceId));
  const refList = reference ? [reference] : [];
  const generation = sourceRights(
    policies,
    refList,
    ['FEATURE_CALCULATION', 'SIGNAL_GENERATION'],
    now,
  );
  const display = sourceRights(policies, refList, ['CUSTOMER_DISPLAY'], now);

  const windowEnd = bucketEnd(now, VALUE_WINDOW_MS);
  const windowStart = new Date(windowEnd.getTime() - VALUE_WINDOW_MS);
  const observeAt = observationInstant(terms);
  const secondsToResolution = Math.floor((observeAt - now.getTime()) / 1000);
  const maxHoldSeconds = Math.max(
    1,
    Math.floor((observeAt - windowStart.getTime()) / 1000) - VALUE_HOLD_BUFFER_SECONDS,
  );

  // Abstain before touching data the source does not allow us to compute on (fail closed).
  let quality: QualityAssessment;
  let estimate: ProbabilityEstimate | null = null;
  const evidence: SignalVersionContent['evidence'] = [];
  const observationRefs: SignalVersionContent['observationRefs'] = [];
  const strategyReasons: string[] = [];
  if (!reference) {
    quality = {
      state: 'UNUSABLE',
      issues: [{ code: 'EMPTY_SERIES', detail: 'unknown reference instrument' }],
      latestAgeMs: null,
      barCount: 0,
      checkedAt: iso(now),
    };
  } else if (generation.outcome !== 'ALLOW') {
    quality = {
      state: 'UNUSABLE',
      issues: [{ code: 'EMPTY_SERIES', detail: 'not ingested: source rights do not allow it' }],
      latestAgeMs: null,
      barCount: 0,
      checkedAt: iso(now),
    };
  } else {
    const fs = await loadFeatureState(d.db, reference, now);
    quality = fs.quality;
    if (fs.features)
      observationRefs.push({
        instrumentId: reference.instrumentId,
        lastObservedAt: fs.features.lastObservedAt,
        barCount: fs.features.barCount,
      });
    if (quality.state !== 'UNUSABLE' && fs.features) {
      const f = fs.features;
      if (f.barCount < VALUE_CONFIG.minSampleSize) strategyReasons.push('INSUFFICIENT_SAMPLE');
      if (secondsToResolution < VALUE_CONFIG.minSecondsToResolution)
        strategyReasons.push('TOO_CLOSE_TO_RESOLUTION');
      if (secondsToResolution > 0)
        estimate = thresholdProbability({
          spot: dec(f.lastClose),
          threshold: dec(terms.threshold),
          comparator: terms.comparator,
          volPerSqrtSecond: dec(f.volPerSqrtSecond),
          secondsToObservation: secondsToResolution,
          sampleSize: f.barCount,
        });
      evidence.push({
        kind: 'UNDERLYING_FEATURES',
        stance: 'CONTEXT',
        text: `${reference.instrumentId}: last ${f.lastClose}, 24h return ${dec(f.windowReturn).times(100).toFixed(2)}%, vol/bar ${dec(f.volPerBar).times(100).toFixed(3)}%, VWAP ${dec(f.vwap).toFixed(2)} (SYNTHETIC)`,
        ref: `${reference.instrumentId}@${f.lastObservedAt}`,
      });
      // Other feature instruments are context only (Spot and perpetual are never merged into the index).
      for (const inst of instruments.filter((i) => i.instrumentId !== reference.instrumentId)) {
        const r = sourceRights(policies, [inst], ['FEATURE_CALCULATION'], now);
        if (r.outcome !== 'ALLOW') continue;
        const ifs = await loadFeatureState(d.db, inst, now);
        if (ifs.quality.state === 'UNUSABLE' || !ifs.features) continue;
        const fi = ifs.features;
        observationRefs.push({
          instrumentId: inst.instrumentId,
          lastObservedAt: fi.lastObservedAt,
          barCount: fi.barCount,
        });
        evidence.push({
          kind: 'UNDERLYING_FEATURES',
          stance: 'CONTEXT',
          text: `${inst.kind} ${inst.instrumentId}: last ${fi.lastClose}${fi.cvd !== null ? `, CVD ${dec(fi.cvd).toFixed(2)} ${fi.units.base}` : ''} — context only, not a directional signal (SYNTHETIC)`,
          ref: `${inst.instrumentId}@${fi.lastObservedAt}`,
        });
      }
    }
  }
  if (!estimate && quality.state !== 'UNUSABLE' && generation.outcome === 'ALLOW')
    strategyReasons.push('NO_PROBABILITY_ESTIMATE');

  const publication = decidePublication({
    sourceGeneration: generation,
    sourceDisplay: display,
    quality: [quality],
    killSwitchEngaged: killSwitch,
    strategyReasonCodes: strategyReasons,
  });

  const out: Candidate[] = [];
  for (const outcomeId of ['yes', 'no'] as const) {
    const pC = estimate
      ? outcomeId === 'yes'
        ? estimate.pYes
        : dec('1').minus(estimate.pYes)
      : null;
    const pCons = estimate
      ? outcomeId === 'yes'
        ? estimate.low
        : dec('1').minus(estimate.high)
      : null;
    const entry: SignalCondition[] = pCons
      ? [
          {
            kind: 'ASK_AT_OR_BELOW',
            value: floorTo(pCons.minus(VALUE_CONFIG.minEdgePerUnit), '0.01').toFixed(2),
            text: `Buy ${outcomeId.toUpperCase()} only at or below the conservative model probability minus ${VALUE_CONFIG.minEdgePerUnit}, before venue fees; each venue's action applies its own fees, spread and depth`,
          },
        ]
      : [];
    const exit: SignalCondition[] = pC
      ? [
          {
            kind: 'BID_AT_OR_ABOVE',
            value: floorTo(pC, '0.01').toFixed(2),
            text: 'Exit when the bid reaches the central model probability (edge converged)',
          },
          {
            kind: 'TIME_ELAPSED',
            value: String(maxHoldSeconds),
            text: `Hold no longer than ${VALUE_HOLD_BUFFER_SECONDS / 3600} h before the observation instant`,
          },
        ]
      : [];
    const invalidation: SignalCondition[] = pC
      ? [
          {
            kind: 'MODEL_EDGE_BELOW',
            value: '0',
            text: 'Invalidated if the conservative edge after fees turns negative on a later evaluation',
          },
          {
            kind: 'BID_AT_OR_BELOW',
            value: VALUE_CONFIG.stopDistance,
            text: `Stop: exit if the bid falls ${VALUE_CONFIG.stopDistance} below the entry price`,
          },
          {
            kind: 'DATA_UNUSABLE',
            value: '0',
            text: 'Invalidated if the reference series becomes stale or unusable',
          },
        ]
      : [];
    const content: SignalVersionContent = {
      schema: 'signal-version-v1',
      strategy: 'PROBABILITY_VALUE',
      strategyVersion: VALUE_STRATEGY_VERSION,
      modelVersion: PROBABILITY_MODEL_VERSION,
      featureSetVersion: FEATURE_SET_VERSION,
      propositionId: prop.propositionId,
      propositionHash: prop.termsHash,
      outcomeId,
      direction: 'BUY',
      horizon: 'TO_RESOLUTION_WINDOW',
      modelProbability: estimate
        ? {
            pYes: estimate.pYes.toFixed(6),
            low: estimate.low.toFixed(6),
            high: estimate.high.toFixed(6),
            experimental: true,
            method: estimate.method,
          }
        : null,
      entry,
      exit,
      invalidation,
      maxHoldSeconds,
      expiresAt: iso(windowEnd),
      evidence,
      marketSnapshotRefs: venues.map((v) => v.books[outcomeId].snapshotId),
      observationRefs,
      provenance: { dataClass: 'SYNTHETIC', sources: [...new Set([...policies.keys()])] },
      rightsDecisionRef: `${rightsRef(generation)}|display:${rightsRef(display)}`,
      dataQuality: {
        state: quality.state,
        issueCodes: [...new Set(quality.issues.map((i) => i.code))],
      },
      reasonCodes: publication.reasonCodes,
      generatedAt: iso(now),
    };
    const venueEvals = estimate
      ? venues.map((ctx) => {
          const book = ctx.books[outcomeId];
          const ev = evaluateValueOnBook({
            estimate,
            outcomeId,
            asks: book.asks,
            bids: book.bids,
            feeSchedule: ctx.feeSchedule,
            secondsToResolution,
            sampleSize: quality.barCount,
            params: {
              minEdgePerUnit: dec(VALUE_CONFIG.minEdgePerUnit),
              maxSpread: dec(VALUE_CONFIG.maxSpread),
              plannedQuantity: dec(VALUE_CONFIG.plannedQuantity),
              minFillRatio: dec(VALUE_CONFIG.minFillRatio),
              minSecondsToResolution: VALUE_CONFIG.minSecondsToResolution,
              minSampleSize: VALUE_CONFIG.minSampleSize,
              tickSize: dec(ctx.profile.priceTick),
            },
          });
          return {
            ctx,
            evaluation: { kind: 'VALUE' as const, ...ev },
            plannedQuantity: VALUE_CONFIG.plannedQuantity,
          };
        })
      : [];
    out.push({
      strategy: 'PROBABILITY_VALUE',
      proposition: prop,
      outcomeId,
      content,
      publication,
      estimate,
      horizonSeconds: Math.max(1, secondsToResolution),
      venues: venueEvals,
    });
  }
  return out;
}

/** Price-scalp candidate on the anchor venue's OWN contract path; other venues use their own paths. */
async function scalpCandidate(
  d: IntelDeps,
  prop: PropositionRow,
  venues: VenueContext[],
  now: Date,
  killSwitch: boolean,
): Promise<Candidate | null> {
  const anchor = venues.find((v) => v.listing.match.grade === 'EXACT');
  if (!anchor) return null;
  const observeAt = propositionInstant(prop);
  const secondsToResolution = Math.floor((observeAt - now.getTime()) / 1000);
  const windowEnd = bucketEnd(now, SCALP_WINDOW_MS);
  const histories = new Map<string, Awaited<ReturnType<MarketDataProvider['getPriceHistory']>>>();
  for (const v of venues) {
    try {
      histories.set(
        v.listing.listingId,
        await withTimeout(d.provider.venue, d.providerTimeoutMs, () =>
          d.provider.getPriceHistory(
            v.listing.marketId,
            'yes',
            new Date(now.getTime() - 30 * 60_000),
            now,
          ),
        ),
      );
    } catch {
      histories.set(v.listing.listingId, []);
    }
  }
  const evalOn = (v: VenueContext) =>
    evaluateScalpOnBook({
      yesHistory: histories.get(v.listing.listingId) ?? [],
      outcomeBooks: { yes: v.books.yes, no: v.books.no },
      feeSchedule: v.feeSchedule,
      secondsToResolution,
      params: {
        ...DEFAULT_SCALP_PARAMS,
        plannedQuantity: dec(SCALP_PLANNED_QUANTITY),
        tickSize: dec(v.profile.priceTick),
      },
    });
  const a = evalOn(anchor);
  const outcomeId = a.outcomeId;
  const history = histories.get(anchor.listing.listingId) ?? [];
  const lastTs = history.length ? history[history.length - 1]!.timestamp : null;
  const ageMs = lastTs ? now.getTime() - Date.parse(lastTs) : null;
  const quality: QualityAssessment = {
    state:
      history.length >= DEFAULT_SCALP_PARAMS.lookbackPoints + 1 &&
      ageMs !== null &&
      ageMs <= MAX_QUOTE_AGE_MS
        ? 'OK'
        : 'UNUSABLE',
    issues:
      history.length === 0
        ? [{ code: 'EMPTY_SERIES', detail: 'no contract price path' }]
        : ageMs === null || ageMs > MAX_QUOTE_AGE_MS
          ? [{ code: 'STALE', detail: 'contract price path is stale' }]
          : history.length < DEFAULT_SCALP_PARAMS.lookbackPoints + 1
            ? [{ code: 'INCOMPLETE', detail: 'not enough contract price points' }]
            : [],
    latestAgeMs: ageMs,
    barCount: history.length,
    checkedAt: iso(now),
  };
  const strategyReasons = a.reasonCodes.filter(
    (c) => c === 'TOO_CLOSE_TO_RESOLUTION' || c === 'INSUFFICIENT_HISTORY',
  );
  const publication = decidePublication({
    // The scalp uses only the venue's own contract data, so the venue data-rights policy is the source gate.
    sourceGeneration: anchor.rights,
    sourceDisplay: anchor.rights,
    quality: [quality],
    killSwitchEngaged: killSwitch,
    strategyReasonCodes: strategyReasons,
  });
  const venueName = anchor.listing.venueId;
  const entry: SignalCondition[] = a.entryLimit
    ? [
        {
          kind: 'ASK_AT_OR_BELOW',
          value: a.entryLimit.toFixed(),
          text: `Buy ${outcomeId.toUpperCase()} on ${venueName} at or below ${a.entryLimit.toFixed()} (momentum ${a.momentumTicks?.toFixed() ?? '?'} ticks on that venue's own contract path); other venues are evaluated on their own paths`,
        },
      ]
    : [];
  const exit: SignalCondition[] = a.targetExitPrice
    ? [
        {
          kind: 'BID_AT_OR_ABOVE',
          value: a.targetExitPrice.toFixed(),
          text: `Take profit when the ${venueName} bid reaches ${a.targetExitPrice.toFixed()}`,
        },
        {
          kind: 'TIME_ELAPSED',
          value: String(DEFAULT_SCALP_PARAMS.maxHoldSeconds),
          text: `Exit after ${DEFAULT_SCALP_PARAMS.maxHoldSeconds / 60} minutes whatever the price`,
        },
      ]
    : [];
  const invalidation: SignalCondition[] = a.stopExitPrice
    ? [
        {
          kind: 'BID_AT_OR_BELOW',
          value: a.stopExitPrice.toFixed(),
          text: `Stop when the ${venueName} bid falls to ${a.stopExitPrice.toFixed()}`,
        },
        {
          kind: 'MOMENTUM_REVERSAL',
          value: String(DEFAULT_SCALP_PARAMS.triggerTicks),
          text: 'Invalidated if the contract price path reverses',
        },
      ]
    : [];
  const content: SignalVersionContent = {
    schema: 'signal-version-v1',
    strategy: 'PRICE_SCALP',
    strategyVersion: SCALP_STRATEGY_VERSION,
    modelVersion: 'none',
    featureSetVersion: 'contract-price-path-v1',
    propositionId: prop.propositionId,
    propositionHash: prop.termsHash,
    outcomeId,
    direction: 'BUY',
    horizon: 'SHORT_HORIZON',
    modelProbability: null,
    entry,
    exit,
    invalidation,
    maxHoldSeconds: DEFAULT_SCALP_PARAMS.maxHoldSeconds,
    expiresAt: iso(windowEnd),
    evidence: [
      {
        kind: 'MARKET_PRICE',
        stance: a.ok ? 'SUPPORTS' : 'CONTEXT',
        text: `${venueName} YES mid moved ${a.momentumTicks?.toFixed() ?? 'n/a'} ticks over ${DEFAULT_SCALP_PARAMS.lookbackPoints} points (SYNTHETIC book)`,
        ref: anchor.books.yes.snapshotId,
      },
    ],
    marketSnapshotRefs: venues.map((v) => v.books[outcomeId].snapshotId),
    observationRefs: [],
    provenance: {
      dataClass: 'SYNTHETIC',
      sources: [...new Set(venues.map((v) => v.listing.venueId))],
    },
    rightsDecisionRef: rightsRef(anchor.rights),
    dataQuality: { state: quality.state, issueCodes: quality.issues.map((i) => i.code) },
    reasonCodes: publication.reasonCodes,
    generatedAt: iso(now),
  };
  const venueEvals = venues.map((v) => {
    let ev = v === anchor ? a : evalOn(v);
    if (ev.outcomeId !== outcomeId)
      ev = {
        ...ev,
        outcomeId,
        ok: false,
        reasonCodes: [...ev.reasonCodes, 'VENUE_PATH_DISAGREES'],
        entryLimit: null,
        targetExitPrice: null,
        stopExitPrice: null,
        netAtTarget: null,
        netAtStop: null,
      };
    return {
      ctx: v,
      evaluation: { kind: 'SCALP' as const, ...ev },
      plannedQuantity: SCALP_PLANNED_QUANTITY,
    };
  });
  return {
    strategy: 'PRICE_SCALP',
    proposition: prop,
    outcomeId,
    content,
    publication,
    estimate: null,
    horizonSeconds: DEFAULT_SCALP_PARAMS.maxHoldSeconds,
    venues: venueEvals,
  };
}

// ---------------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------------

export interface RegistryOutcome {
  signalId: string;
  version: number;
  created: boolean;
  newVersion: boolean;
  from: SignalState | null;
  to: SignalState;
}

const ALERT_KINDS = new Set<SignalState>([
  'ENTRY_TRIGGERED',
  'EXIT_TRIGGERED',
  'INVALIDATED',
  'EXPIRED',
]);

async function appendStateEvent(
  tx: Tx,
  signalId: string,
  version: number,
  from: SignalState | null,
  to: SignalState,
  reasons: string[],
  actor: string,
  now: Date,
): Promise<void> {
  assertSignalTransition(from, to);
  await tx.query(
    `INSERT INTO signal_state_events (signal_id, version, from_state, to_state, reason_codes, actor) VALUES ($1, $2, $3, $4, $5, $6)`,
    [signalId, version, from, to, reasons, actor],
  );
  if (ALERT_KINDS.has(to))
    await enqueueJob(
      tx,
      'DELIVER_ALERTS',
      { signalId, version, kind: to },
      { dedupeKey: `alert:${signalId}:${version}:${to}`, runAfter: now },
    );
}

/** Move a live signal to a new state (state event + outbox alert in the same transaction). */
export async function transitionSignal(
  tx: Tx,
  signalId: string,
  version: number,
  from: SignalState,
  to: SignalState,
  reasons: string[],
  actor: string,
  now: Date,
): Promise<void> {
  await appendStateEvent(tx, signalId, version, from, to, reasons, actor, now);
  await tx.query(
    `UPDATE signals SET state = $2, current_version = $3, state_changed_at = now() WHERE signal_id = $1`,
    [signalId, to, version],
  );
}

function desiredState(
  c: Candidate,
  prev: SignalState | null,
  anyActionable: boolean,
  signalOk: boolean,
): SignalState {
  const hard = !signalOk;
  if (prev === null) return hard ? 'NO_TRADE' : anyActionable ? 'ENTRY_TRIGGERED' : 'WATCH';
  if (hard) return c.publication.gates.killSwitch.state === 'FAIL' ? 'CANCELLED' : 'INVALIDATED';
  if (anyActionable) return prev === 'WATCH' ? 'ENTRY_TRIGGERED' : prev;
  return prev === 'ENTRY_TRIGGERED' ? 'EXIT_TRIGGERED' : prev;
}

/** Persist one candidate: new signal, new version on a material change, and lifecycle transitions. */
export async function recordCandidate(tx: Tx, c: Candidate, now: Date): Promise<RegistryOutcome> {
  const dedupe = signalDedupeKey(c.content);
  const { rows } = await tx.query<{
    signal_id: string;
    state: SignalState;
    current_version: number;
    content: SignalVersionContent;
  }>(
    `SELECT s.signal_id, s.state, s.current_version, v.content FROM signals s
       JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
      WHERE s.dedupe_key = $1 FOR UPDATE OF s`,
    [dedupe],
  );
  const prev = rows[0] ?? null;
  if (prev && ['INVALIDATED', 'EXPIRED', 'CANCELLED', 'NO_TRADE'].includes(prev.state))
    return {
      signalId: prev.signal_id,
      version: prev.current_version,
      created: false,
      newVersion: false,
      from: prev.state,
      to: prev.state,
    };

  const signalId = prev?.signal_id ?? randomUUID();
  const actionability = signalActionability(c.content, now);
  const signalOk = c.publication.actionable && actionability.actionable;
  const buildPlans = (version: number): SignalVenueActionPlan[] =>
    c.venues.map((v) =>
      buildSignalVenueAction({
        signalId,
        signalVersion: version,
        signalActionable: signalOk,
        signalReasonCodes: actionability.reasonCodes,
        listing: {
          listingId: v.ctx.listing.listingId,
          venueId: v.ctx.listing.venueId,
          marketId: v.ctx.listing.marketId,
          outcomeId: c.outcomeId,
          venueMarketId: v.ctx.market.venueMarketId,
          termsHash: v.ctx.listing.termsHash,
        },
        match: v.ctx.listing.match,
        book: v.ctx.books[c.outcomeId],
        feeSchedule: v.ctx.feeSchedule,
        profile: v.ctx.profile,
        rights: v.ctx.rights,
        rightsVenue: v.ctx.market.venue,
        evaluation: v.evaluation,
        plannedQuantity: v.plannedQuantity,
        maxHoldSeconds: c.content.maxHoldSeconds,
        expiresAt: c.content.expiresAt,
        // Measured when THIS venue's data was fetched: the run's start time precedes the fetch, and a
        // provider stamping receivedAt after it would otherwise look like a quote from the future.
        now: v.ctx.fetchedAt,
        maxQuoteAgeMs: MAX_QUOTE_AGE_MS,
        depthIsObserved: true,
      }),
    );

  let version = prev?.current_version ?? 1;
  let newVersion = !prev;
  let plans = buildPlans(prev ? version + 1 : 1);
  if (prev) {
    const { rows: prevActions } = await tx.query<{ listing_id: string; status: string }>(
      `SELECT listing_id, status FROM signal_venue_actions WHERE signal_id = $1 AND version = $2`,
      [signalId, version],
    );
    const sig = (xs: { listing_id: string; status: string }[]) =>
      xs
        .map((x) => `${x.listing_id}:${x.status}`)
        .sort()
        .join(',');
    const changed =
      isMaterialChange(prev.content, c.content) ||
      sig(prevActions) !==
        sig(plans.map((p) => ({ listing_id: p.listing.listingId, status: p.status })));
    if (changed) {
      version += 1;
      newVersion = true;
    } else plans = [];
  }
  const anyActionable = newVersion
    ? plans.some((p) => p.status === 'ACTIONABLE')
    : (
        await tx.query(
          `SELECT 1 FROM signal_venue_actions WHERE signal_id = $1 AND version = $2 AND status = 'ACTIONABLE' LIMIT 1`,
          [signalId, version],
        )
      ).rowCount! > 0;
  const to = desiredState(c, prev?.state ?? null, anyActionable, signalOk);
  const initial: SignalState = to === 'NO_TRADE' ? 'NO_TRADE' : 'WATCH';

  if (!prev)
    await tx.query(
      `INSERT INTO signals (signal_id, strategy, proposition_id, outcome_id, dedupe_key, mode, state, current_version, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'LIVE_SYNTHETIC', $6, 1, $7)`,
      [
        signalId,
        c.strategy,
        c.proposition.propositionId,
        c.outcomeId,
        dedupe,
        initial,
        c.content.expiresAt,
      ],
    );
  if (newVersion) {
    await tx.query(
      `INSERT INTO signal_versions (signal_id, version, content, content_hash, actionable, publication) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        signalId,
        version,
        JSON.stringify(c.content),
        signalVersionHash(c.content),
        signalOk,
        // Historical provenance only (R1): the decision and the exact policy versions/hashes in force at
        // generation. Customer-facing uses re-evaluate CURRENT rights (currentRights.ts).
        JSON.stringify({
          ...c.publication,
          decidedAt: now.toISOString(),
          policyRefs: await new RightsEvaluator(tx, now).provenance([
            ...contentSources(c.content),
            ...[...new Set(c.venues.map((v) => v.ctx.listing.venueId))].map((id) => ({
              kind: 'VENUE' as const,
              id,
            })),
          ]),
        }),
      ],
    );
    for (const v of c.venues) {
      await upsertMarket(tx, v.ctx.market);
      await insertSnapshot(tx, v.ctx.books[c.outcomeId]);
    }
    for (const p of plans)
      await tx.query(
        `INSERT INTO signal_venue_actions (action_id, signal_id, version, listing_id, venue_id, market_id, outcome_id, status, match_grade, plan, plan_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          randomUUID(),
          signalId,
          version,
          p.listing.listingId,
          p.listing.venueId,
          p.listing.marketId,
          p.listing.outcomeId,
          p.status,
          p.match.grade,
          JSON.stringify(p),
          venueActionHash(p),
        ],
      );
    // Forecast of P(YES) for scoring: once per version, recorded on the YES-side signal only (no double count).
    if (c.estimate && c.outcomeId === 'yes')
      await tx.query(
        `INSERT INTO forecasts (mode, signal_id, signal_version, proposition_id, probability_yes, probability_low, probability_high, model_version, horizon_seconds, as_of,
           category, asset_id, feature_set_version, data_class)
         VALUES ('LIVE_SYNTHETIC', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT DO NOTHING`,
        [
          signalId,
          version,
          c.proposition.propositionId,
          c.estimate.pYes.toFixed(8),
          c.estimate.low.toFixed(8),
          c.estimate.high.toFixed(8),
          PROBABILITY_MODEL_VERSION,
          c.horizonSeconds,
          iso(now),
          c.proposition.category,
          c.proposition.kind === 'THRESHOLD'
            ? (c.proposition.terms as ThresholdTerms).assetId
            : null,
          c.content.featureSetVersion,
          c.content.provenance.dataClass,
        ],
      );
  }
  const actor = 'system:signal-engine';
  if (!prev) {
    await appendStateEvent(tx, signalId, 1, null, initial, c.content.reasonCodes, actor, now);
    if (to !== initial) await transitionSignal(tx, signalId, 1, initial, to, [], actor, now);
  } else if (to !== prev.state) {
    await transitionSignal(
      tx,
      signalId,
      version,
      prev.state,
      to,
      c.content.reasonCodes,
      actor,
      now,
    );
  } else if (newVersion) {
    await tx.query(`UPDATE signals SET current_version = $2 WHERE signal_id = $1`, [
      signalId,
      version,
    ]);
  }
  return { signalId, version, created: !prev, newVersion, from: prev?.state ?? null, to };
}

/** Expire live signals whose window has passed (state event + alert; never deletes). */
export async function expireSignals(db: Db, now: Date): Promise<number> {
  const { rows } = await db.query<{ signal_id: string }>(
    `SELECT s.signal_id FROM signals s JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
      WHERE s.state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED') AND (v.content->>'expiresAt')::timestamptz <= $1`,
    [iso(now)],
  );
  let n = 0;
  for (const r of rows)
    await withTransaction(db, async (tx) => {
      const { rows: lock } = await tx.query<{ state: SignalState; current_version: number }>(
        `SELECT state, current_version FROM signals WHERE signal_id = $1 FOR UPDATE`,
        [r.signal_id],
      );
      const s = lock[0];
      if (!s || !['WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED'].includes(s.state)) return;
      await transitionSignal(
        tx,
        r.signal_id,
        s.current_version,
        s.state,
        'EXPIRED',
        ['WINDOW_ELAPSED'],
        'system:signal-engine',
        now,
      );
      n += 1;
    });
  return n;
}

export interface GenerationResult {
  candidates: number;
  created: number;
  versions: number;
  transitions: number;
  expired: number;
}

export interface PropositionEvaluation {
  candidates: number;
  created: number;
  versions: number;
  transitions: number;
}

/**
 * Evaluate ONE proposition (Workstream B): independently retryable and idempotent. Registry writes run
 * under a per-proposition advisory lock (no concurrent evaluator can race the same signal) and, when run
 * by a job, inside the job's lease fence (a worker that lost its lease cannot commit).
 */
export async function evaluateProposition(
  d: IntelDeps,
  prop: PropositionRow,
  now: Date,
  opts: { fence?: (tx: Tx) => Promise<void>; killSwitch?: boolean } = {},
): Promise<PropositionEvaluation> {
  const res: PropositionEvaluation = { candidates: 0, created: 0, versions: 0, transitions: 0 };
  if (propositionInstant(prop) <= now.getTime()) return res; // resolution handles it
  const killSwitch = opts.killSwitch ?? (await killSwitchEngaged(d.db));
  const listings = await loadListingsFor(d.db, prop.propositionId);
  const venues = (await Promise.all(listings.map((l) => loadVenueContext(d, l, now)))).filter(
    (v): v is VenueContext => !!v,
  );
  const cands =
    prop.kind === 'THRESHOLD' ? [...(await valueCandidates(d, prop, venues, now, killSwitch))] : [];
  const scalp = await scalpCandidate(d, prop, venues, now, killSwitch);
  if (scalp) cands.push(scalp);
  for (const c of cands) {
    res.candidates += 1;
    const r = await withTransaction(d.db, async (tx) => {
      if (opts.fence) await opts.fence(tx);
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `eval:${prop.propositionId}`,
      ]);
      return recordCandidate(tx, c, now);
    });
    if (r.created) res.created += 1;
    if (r.newVersion) res.versions += 1;
    if (r.from !== r.to) res.transitions += 1;
  }
  return res;
}

/**
 * Sequential pass over every ACTIVE proposition (kept for tests and as the load-test BASELINE; the
 * pipeline uses per-proposition EVALUATE_PROPOSITION jobs instead). Idempotent within a time bucket.
 */
export async function generateSignals(d: IntelDeps): Promise<GenerationResult> {
  const now = d.now();
  const expired = await expireSignals(d.db, now);
  const killSwitch = await killSwitchEngaged(d.db);
  const res: GenerationResult = { candidates: 0, created: 0, versions: 0, transitions: 0, expired };
  for (const prop of await loadActivePropositions(d.db)) {
    const r = await evaluateProposition(d, prop, now, { killSwitch });
    res.candidates += r.candidates;
    res.created += r.created;
    res.versions += r.versions;
    res.transitions += r.transitions;
  }
  return res;
}

/**
 * Features for one instrument at `now`: the latest feature snapshot (computed once per instrument per
 * bar by COMPUTE_FEATURES) if it is recent; otherwise computed from stored bars (same deterministic code).
 */
export async function loadFeatureState(
  q: Queryable,
  inst: Instrument,
  now: Date,
): Promise<{
  quality: QualityAssessment;
  features: UnderlyingFeatures | null;
  fromSnapshot: boolean;
}> {
  const { rows } = await q.query<{
    quality: QualityAssessment;
    features: UnderlyingFeatures | null;
    as_of: Date;
  }>(
    `SELECT quality, features, as_of FROM feature_snapshots
      WHERE instrument_id = $1 AND feature_set_version = $2 AND as_of <= $3 AND as_of > $4
      ORDER BY as_of DESC LIMIT 1`,
    [
      inst.instrumentId,
      FEATURE_SET_VERSION,
      iso(now),
      iso(new Date(now.getTime() - OBSERVATION_MAX_AGE_MS)),
    ],
  );
  if (rows[0]) return { quality: rows[0].quality, features: rows[0].features, fromSnapshot: true };
  const bars = await loadBars(q, inst.instrumentId, now, 288);
  const quality = assessObservationQuality(bars, { now, maxAgeMs: OBSERVATION_MAX_AGE_MS });
  return {
    quality,
    features: quality.state === 'UNUSABLE' ? null : deriveUnderlyingFeatures(inst, bars),
    fromSnapshot: false,
  };
}
