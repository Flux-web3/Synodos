import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  describeExecutionModels,
  type PublicationDecision,
  type SignalVenueActionPlan,
  type SignalVersionContent,
} from '@synodos/domain';
import type { Db, Queryable } from '../db/pool';
import { withSnapshot } from '../db/pool';
import { AppError } from '../errors';
import { authOf, requireAuth } from '../http/security';
import {
  BROWSER_OUTCOMES,
  BROWSER_PERMISSIONS,
  claimBrowserAttempt,
  recordBrowserOutcome,
} from './alerts';
import { loadBars } from './catalog';
import { contentSources, RightsEvaluator } from './currentRights';
import { decodeCursor, encodeCursor, filterHash, PageQuery } from './cursor';
import { killSwitchEngaged } from './controls';
import { OBSERVATION_MAX_AGE_MS } from './engine';
import { evaluationReport, paperExecutionReport, SEGMENTS, type Segment } from './scoring';
import { performance } from './settlement';
import type { SignalPaperService } from './signalPaper';
import type { IntelUniverse } from './universe';

const LABEL = 'SYNTHETIC / PAPER' as const;

/** Customer-facing view of a version: nothing derived is shown when display rights are not granted. */
function publicContent(content: SignalVersionContent, displayAllowed: boolean) {
  if (displayAllowed) return { withheld: false, content };
  return {
    withheld: true,
    content: {
      strategy: content.strategy,
      propositionId: content.propositionId,
      outcomeId: content.outcomeId,
      expiresAt: content.expiresAt,
      reasonCodes: content.reasonCodes,
      dataQuality: content.dataQuality,
      provenance: content.provenance,
    },
  };
}

function publicPlan(plan: SignalVenueActionPlan, displayAllowed: boolean) {
  if (displayAllowed) return plan;
  return {
    listing: plan.listing,
    status: plan.status,
    reasonCodes: plan.reasonCodes,
    match: plan.match,
    withheld: true,
  };
}

/**
 * CURRENT display authorization for one version (R1). The stored generation-time decision is necessary
 * but not sufficient: the policies in force now must also allow display of every source the content
 * derives from, and a venue plan additionally needs its venue's current display rights.
 */
async function displayRights(
  ev: RightsEvaluator,
  content: SignalVersionContent,
  pub: PublicationDecision,
) {
  const current = await ev.evaluate(contentSources(content), 'DISPLAY');
  const content_ = pub.publishable && current.allowed;
  const plan = async (venueId: string) =>
    content_ && (await ev.evaluate([{ kind: 'VENUE', id: venueId }], 'DISPLAY')).allowed;
  return { content: content_, plan, current };
}

/** Run query thunks one after another on ONE client (a pg client cannot multiplex concurrent queries). */
async function sequential<T extends readonly (() => Promise<unknown>)[]>(
  fns: T,
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const out: unknown[] = [];
  for (const f of fns) out.push(await f());
  return out as { [K in keyof T]: Awaited<ReturnType<T[K]>> };
}

/** Prefix search over NON-derived text only (titles, categories, asset ids): alphanumeric tokens, AND-ed. */
export function tsQuery(q: string | undefined): string | null {
  const toks =
    (q ?? '')
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.slice(0, 6) ?? [];
  return toks.length ? toks.map((t) => `${t}:*`).join(' & ') : null;
}

const HORIZON_SQL = (col: string) =>
  `CASE WHEN ${col} - $NOW::timestamptz < interval '7 days' THEN '<7d' WHEN ${col} - $NOW::timestamptz < interval '30 days' THEN '7-30d'
        WHEN ${col} - $NOW::timestamptz < interval '90 days' THEN '30-90d' ELSE '>90d' END`;
const Horizon = z.enum(['<7d', '7-30d', '30-90d', '>90d']);
const Grade = z.enum(['EXACT', 'EQUIVALENT', 'RELATED', 'UNVERIFIED']);
const Venue = z.enum(['mock', 'mock_alt']);
const TS_US = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Tiny SQL builder for parameterised dynamic filters (values are always bound, never interpolated). */
class Where {
  readonly params: unknown[] = [];
  readonly clauses: string[] = [];
  p(v: unknown): string {
    this.params.push(v);
    return `$${this.params.length}`;
  }
  /** Placeholder bound only if used (PostgreSQL cannot type an unreferenced parameter). */
  lazy(v: unknown): () => string {
    let ph: string | null = null;
    return () => (ph ??= this.p(v));
  }
  add(sql: string) {
    this.clauses.push(sql);
  }
  sql() {
    return this.clauses.length ? `WHERE ${this.clauses.join(' AND ')}` : '';
  }
}

