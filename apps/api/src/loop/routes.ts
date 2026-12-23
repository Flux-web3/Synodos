import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/pool';
import { authOf, requireAuth } from '../http/security';
import { PageQuery } from '../intel/cursor';
import { AnalyticsQuery, forecastAnalytics } from './analytics';
import type { ForecastService } from './forecasts';
import { resolutionHistory } from './resolution';

/**
 * Paper-loop routes (Build 6). Every forecast and analytics query is scoped to the authenticated user;
 * another user's forecast is indistinguishable from a missing one (404).
 */
export function registerLoopRoutes(app: FastifyInstance, db: Db, forecasts: ForecastService): void {
  const guard = { preHandler: requireAuth };

  app.post('/forecasts', guard, async (req, reply) => {
    const out = await forecasts.create(authOf(req).user.id, req.body, req.id);
    return reply.status(out.replayed ? 200 : 201).send(out);
  });

  app.get('/forecasts', guard, async (req) => {
    const q = PageQuery.extend({ marketId: z.string().min(1).max(200).optional() }).parse(
      req.query,
    );
    return forecasts.list(authOf(req).user.id, q);
  });

  app.get('/forecasts/:id', guard, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return forecasts.get(authOf(req).user.id, id);
  });

  app.get('/analytics/forecasts', guard, async (req) =>
    forecastAnalytics(db, authOf(req).user.id, AnalyticsQuery.parse(req.query)),
  );

  /** Market-level SYNTHETIC resolution chain (not user data: identical for every signed-in user). */
  app.get('/markets/:marketId/resolution', guard, async (req) => {
    const { marketId } = z.object({ marketId: z.string().min(1).max(200) }).parse(req.params);
    const events = await resolutionHistory(db, marketId);
    const head = events[events.length - 1] ?? null;
    const view = (e: (typeof events)[number]) => ({
      eventId: e.event_id,
      status: e.status,
      outcomeId: e.outcome_id,
      source: e.source,
      dataClass: e.data_class,
      evidenceRef: e.evidence_ref,
      supersedesEventId: e.supersedes_event_id,
      resolvedAt: e.resolved_at.toISOString(),
      recordedAt: e.recorded_at.toISOString(),
    });
    return {
      marketId,
      label: 'SIMULATED OUTCOMES',
      effective: head ? view(head) : null,
      history: events.map(view),
    };
  });
}
