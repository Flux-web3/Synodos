import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf, requireAuth } from '../http/security';
import type { Db } from '../db/pool';
import { reconciled } from '../portfolio/reconciled';
import {
  HistoryFilter,
  readHistoryFacets,
  readHistoryPage,
  VERSION_NEEDS_STRATEGY,
  versionNeedsStrategy,
} from './history';
import { readDecision, readDecisions } from './decisions';
import type { ReportService } from './service';

const ListQuery = HistoryFilter.extend({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(512).optional(),
  /** For existing callers. New ones use the cursor, which neither repeats nor skips a report. */
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  facets: z.enum(['true', 'false']).optional(),
})
  // An unknown or misspelled filter must not silently show everything.
  .strict()
  .refine(versionNeedsStrategy, VERSION_NEEDS_STRATEGY)
  .refine((q) => !(q.cursor && q.offset), {
    path: ['offset'],
    message: 'use either cursor or offset',
  });
const ExportQuery = HistoryFilter.strict().refine(versionNeedsStrategy, VERSION_NEEDS_STRATEGY);
const DecisionQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(512).optional(),
});
const IdParam = z.object({ reportId: z.uuid() });

export function registerReportRoutes(
  app: FastifyInstance,
  svc: ReportService,
  db: Db,
  now: () => Date,
): void {
  const guard = { preHandler: requireAuth };
  app.get('/reports', guard, async (req) => {
    const userId = authOf(req).user.id;
    const { limit, offset, cursor, facets, ...filter } = ListQuery.parse(req.query);
    const page = await reconciled(req.log, { userId }, () =>
      readHistoryPage(db, userId, filter, { limit, offset, cursor }),
    );
    return {
      ...page,
      ...(facets === 'true' && { facets: await readHistoryFacets(db, userId) }),
    };
  });
  app.get('/decisions', guard, async (req) =>
    readDecisions(db, authOf(req).user.id, DecisionQuery.parse(req.query)),
  );
  app.get('/decisions/:decisionId', guard, async (req) => {
    const { decisionId } = z.object({ decisionId: z.uuid() }).parse(req.params);
    return readDecision(db, authOf(req).user.id, decisionId, now());
  });
  app.get('/reports/export.csv', guard, async (req, reply) => {
    const userId = authOf(req).user.id;
    const filter = ExportQuery.parse(req.query);
    const { csv, rows, snapshotAt } = await reconciled(req.log, { userId }, () =>
      svc.exportHistoryCsv(userId, filter),
    );
    return reply
      .header('x-synodos-export-rows', String(rows))
      .header('x-synodos-export-snapshot-at', snapshotAt)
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
