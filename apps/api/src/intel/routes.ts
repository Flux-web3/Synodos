import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  assessObservationQuality,
  evaluateSourceRights,
  type PublicationDecision,
  type SignalVenueActionPlan,
  type SignalVersionContent,
} from '@synodos/domain';
import type { Db } from '../db/pool';
import { AppError } from '../errors';
import { authOf, requireAuth } from '../http/security';
import { loadBars, loadSourcePolicy, syntheticObservationSource } from './catalog';
import { killSwitchEngaged, OBSERVATION_MAX_AGE_MS } from './engine';
import { jobStats } from './jobs';
import { performance } from './settlement';
import type { SignalPaperService } from './signalPaper';

const LABEL = 'SYNTHETIC / PAPER' as const;

/** Customer-facing view of a version: nothing derived is shown when display rights are not granted. */
function publicContent(content: SignalVersionContent, pub: PublicationDecision) {
  if (pub.publishable) return { withheld: false, content };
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

function publicPlan(plan: SignalVenueActionPlan, pub: PublicationDecision) {
  if (pub.publishable) return plan;
  return {
    listing: plan.listing,
    status: plan.status,
    reasonCodes: plan.reasonCodes,
    match: plan.match,
    withheld: true,
  };
}

export function registerIntelRoutes(
  app: FastifyInstance,
  db: Db,
  signalPaper: SignalPaperService,
  now: () => Date,
): void {
  const guard = { preHandler: requireAuth };

  app.get('/intel/status', guard, async () => ({
    label: LABEL,
    killSwitchEngaged: await killSwitchEngaged(db),
    jobs: await jobStats(db),
    liveTrading: false,
  }));

  app.get('/intel/instruments', guard, async () => {
    const at = now();
    const items = [];
    for (const inst of syntheticObservationSource.instruments) {
      const policy = await loadSourcePolicy(db, inst.sourceId);
      const display = evaluateSourceRights(policy, 'CUSTOMER_DISPLAY', at);
      const bars =
        display.outcome === 'ALLOW' ? await loadBars(db, inst.instrumentId, at, 288) : [];
      const quality = assessObservationQuality(bars, { now: at, maxAgeMs: OBSERVATION_MAX_AGE_MS });
      const last = bars[bars.length - 1];
      items.push({
        instrument: inst,
        rights: {
          status: policy?.status ?? 'UNKNOWN',
          display: display.outcome,
          reasonCodes: display.reasonCodes,
        },
        quality: {
          state: quality.state,
          issues: quality.issues.map((i) => i.code),
          latestAgeMs: quality.latestAgeMs,
          barCount: quality.barCount,
        },
        latest: last ? { observedAt: last.observedAt, close: last.close, units: last.units } : null,
      });
    }
    return { label: LABEL, items };
  });

  app.get('/intel/instruments/:id/observations', guard, async (req) => {
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(req.params);
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(96) })
      .parse(req.query);
    const inst = syntheticObservationSource.instruments.find((i) => i.instrumentId === id);
    if (!inst) throw new AppError('NOT_FOUND', 404, 'Instrument not found');
    const at = now();
    const display = evaluateSourceRights(
      await loadSourcePolicy(db, inst.sourceId),
      'CUSTOMER_DISPLAY',
      at,
    );
    if (display.outcome !== 'ALLOW')
      throw new AppError('FORBIDDEN', 403, 'Display of this source is not permitted', {
        reasonCodes: display.reasonCodes,
      });
    return { label: LABEL, instrument: inst, observations: await loadBars(db, id, at, limit) };
  });

  app.get('/propositions', guard, async (req) => {
    const userId = authOf(req).user.id;
    const { rows } = await db.query(
      `SELECT p.proposition_id, p.title, p.category, p.terms, p.observe_at,
              COALESCE(w.active, false) AS watched,
              r.outcome AS resolution,
              COALESCE(json_agg(json_build_object('listingId', l.listing_id, 'venueId', l.venue_id, 'marketId', l.market_id,
                'wording', l.wording, 'grade', m.grade, 'actionable', m.actionable, 'reasons', m.result->'reasons',
                'differences', m.result->'differences')) FILTER (WHERE l.listing_id IS NOT NULL), '[]') AS listings
         FROM propositions p
         LEFT JOIN watchlist_items w ON w.proposition_id = p.proposition_id AND w.user_id = $1
         LEFT JOIN proposition_resolutions r ON r.proposition_id = p.proposition_id
         LEFT JOIN venue_listings l ON l.proposition_id = p.proposition_id
         LEFT JOIN LATERAL (SELECT grade, actionable, result FROM contract_matches cm WHERE cm.listing_id = l.listing_id ORDER BY id DESC LIMIT 1) m ON true
        WHERE p.mode = 'LIVE_SYNTHETIC'
        GROUP BY p.proposition_id, w.active, r.outcome ORDER BY p.observe_at, p.proposition_id`,
      [userId],
    );
    return { label: LABEL, items: rows };
  });

  const ListQuery = z.object({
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
    live: z.enum(['true', 'false']).default('true'),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  });

  app.get('/signals', guard, async (req) => {
    const userId = authOf(req).user.id;
    const q = ListQuery.parse(req.query);
    const { rows } = await db.query<{
      signal_id: string;
      strategy: string;
      proposition_id: string;
      title: string;
      outcome_id: string;
      state: string;
      current_version: number;
      state_changed_at: Date;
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
      `SELECT s.signal_id, s.strategy, s.proposition_id, p.title, s.outcome_id, s.state, s.current_version, s.state_changed_at,
              v.content, v.publication, COALESCE(w.active, false) AS watched,
              COALESCE((SELECT json_agg(json_build_object('actionId', a.action_id, 'venueId', a.venue_id, 'listingId', a.listing_id,
                        'status', a.status, 'grade', a.match_grade, 'plan', a.plan) ORDER BY a.venue_id)
                 FROM signal_venue_actions a WHERE a.signal_id = s.signal_id AND a.version = s.current_version), '[]') AS actions,
              (SELECT array_agg(l.report_id::text) FROM signal_paper_links l WHERE l.signal_id = s.signal_id AND l.user_id = $1) AS my_reports
         FROM signals s JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
         JOIN propositions p ON p.proposition_id = s.proposition_id
         LEFT JOIN watchlist_items w ON w.proposition_id = s.proposition_id AND w.user_id = $1
        WHERE ($2::text IS NULL OR s.state = $2) AND ($3::text IS NULL OR s.strategy = $3)
          AND ($4 = false OR s.state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED', 'NO_TRADE'))
          AND ($4 = false OR (v.content->>'expiresAt')::timestamptz > $5)
        ORDER BY CASE s.state WHEN 'ENTRY_TRIGGERED' THEN 0 WHEN 'EXIT_TRIGGERED' THEN 1 WHEN 'WATCH' THEN 2 ELSE 3 END,
                 s.state_changed_at DESC
        LIMIT $6`,
      [
        userId,
        q.state ?? null,
        q.strategy ?? null,
        q.live === 'true',
        now().toISOString(),
        q.limit,
      ],
    );
    return {
      label: LABEL,
      killSwitchEngaged: await killSwitchEngaged(db),
      items: rows.map((r) => ({
        signalId: r.signal_id,
        strategy: r.strategy,
        propositionId: r.proposition_id,
        title: r.title,
        outcomeId: r.outcome_id,
        state: r.state,
        version: r.current_version,
        stateChangedAt: r.state_changed_at,
        watched: r.watched,
        myReportIds: r.my_reports ?? [],
        publication: r.publication,
        ...publicContent(r.content, r.publication),
        actions: r.actions.map((a) => ({
          actionId: a.actionId,
          venueId: a.venueId,
          listingId: a.listingId,
          status: a.status,
          grade: a.grade,
          plan: publicPlan(a.plan, r.publication),
        })),
      })),
    };
  });

  app.get('/signals/:id', guard, async (req) => {
    const userId = authOf(req).user.id;
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { rows } = await db.query(
      `SELECT s.signal_id, s.strategy, s.proposition_id, p.title, p.terms, s.outcome_id, s.state, s.current_version, s.created_at, s.state_changed_at,
              COALESCE(w.active, false) AS watched
         FROM signals s JOIN propositions p ON p.proposition_id = s.proposition_id
         LEFT JOIN watchlist_items w ON w.proposition_id = s.proposition_id AND w.user_id = $2
        WHERE s.signal_id = $1`,
      [id, userId],
    );
    const s = rows[0];
    if (!s) throw new AppError('NOT_FOUND', 404, 'Signal not found');
    const [versions, actions, events, links] = await Promise.all([
      db.query<{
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
      db.query<{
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
      db.query(
        `SELECT version, from_state, to_state, reason_codes, actor, occurred_at FROM signal_state_events WHERE signal_id = $1 ORDER BY id`,
        [id],
      ),
      // User-scoped: only the caller's own paper positions on this signal.
      db.query(
        `SELECT l.report_id, l.version, l.action_id, r.status, l.created_at FROM signal_paper_links l JOIN trade_reports r ON r.id = l.report_id
          WHERE l.signal_id = $1 AND l.user_id = $2 ORDER BY l.created_at`,
        [id, userId],
      ),
    ]);
    const pubOf = new Map(versions.rows.map((v) => [v.version, v.publication]));
    return {
      label: LABEL,
      killSwitchEngaged: await killSwitchEngaged(db),
      signal: s,
      versions: versions.rows.map((v) => ({
        version: v.version,
        contentHash: v.content_hash,
        actionable: v.actionable,
        publication: v.publication,
        createdAt: v.created_at,
        ...publicContent(v.content, v.publication),
      })),
      actions: actions.rows.map((a) => ({
        actionId: a.action_id,
        version: a.version,
        venueId: a.venue_id,
        listingId: a.listing_id,
        status: a.status,
        grade: a.match_grade,
        planHash: a.plan_hash,
        plan: publicPlan(a.plan, pubOf.get(a.version)!),
      })),
      events: events.rows,
      myPaper: links.rows,
    };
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

  app.get('/watchlist', guard, async (req) => {
    const { rows } = await db.query(
      `SELECT w.proposition_id, p.title, p.observe_at, w.created_at, w.updated_at FROM watchlist_items w
         JOIN propositions p ON p.proposition_id = w.proposition_id WHERE w.user_id = $1 AND w.active ORDER BY p.observe_at`,
      [authOf(req).user.id],
    );
    return { items: rows };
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

  const Prefs = z.object({
    enabled: z.boolean(),
    entryTriggered: z.boolean(),
    exitTriggered: z.boolean(),
    invalidated: z.boolean(),
    expired: z.boolean(),
    browserPermission: z.enum(['default', 'granted', 'denied']),
  });
  const prefsOf = async (userId: string) => {
    const { rows } = await db.query(
      `SELECT enabled, entry_triggered, exit_triggered, invalidated, expired, browser_permission, updated_at FROM alert_preferences WHERE user_id = $1`,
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
          updatedAt: r.updated_at,
        }
      : {
          enabled: false,
          entryTriggered: true,
          exitTriggered: true,
          invalidated: true,
          expired: false,
          browserPermission: 'default',
          updatedAt: null,
        };
  };
  app.get('/alerts/preferences', guard, async (req) => prefsOf(authOf(req).user.id));
  app.put('/alerts/preferences', guard, async (req) => {
    const userId = authOf(req).user.id;
    const p = Prefs.parse(req.body);
    await db.query(
      `INSERT INTO alert_preferences (user_id, enabled, entry_triggered, exit_triggered, invalidated, expired, browser_permission)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id) DO UPDATE SET enabled = EXCLUDED.enabled, entry_triggered = EXCLUDED.entry_triggered,
         exit_triggered = EXCLUDED.exit_triggered, invalidated = EXCLUDED.invalidated, expired = EXCLUDED.expired,
         browser_permission = EXCLUDED.browser_permission, updated_at = now()`,
      [
        userId,
        p.enabled,
        p.entryTriggered,
        p.exitTriggered,
        p.invalidated,
        p.expired,
        p.browserPermission,
      ],
    );
    return prefsOf(userId);
  });

  app.get('/alerts', guard, async (req) => {
    const { unread } = z
      .object({ unread: z.enum(['true', 'false']).default('false') })
      .parse(req.query);
    const { rows } = await db.query(
      `SELECT id, signal_id, version, kind, title, body, expires_at, created_at, read_at FROM alerts
        WHERE user_id = $1 AND ($2 = false OR read_at IS NULL) ORDER BY created_at DESC LIMIT 100`,
      [authOf(req).user.id, unread === 'true'],
    );
    const { rows: c } = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM alerts WHERE user_id = $1 AND read_at IS NULL`,
      [authOf(req).user.id],
    );
    return { unreadCount: Number(c[0]?.n ?? 0), items: rows };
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

  app.get('/performance', guard, async (req) => performance(db, authOf(req).user.id));
}
