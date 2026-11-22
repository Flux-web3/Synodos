import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf, requireAuth } from '../http/security';
import type { ReportService } from './service';

const ListQuery = z.object({
  status: z.string().max(40).optional(),
  engine: z.enum(['PROBABILITY', 'SCALP']).optional(),
  tradeType: z.string().max(60).optional(),
  marketId: z.string().max(200).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
const IdParam = z.object({ reportId: z.uuid() });

export function registerReportRoutes(app: FastifyInstance, svc: ReportService): void {
  const guard = { preHandler: requireAuth };
  app.get('/reports', guard, async (req) => ({
    items: await svc.list(authOf(req).user.id, ListQuery.parse(req.query)),
  }));
  app.get('/decisions', guard, async (req) => {
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(req.query);
    return { items: await svc.decisions(authOf(req).user.id, limit) };
  });
  app.get('/reports/export.csv', guard, async (req, reply) => {
    const csv = await svc.exportHistoryCsv(authOf(req).user.id);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="synodos-paper-trade-history.csv"')
      .send(csv);
  });
  app.get('/reports/:reportId', guard, async (req) =>
    svc.get(authOf(req).user.id, IdParam.parse(req.params).reportId),
  );
  app.get('/reports/:reportId/export.json', guard, async (req, reply) => {
    const { reportId } = IdParam.parse(req.params);
    const body = await svc.exportJson(authOf(req).user.id, reportId);
    return reply
      .header('content-disposition', `attachment; filename="synodos-report-${reportId}.json"`)
      .send(body);
  });
  app.get('/reports/:reportId/export.csv', guard, async (req, reply) => {
    const { reportId } = IdParam.parse(req.params);
    const csv = await svc.exportCsv(authOf(req).user.id, reportId);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="synodos-report-${reportId}.csv"`)
      .send(csv);
  });
}
