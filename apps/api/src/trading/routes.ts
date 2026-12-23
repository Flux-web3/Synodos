import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PaperExitRequest, PaperPreviewRequest } from '@synodos/domain';
import { authOf, requireAuth } from '../http/security';
import type { PaperTradingService, TradeResult } from './paperService';

/** 200 replay · 201 executed · 202 durably queued (the worker executes it; poll the report). */
const statusFor = (r: TradeResult) => (r.replayed ? 200 : r.execution === 'QUEUED' ? 202 : 201);

export function registerTradingRoutes(app: FastifyInstance, svc: PaperTradingService): void {
  const guard = { preHandler: requireAuth };
  app.post('/paper/preview', guard, async (req) =>
    svc.preview(authOf(req).user.id, PaperPreviewRequest.parse(req.body)),
  );
  app.post('/paper/entries', guard, async (req, reply) => {
    const result = await svc.enter(authOf(req).user.id, req.body, req.id);
    return reply.status(statusFor(result)).send(result);
  });
  app.post('/paper/reports/:reportId/exit', guard, async (req, reply) => {
    const { reportId } = z.object({ reportId: z.uuid() }).parse(req.params);
    const result = await svc.exit(
      authOf(req).user.id,
      reportId,
      PaperExitRequest.parse(req.body),
      req.id,
    );
    return reply.status(statusFor(result)).send(result);
  });
}