export function registerIntelRoutes(
  app: FastifyInstance,
  db: Db,
  signalPaper: SignalPaperService,
  now: () => Date,
  universe: IntelUniverse,
): void {
  const guard = { preHandler: requireAuth };
  const instrumentById = new Map(universe.observation.instruments.map((i) => [i.instrumentId, i]));

  // Operational queue metrics are NOT exposed to ordinary users (operator boundary: /internal/ops/status).
  app.get('/intel/status', guard, async () => ({
    label: LABEL,
    killSwitchEngaged: await killSwitchEngaged(db),
    liveTrading: false,
  }));

  // ---------------------------------------------------------------- instruments
  const InstQuery = PageQuery.extend({
    asset: z.string().max(40).optional(),
    kind: z.enum(['SPOT', 'PERPETUAL', 'INDEX']).optional(),
  });
  app.get('/intel/instruments', guard, async (req) => {
    const q = InstQuery.parse(req.query);
    const fh = filterHash('instruments', { asset: q.asset, kind: q.kind });
    const after = decodeCursor(q.cursor, fh);
    return withSnapshot(db, async (tx) => {
      const at = now();
      const w = new Where();
      if (q.asset) w.add(`i.asset_id = ${w.p(q.asset)}`);
      if (q.kind) w.add(`i.kind = ${w.p(q.kind)}`);
      if (after) w.add(`i.instrument_id > ${w.p(after[0])}`);
      const { rows } = await tx.query<{
        instrument_id: string;
        asset_id: string;
        kind: string;
        exchange: string;
        source_id: string;
        data_class: string;
        price_unit: string;
        base_unit: string;
        quote_unit: string;
        observed_at: Date | null;
        close: string | null;
        quality: { state: string; issues: { code: string }[] } | null;
        snapshot_at: Date | null;
      }>(
        `SELECT i.*, o.observed_at, o.close::text, f.quality, f.as_of AS snapshot_at FROM instruments i
           LEFT JOIN LATERAL (SELECT observed_at, close FROM market_observations m WHERE m.instrument_id = i.instrument_id AND m.timeframe_sec = 300 ORDER BY observed_at DESC LIMIT 1) o ON true
           LEFT JOIN LATERAL (SELECT quality, as_of FROM feature_snapshots s WHERE s.instrument_id = i.instrument_id ORDER BY as_of DESC LIMIT 1) f ON true
           ${w.sql()} ORDER BY i.instrument_id LIMIT ${w.p(q.limit + 1)}`,
        w.params,
      );
      const page = rows.slice(0, q.limit);
      const ev = new RightsEvaluator(tx, at);
      const items = [];
      for (const r of page) {
        const display = await ev.evaluate([{ kind: 'UNDERLYING', id: r.source_id }], 'DISPLAY');
        const fresh =
          r.snapshot_at && at.getTime() - r.snapshot_at.getTime() <= OBSERVATION_MAX_AGE_MS;
        items.push({
          instrument: {
            instrumentId: r.instrument_id,
            assetId: r.asset_id,
            kind: r.kind,
            exchange: r.exchange,
            sourceId: r.source_id,
            dataClass: r.data_class,
            priceUnit: r.price_unit,
          },
          rights: { display: display.allowed ? 'ALLOW' : 'DENY', reasonCodes: display.reasonCodes },
          quality:
            display.allowed && r.quality
              ? {
                  state: fresh ? r.quality.state : 'STALE_SNAPSHOT',
                  issues: r.quality.issues.map((i) => i.code),
                }
              : null,
          latest:
            display.allowed && r.observed_at ? { observedAt: r.observed_at, close: r.close } : null,
        });
      }
      return {
        label: LABEL,
        items,
        nextCursor:
          rows.length > q.limit ? encodeCursor([page[page.length - 1]!.instrument_id], fh) : null,
      };
    });
  });

  app.get('/intel/instruments/:id/observations', guard, async (req) => {
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(req.params);
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(96) })
      .parse(req.query);
    const inst = instrumentById.get(id);
    if (!inst) throw new AppError('NOT_FOUND', 404, 'Instrument not found');
    return withSnapshot(db, async (tx) => {
      const at = now();
      const display = await new RightsEvaluator(tx, at).evaluate(
        [{ kind: 'UNDERLYING', id: inst.sourceId }],
        'DISPLAY',
      );
      if (!display.allowed)
        throw new AppError('FORBIDDEN', 403, 'Display of this source is not permitted', {
          reasonCodes: display.reasonCodes,
        });
      return { label: LABEL, instrument: inst, observations: await loadBars(tx, id, at, limit) };
    });
  });

  // ---------------------------------------------------------------- propositions (discovery)
  const PropQuery = PageQuery.extend({
    category: z.string().max(40).optional(),
    asset: z.string().max(40).optional(),
    q: z.string().max(120).optional(),
    venue: Venue.optional(),
    grade: Grade.optional(),
    horizon: Horizon.optional(),
    status: z
      .enum(['ACTIVE', 'EXPIRED', 'RESOLVED', 'DISPUTED', 'STALE', 'ERROR', 'ALL'])
      .default('ACTIVE'),
    signals: z.enum(['live', 'any']).default('any'),
    watched: z.enum(['true', 'false']).optional(),
  });
  app.get('/propositions', guard, async (req) => {
    const userId = authOf(req).user.id;
    const q = PropQuery.parse(req.query);
    const { cursor: _c, limit: _l, ...filters } = q;
    const fh = filterHash('propositions', filters);
    const after = decodeCursor(q.cursor, fh);
    const at = now();
    return withSnapshot(db, async (tx) => {
      const w = new Where();
      const NOW = w.p(at.toISOString());
      const uid = w.p(userId);
      w.add(`p.mode = 'LIVE_SYNTHETIC'`);
      if (q.status !== 'ALL') w.add(`COALESCE(c.status, 'ACTIVE') = ${w.p(q.status)}`);
      if (q.category) w.add(`p.category = ${w.p(q.category)}`);
      if (q.asset) w.add(`p.asset_id = ${w.p(q.asset)}`);
      const ts = tsQuery(q.q);
      if (ts) w.add(`p.search_tsv @@ to_tsquery('simple', ${w.p(ts)})`);
      if (q.horizon)
        w.add(`${HORIZON_SQL('p.observe_at').replaceAll('$NOW', NOW)} = ${w.p(q.horizon)}`);
      if (q.venue)
        w.add(
          `EXISTS (SELECT 1 FROM venue_listings l2 WHERE l2.proposition_id = p.proposition_id AND l2.venue_id = ${w.p(q.venue)})`,
        );
      if (q.grade)
        w.add(`EXISTS (SELECT 1 FROM venue_listings l3 JOIN LATERAL (SELECT grade FROM contract_matches m3 WHERE m3.listing_id = l3.listing_id ORDER BY id DESC LIMIT 1) g ON true
                        WHERE l3.proposition_id = p.proposition_id AND g.grade = ${w.p(q.grade)})`);
      if (q.signals === 'live')
        w.add(
          `EXISTS (SELECT 1 FROM signals s WHERE s.proposition_id = p.proposition_id AND s.state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED') AND s.expires_at > ${NOW})`,
        );
      if (q.watched === 'true') w.add(`COALESCE(wi.active, false)`);
      if (after)
        w.add(
          `(p.observe_at, p.proposition_id) > (${w.p(after[0])}::timestamptz, ${w.p(after[1])})`,
        );
      const { rows } = await tx.query<{
        proposition_id: string;
        kind: string;
        title: string;
        category: string;
        asset_id: string | null;
        observe_at: Date;
        observe_us: string;
        status: string;
        watched: boolean;
        resolution: string | null;
        live_signals: number;
        entry_triggered: number;
        listings: {
          listingId: string;
          venueId: string;
          marketId: string;
          wording: string;
          status: string;
          version: number;
          grade: string;
          actionable: boolean;
        }[];
      }>(
        `SELECT p.proposition_id, p.kind, p.title, p.category, p.asset_id, p.observe_at, ${TS_US('p.observe_at')} AS observe_us,
                COALESCE(c.status, 'ACTIVE') AS status, COALESCE(wi.active, false) AS watched, r.outcome AS resolution,
                (SELECT count(*)::int FROM signals s WHERE s.proposition_id = p.proposition_id AND s.state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED') AND s.expires_at > ${NOW}) AS live_signals,
                (SELECT count(*)::int FROM signals s WHERE s.proposition_id = p.proposition_id AND s.state = 'ENTRY_TRIGGERED' AND s.expires_at > ${NOW}) AS entry_triggered,
                COALESCE((SELECT json_agg(json_build_object('listingId', l.listing_id, 'venueId', l.venue_id, 'marketId', l.market_id, 'wording', v.wording,
                          'status', v.status, 'version', v.version, 'grade', m.grade, 'actionable', m.actionable) ORDER BY l.venue_id, l.listing_id)
                   FROM venue_listings l
                   JOIN LATERAL (SELECT version, wording, status, terms_hash FROM venue_listing_versions lv WHERE lv.listing_id = l.listing_id ORDER BY version DESC LIMIT 1) v ON true
                   LEFT JOIN LATERAL (SELECT grade, actionable FROM contract_matches cm WHERE cm.listing_id = l.listing_id AND cm.listing_terms_hash = v.terms_hash ORDER BY id DESC LIMIT 1) m ON true
                  WHERE l.proposition_id = p.proposition_id), '[]') AS listings
           FROM propositions p
           LEFT JOIN catalog_entity_state c ON c.entity_kind = 'PROPOSITION' AND c.entity_id = p.proposition_id
           LEFT JOIN watchlist_items wi ON wi.proposition_id = p.proposition_id AND wi.user_id = ${uid}
           LEFT JOIN proposition_resolutions r ON r.proposition_id = p.proposition_id
           ${w.sql()}
          ORDER BY p.observe_at, p.proposition_id
          LIMIT ${w.p(q.limit + 1)}`,
        w.params,
      );
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return {
        label: LABEL,
        items: page.map((r) => ({
          propositionId: r.proposition_id,
          kind: r.kind,
          title: r.title,
          category: r.category,
          assetId: r.asset_id,
          observeAt: r.observe_at,
          status: r.status,
          watched: r.watched,
          resolution: r.resolution,
          liveSignals: r.live_signals,
          entryTriggered: r.entry_triggered,
          listings: r.listings,
        })),
        nextCursor:
          rows.length > q.limit && last
            ? encodeCursor([last.observe_us, last.proposition_id], fh)
            : null,
      };
    });
  });

  app.get('/propositions/:id', guard, async (req) => {
    const userId = authOf(req).user.id;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(req.params);
    const at = now();
    return withSnapshot(db, async (tx) => {
      const ev = new RightsEvaluator(tx, at);
      const { rows } = await tx.query(
        `SELECT p.proposition_id, p.kind, p.title, p.category, p.asset_id, p.terms, p.observe_at, p.feature_instruments,
                COALESCE(c.status, 'ACTIVE') AS status, c.last_seen_at, COALESCE(wi.active, false) AS watched,
                r.outcome AS resolution, r.observed_value::text, r.method AS resolution_method, r.source AS resolution_source, r.resolved_at
           FROM propositions p
           LEFT JOIN catalog_entity_state c ON c.entity_kind = 'PROPOSITION' AND c.entity_id = p.proposition_id
           LEFT JOIN watchlist_items wi ON wi.proposition_id = p.proposition_id AND wi.user_id = $2
           LEFT JOIN proposition_resolutions r ON r.proposition_id = p.proposition_id
          WHERE p.proposition_id = $1 AND p.mode = 'LIVE_SYNTHETIC'`,
        [id, userId],
      );
      const prop = rows[0];
      if (!prop) throw new AppError('NOT_FOUND', 404, 'Proposition not found');
      // The value is the source's data; the outcome is not. Its display rights are those in force now.
      prop.observed_value_withheld =
        prop.observed_value !== null &&
        !(await ev.evaluate([{ kind: 'UNDERLYING', id: prop.resolution_source }], 'DISPLAY'))
          .allowed;
      if (prop.observed_value_withheld) prop.observed_value = null;
      const [listings, signals] = await sequential([
        () =>
          tx.query<{
            listing_id: string;
            venue_id: string;
            market_id: string;
            versions: {
              version: number;
              wording: string;
              status: string;
              termsHash: string;
              recordedAt: string;
            }[];
            match: unknown;
            latest_book: {
              snapshotId: string;
              receivedAt: string;
              bid: string | null;
              ask: string | null;
            } | null;
          }>(
            `SELECT l.listing_id, l.venue_id, l.market_id,
                    (SELECT json_agg(json_build_object('version', v.version, 'wording', v.wording, 'status', v.status, 'termsHash', v.terms_hash, 'recordedAt', v.recorded_at) ORDER BY v.version DESC)
                       FROM venue_listing_versions v WHERE v.listing_id = l.listing_id) AS versions,
                    (SELECT row_to_json(m) FROM (SELECT grade, actionable, result, matcher_version FROM contract_matches cm WHERE cm.listing_id = l.listing_id ORDER BY id DESC LIMIT 1) m) AS match,
                    (SELECT json_build_object('snapshotId', s.snapshot_id, 'receivedAt', s.received_at, 'bid', s.book -> 'bids' -> 0 ->> 'price', 'ask', s.book -> 'asks' -> 0 ->> 'price')
                       FROM market_snapshots s WHERE s.market_id = l.market_id AND s.outcome_id = 'yes' ORDER BY s.received_at DESC LIMIT 1) AS latest_book
               FROM venue_listings l WHERE l.proposition_id = $1 ORDER BY l.venue_id, l.listing_id`,
            [id],
          ),
        () =>
          tx.query<{
            signal_id: string;
            strategy: string;
            outcome_id: string;
            state: string;
            current_version: number;
            expires_at: Date | null;
            content: SignalVersionContent;
            publication: PublicationDecision;
          }>(
            `SELECT s.signal_id, s.strategy, s.outcome_id, s.state, s.current_version, s.expires_at, v.content, v.publication
               FROM signals s JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
              WHERE s.proposition_id = $1 AND s.state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED', 'NO_TRADE') AND s.expires_at > $2
              ORDER BY s.state_changed_at DESC LIMIT 20`,
            [id, at.toISOString()],
          ),
      ] as const);
      const listingsOut = [];
      for (const l of listings.rows) {
        const venueOk = (await ev.evaluate([{ kind: 'VENUE', id: l.venue_id }], 'DISPLAY')).allowed;
        listingsOut.push({
          listingId: l.listing_id,
          venueId: l.venue_id,
          marketId: l.market_id,
          versions: l.versions ?? [],
          match: l.match,
          // Market activity is venue data: shown only with that venue's current display rights.
          activity: venueOk ? l.latest_book : null,
          activityWithheld: !venueOk,
          listingFound: true,
          userEligibility: 'UNKNOWN',
          orderExecutability: 'NOT_AVAILABLE_IN_MVP',
        });
      }
      const underlying = [];
      for (const instId of (prop.feature_instruments as string[]) ?? []) {
        const inst = instrumentById.get(instId);
        if (!inst) continue;
        const display = await ev.evaluate([{ kind: 'UNDERLYING', id: inst.sourceId }], 'DISPLAY');
        const { rows: snap } = display.allowed
          ? await tx.query<{
              as_of: Date;
              quality: { state: string; issues: { code: string }[] };
              features: { lastClose: string; windowReturn: string; volPerBar: string } | null;
            }>(
              `SELECT as_of, quality, features FROM feature_snapshots WHERE instrument_id = $1 AND as_of <= $2 ORDER BY as_of DESC LIMIT 1`,
              [instId, at.toISOString()],
            )
          : { rows: [] };
        const s = snap[0];
        underlying.push({
          instrumentId: instId,
          kind: inst.kind,
          exchange: inst.exchange,
          rights: display.allowed ? 'ALLOW' : 'DENY',
          rightsReasonCodes: display.reasonCodes,
          snapshot: s
            ? {
                asOf: s.as_of,
                stale: at.getTime() - s.as_of.getTime() > OBSERVATION_MAX_AGE_MS,
                quality: s.quality.state,
                issues: s.quality.issues.map((i) => i.code),
                lastClose: s.features?.lastClose ?? null,
                windowReturn: s.features?.windowReturn ?? null,
                volPerBar: s.features?.volPerBar ?? null,
              }
            : null,
        });
      }
      const signalsOut = [];
      for (const s of signals.rows) {
        const rights = await displayRights(ev, s.content, s.publication);
        signalsOut.push({
          signalId: s.signal_id,
          strategy: s.strategy,
          outcomeId: s.outcome_id,
          state: s.state,
          version: s.current_version,
          expiresAt: s.expires_at,
          withheld: !rights.content,
          modelProbability: rights.content ? (s.content.modelProbability ?? null) : null,
        });
      }
      return {
        label: LABEL,
        proposition: prop,
        listings: listingsOut,
        underlying,
        signals: signalsOut,
      };
    });
  });

  // ---------------------------------------------------------------- signals feed
  const SigQuery = PageQuery.extend({
    state: z
      .enum([
        'WATCH',
        'ENTRY_TRIGGERED',
        'EXIT_TRIGGERED',
        'INVALIDATED',
        'EXPIRED',
        'CANCELLED',
        'NO_TRADE',
      ])
      .optional(),
    strategy: z.enum(['PROBABILITY_VALUE', 'PRICE_SCALP']).optional(),
    category: z.string().max(40).optional(),
    asset: z.string().max(40).optional(),
    venue: Venue.optional(),
    grade: Grade.optional(),
    quality: z.enum(['OK', 'DEGRADED', 'UNUSABLE']).optional(),
    horizon: Horizon.optional(),
    q: z.string().max(120).optional(),
    proposition: z.string().max(200).optional(),
    live: z.enum(['true', 'false']).default('true'),
  });
  const RANK = `CASE s.state WHEN 'ENTRY_TRIGGERED' THEN 0 WHEN 'EXIT_TRIGGERED' THEN 1 WHEN 'WATCH' THEN 2 ELSE 3 END`;

  app.get('/signals', guard, async (req) => {
    const userId = authOf(req).user.id;
    const q = SigQuery.parse(req.query);
    const { cursor: _c, limit: _l, ...filters } = q;
    const fh = filterHash('signals', filters);
    const after = decodeCursor(q.cursor, fh);
    const at = now();
    return withSnapshot(db, async (tx) => {
      const ev = new RightsEvaluator(tx, at);
      const w = new Where();
      const NOW = w.lazy(at.toISOString());
      const uid = w.p(userId);
      if (q.state) w.add(`s.state = ${w.p(q.state)}`);
      if (q.strategy) w.add(`s.strategy = ${w.p(q.strategy)}`);
      if (q.category) w.add(`p.category = ${w.p(q.category)}`);
      if (q.asset) w.add(`p.asset_id = ${w.p(q.asset)}`);
      if (q.proposition) w.add(`s.proposition_id = ${w.p(q.proposition)}`);
      if (q.quality) w.add(`v.content -> 'dataQuality' ->> 'state' = ${w.p(q.quality)}`);
      if (q.horizon)
        w.add(`${HORIZON_SQL('p.observe_at').replaceAll('$NOW', NOW())} = ${w.p(q.horizon)}`);
      const ts = tsQuery(q.q);
      if (ts) w.add(`p.search_tsv @@ to_tsquery('simple', ${w.p(ts)})`);
      if (q.venue)
        w.add(
          `EXISTS (SELECT 1 FROM signal_venue_actions a2 WHERE a2.signal_id = s.signal_id AND a2.version = s.current_version AND a2.venue_id = ${w.p(q.venue)})`,
        );
      if (q.grade)
        w.add(
          `EXISTS (SELECT 1 FROM signal_venue_actions a3 WHERE a3.signal_id = s.signal_id AND a3.version = s.current_version AND a3.match_grade = ${w.p(q.grade)})`,
        );
      if (q.live === 'true')
        w.add(
          `s.state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED', 'NO_TRADE') AND s.expires_at > ${NOW()}`,
        );
      if (after) {
        const r = w.p(after[0]);
        const t = w.p(after[1]);
        const i = w.p(after[2]);
        w.add(`((${RANK}) > ${r}::int OR ((${RANK}) = ${r}::int AND s.state_changed_at < ${t}::timestamptz)
                OR ((${RANK}) = ${r}::int AND s.state_changed_at = ${t}::timestamptz AND s.signal_id > ${i}::uuid))`);
      }
      const { rows } = await tx.query<{
        signal_id: string;
        strategy: string;
        proposition_id: string;
        title: string;
        category: string;
        outcome_id: string;
        state: string;
        current_version: number;
        state_changed_at: Date;
        changed_us: string;
        rank: number;
        content: SignalVersionContent;
        publication: PublicationDecision;
        watched: boolean;
        actions: {
          actionId: string;
          venueId: string;
          listingId: string;
          status: string;
          grade: string;
          plan: SignalVenueActionPlan;
        }[];
        my_reports: string[] | null;
      }>(
        `SELECT s.signal_id, s.strategy, s.proposition_id, p.title, p.category, s.outcome_id, s.state, s.current_version, s.state_changed_at,
                ${TS_US('s.state_changed_at')} AS changed_us, (${RANK}) AS rank,
                v.content, v.publication, COALESCE(wi.active, false) AS watched,
                COALESCE((SELECT json_agg(json_build_object('actionId', a.action_id, 'venueId', a.venue_id, 'listingId', a.listing_id,
                          'status', a.status, 'grade', a.match_grade, 'plan', a.plan) ORDER BY a.venue_id)
                   FROM signal_venue_actions a WHERE a.signal_id = s.signal_id AND a.version = s.current_version), '[]') AS actions,
                (SELECT array_agg(l.report_id::text) FROM signal_paper_links l WHERE l.signal_id = s.signal_id AND l.user_id = ${uid}) AS my_reports
           FROM signals s JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
           JOIN propositions p ON p.proposition_id = s.proposition_id
           LEFT JOIN watchlist_items wi ON wi.proposition_id = s.proposition_id AND wi.user_id = ${uid}
           ${w.sql()}
          ORDER BY (${RANK}), s.state_changed_at DESC, s.signal_id
          LIMIT ${w.p(q.limit + 1)}`,
        w.params,
      );
      const page = rows.slice(0, q.limit);
      const items = [];
      for (const r of page) {
        const rights = await displayRights(ev, r.content, r.publication);
        const actions = [];
        for (const a of r.actions)
          actions.push({
            actionId: a.actionId,
            venueId: a.venueId,
            listingId: a.listingId,
            status: a.status,
            grade: a.grade,
            plan: publicPlan(a.plan, await rights.plan(a.venueId)),
          });
        items.push({
          signalId: r.signal_id,
          strategy: r.strategy,
          propositionId: r.proposition_id,
          title: r.title,
          category: r.category,
          outcomeId: r.outcome_id,
          state: r.state,
          version: r.current_version,
          stateChangedAt: r.state_changed_at,
          watched: r.watched,
          myReportIds: r.my_reports ?? [],
          /** Generation-time decision (historical provenance, not the current authorization). */
          publication: r.publication,
          currentRights: { display: rights.content, reasonCodes: rights.current.reasonCodes },
          ...publicContent(r.content, rights.content),
          actions,
        });
      }
      const last = page[page.length - 1];
      return {
        label: LABEL,
        asOf: at.toISOString(),
        killSwitchEngaged: await killSwitchEngaged(tx),
        items,
        nextCursor:
          rows.length > q.limit && last
            ? encodeCursor([last.rank, last.changed_us, last.signal_id], fh)
            : null,
      };
    });
  });

  app.get('/signals/:id', guard, async (req) => {
    const userId = authOf(req).user.id;
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const at = now();
    return withSnapshot(db, async (tx) => {
      const ev = new RightsEvaluator(tx, at);
      const { rows } = await tx.query(
        `SELECT s.signal_id, s.strategy, s.proposition_id, p.title, p.terms, s.outcome_id, s.state, s.current_version, s.created_at, s.state_changed_at,
                COALESCE(w.active, false) AS watched
           FROM signals s JOIN propositions p ON p.proposition_id = s.proposition_id
           LEFT JOIN watchlist_items w ON w.proposition_id = s.proposition_id AND w.user_id = $2
          WHERE s.signal_id = $1`,
        [id, userId],
      );
      const s = rows[0];
      if (!s) throw new AppError('NOT_FOUND', 404, 'Signal not found');
      const [versions, actions, events, links] = await sequential([
        () =>
          tx.query<{
            version: number;
            content: SignalVersionContent;
            content_hash: string;
            actionable: boolean;
            publication: PublicationDecision;
            created_at: Date;
          }>(
            `SELECT version, content, content_hash, actionable, publication, created_at FROM signal_versions WHERE signal_id = $1 ORDER BY version DESC`,
            [id],
          ),
        () =>
          tx.query<{
            action_id: string;
            version: number;
            venue_id: string;
            listing_id: string;
            status: string;
            match_grade: string;
            plan: SignalVenueActionPlan;
            plan_hash: string;
          }>(
            `SELECT action_id, version, venue_id, listing_id, status, match_grade, plan, plan_hash FROM signal_venue_actions WHERE signal_id = $1 ORDER BY version DESC, venue_id`,
            [id],
          ),
        () =>
          tx.query(
            `SELECT version, from_state, to_state, reason_codes, actor, occurred_at FROM signal_state_events WHERE signal_id = $1 ORDER BY id`,
            [id],
          ),
        // User-scoped: only the caller's own paper positions on this signal.
        () =>
          tx.query(
            `SELECT l.report_id, l.version, l.action_id, r.status, l.created_at FROM signal_paper_links l JOIN trade_reports r ON r.id = l.report_id
              WHERE l.signal_id = $1 AND l.user_id = $2 ORDER BY l.created_at`,
            [id, userId],
          ),
      ] as const);
      const rightsOf = new Map<number, Awaited<ReturnType<typeof displayRights>>>();
      const versionsOut = [];
      for (const v of versions.rows) {
        const rights = await displayRights(ev, v.content, v.publication);
        rightsOf.set(v.version, rights);
        versionsOut.push({
          version: v.version,
          contentHash: v.content_hash,
          actionable: v.actionable,
          publication: v.publication,
          currentRights: { display: rights.content, reasonCodes: rights.current.reasonCodes },
          createdAt: v.created_at,
          ...publicContent(v.content, rights.content),
        });
      }
      const actionsOut = [];
      for (const a of actions.rows)
        actionsOut.push({
          actionId: a.action_id,
          version: a.version,
          venueId: a.venue_id,
          listingId: a.listing_id,
          status: a.status,
          grade: a.match_grade,
          planHash: a.plan_hash,
          plan: publicPlan(a.plan, (await rightsOf.get(a.version)?.plan(a.venue_id)) ?? false),
        });
      return {
        label: LABEL,
        asOf: at.toISOString(),
        killSwitchEngaged: await killSwitchEngaged(tx),
        signal: s,
        latestVersion: s.current_version,
        versions: versionsOut,
        actions: actionsOut,
        events: events.rows,
        myPaper: links.rows,
      };
    });
  });

  app.post(
    '/signals/:id/actions/:actionId/paper-entry',
    { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id, actionId } = z.object({ id: z.uuid(), actionId: z.uuid() }).parse(req.params);
      const result = await signalPaper.enter(
        authOf(req).user.id,
        id,
        actionId,
        req.body ?? {},
        req.id,
      );
      return reply.status(result.replayed ? 200 : 201).send(result);
    },
  );

  // ---------------------------------------------------------------- watchlist
  app.get('/watchlist', guard, async (req) => {
    const q = PageQuery.parse(req.query);
    const fh = filterHash('watchlist', {});
    const after = decodeCursor(q.cursor, fh);
    const { rows } = await db.query<{
      proposition_id: string;
      title: string;
      category: string;
      observe_at: Date;
      observe_us: string;
      created_at: Date;
    }>(
      `SELECT w.proposition_id, p.title, p.category, p.observe_at, ${TS_US('p.observe_at')} AS observe_us, w.created_at FROM watchlist_items w
         JOIN propositions p ON p.proposition_id = w.proposition_id
        WHERE w.user_id = $1 AND w.active AND ($2::timestamptz IS NULL OR (p.observe_at, p.proposition_id) > ($2::timestamptz, $3))
        ORDER BY p.observe_at, p.proposition_id LIMIT $4`,
      [authOf(req).user.id, after?.[0] ?? null, after?.[1] ?? null, q.limit + 1],
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(({ observe_us: _u, ...r }) => r),
      nextCursor:
        rows.length > q.limit && last
          ? encodeCursor([last.observe_us, last.proposition_id], fh)
          : null,
    };
  });

  app.put('/watchlist/:propositionId', guard, async (req) => {
    const { propositionId } = z
      .object({ propositionId: z.string().min(1).max(200) })
      .parse(req.params);
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    const exists = await db.query(
      `SELECT 1 FROM propositions WHERE proposition_id = $1 AND mode = 'LIVE_SYNTHETIC'`,
      [propositionId],
    );
    if (!exists.rowCount) throw new AppError('NOT_FOUND', 404, 'Proposition not found');
    await db.query(
      `INSERT INTO watchlist_items (user_id, proposition_id, active) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, proposition_id) DO UPDATE SET active = EXCLUDED.active, updated_at = now()`,
      [authOf(req).user.id, propositionId, active],
    );
    return { propositionId, active };
  });

  // ---------------------------------------------------------------- alerts
  const Prefs = z
    .object({
      enabled: z.boolean(),
      entryTriggered: z.boolean(),
      exitTriggered: z.boolean(),
      invalidated: z.boolean(),
      expired: z.boolean(),
      browserPermission: z.enum(['default', 'granted', 'denied']),
      quietStartMinute: z.number().int().min(0).max(1439).nullable().default(null),
      quietEndMinute: z.number().int().min(0).max(1439).nullable().default(null),
    })
    .refine((p) => (p.quietStartMinute === null) === (p.quietEndMinute === null), {
      message: 'Provide both quiet-hours bounds or neither',
    });
  const prefsOf = async (q: Queryable, userId: string) => {
    const { rows } = await q.query(
      `SELECT enabled, entry_triggered, exit_triggered, invalidated, expired, browser_permission, quiet_start_minute, quiet_end_minute, updated_at
         FROM alert_preferences WHERE user_id = $1`,
      [userId],
    );
    const r = rows[0];
    // Default: alerts are OFF until the user opts in.
    return r
      ? {
          enabled: r.enabled,
          entryTriggered: r.entry_triggered,
          exitTriggered: r.exit_triggered,
          invalidated: r.invalidated,
          expired: r.expired,
          browserPermission: r.browser_permission,
          quietStartMinute: r.quiet_start_minute,
          quietEndMinute: r.quiet_end_minute,
          updatedAt: r.updated_at,
        }
      : {
          enabled: false,
          entryTriggered: true,
          exitTriggered: true,
          invalidated: true,
          expired: false,
          browserPermission: 'default',
          quietStartMinute: null,
          quietEndMinute: null,
          updatedAt: null,
        };
  };
  app.get('/alerts/preferences', guard, async (req) => prefsOf(db, authOf(req).user.id));
  app.put('/alerts/preferences', guard, async (req) => {
    const userId = authOf(req).user.id;
    const p = Prefs.parse(req.body);
    await db.query(
      `INSERT INTO alert_preferences (user_id, enabled, entry_triggered, exit_triggered, invalidated, expired, browser_permission, quiet_start_minute, quiet_end_minute)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id) DO UPDATE SET enabled = EXCLUDED.enabled, entry_triggered = EXCLUDED.entry_triggered,
         exit_triggered = EXCLUDED.exit_triggered, invalidated = EXCLUDED.invalidated, expired = EXCLUDED.expired,
         browser_permission = EXCLUDED.browser_permission, quiet_start_minute = EXCLUDED.quiet_start_minute,
         quiet_end_minute = EXCLUDED.quiet_end_minute, updated_at = now()`,
      [
        userId,
        p.enabled,
        p.entryTriggered,
        p.exitTriggered,
        p.invalidated,
        p.expired,
        p.browserPermission,
        p.quietStartMinute,
        p.quietEndMinute,
      ],
    );
    return prefsOf(db, userId);
  });

  const AlertQuery = PageQuery.extend({ unread: z.enum(['true', 'false']).default('false') });
  app.get('/alerts', guard, async (req) => {
    const userId = authOf(req).user.id;
    const q = AlertQuery.parse(req.query);
    const fh = filterHash('alerts', { unread: q.unread });
    const after = decodeCursor(q.cursor, fh);
    const at = now();
    const { rows } = await db.query<{
      id: string;
      signal_id: string;
      version: number;
      kind: string;
      title: string;
      body: string;
      expires_at: Date;
      created_at: Date;
      created_us: string;
      read_at: Date | null;
      status: string;
      browser_status: string;
      link_path: string;
      latest_version: number;
    }>(
      `SELECT a.id, a.signal_id, a.version, a.kind, a.title, a.body, a.expires_at, a.created_at, ${TS_US('a.created_at')} AS created_us,
              a.read_at, a.status, a.browser_status, a.link_path, s.current_version AS latest_version
         FROM alerts a JOIN signals s ON s.signal_id = a.signal_id
        WHERE a.user_id = $1 AND ($2 = false OR a.read_at IS NULL)
          AND ($3::timestamptz IS NULL OR (a.created_at, a.id) < ($3::timestamptz, $4::uuid))
        ORDER BY a.created_at DESC, a.id DESC LIMIT $5`,
      [userId, q.unread === 'true', after?.[0] ?? null, after?.[1] ?? null, q.limit + 1],
    );
    const { rows: c } = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM alerts WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      unreadCount: Number(c[0]?.n ?? 0),
      items: page.map(({ created_us: _u, ...a }) => ({
        ...a,
        expired: a.expires_at.getTime() <= at.getTime(),
        superseded: a.latest_version > a.version,
      })),
      nextCursor:
        rows.length > q.limit && last ? encodeCursor([last.created_us, last.id], fh) : null,
    };
  });

  app.post('/alerts/:id/read', guard, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { rowCount } = await db.query(
      `UPDATE alerts SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2`,
      [id, authOf(req).user.id],
    );
    // Another user's alert is indistinguishable from a missing one.
    if (!rowCount) throw new AppError('NOT_FOUND', 404, 'Alert not found');
    return { id, read: true };
  });

  // Browser channel, step 1: the client sends the permission it read just now; the server re-checks
  // expiry, opt-out, quiet hours, supersession and current rights, and lets exactly one client invoke.
  app.post('/alerts/:id/browser-attempt', guard, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { permission } = z.object({ permission: z.enum(BROWSER_PERMISSIONS) }).parse(req.body);
    const r = await claimBrowserAttempt(db, authOf(req).user.id, id, permission, now());
    if (!r) throw new AppError('NOT_FOUND', 404, 'Alert not found');
    return { id, ...r };
  });
  // Step 2: the claiming client reports what the Notification API did (API_INVOKED is not "seen").
  app.post('/alerts/:id/browser-status', guard, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { status } = z.object({ status: z.enum(BROWSER_OUTCOMES) }).parse(req.body);
    const userId = authOf(req).user.id;
    const owned = await db.query(`SELECT 1 FROM alerts WHERE id = $1 AND user_id = $2`, [
      id,
      userId,
    ]);
    if (!owned.rowCount) throw new AppError('NOT_FOUND', 404, 'Alert not found');
    return { id, recorded: await recordBrowserOutcome(db, userId, id, status) };
  });

  // ---------------------------------------------------------------- performance
  const PerfQuery = z.object({
    segment: z.enum(Object.keys(SEGMENTS) as [Segment, ...Segment[]]).default('strategy'),
  });
  app.get('/performance', guard, async (req) => {
    const userId = authOf(req).user.id;
    const { segment } = PerfQuery.parse(req.query);
    return withSnapshot(db, async (tx) => {
      const forecasting = await performance(tx as unknown as Db, userId);
      const paperExecution = await paperExecutionReport(tx, userId);
      return {
        ...forecasting,
        evaluation: await evaluationReport(tx, segment),
        paperExecution,
        executionModels: describeExecutionModels(
          paperExecution.filter((c) => c.filled > 0).map((c) => c.executionModel),
        ),
      };
    });
  });
}
