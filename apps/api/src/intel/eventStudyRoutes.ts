import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/pool';
import { AppError } from '../errors';
import { authOf, requireAuth } from '../http/security';
import { EventStudyExecutionError, executeEventStudy } from './eventStudyExecution';

const Body = z
  .object({
    eventId: z.string().uuid(),
    eventVersion: z.number().int().positive().max(2_147_483_647), // the integer of the database
    crosswalkId: z.string().uuid(),
    timeframeSec: z.number().int().min(60).max(86_400),
    preBars: z.number().int().min(3).max(500),
    postBars: z.number().int().min(3).max(500),
    anchorBasis: z.enum(['EVENT_OCCURRED', 'FIRST_PUBLISHED', 'FIRST_SEEN']),
  })
  .strict();

const NOT_FOUND_CODES = new Set([
  'EVENT_VERSION_NOT_FOUND',
  'CROSSWALK_UNVERIFIED',
  'CROSSWALK_RETIRED',
  'EVENT_SOURCE_MISSING',
  'EVENT_ASSET_LINK_MISSING',
  'ANCHOR_UNAVAILABLE',
]);
const FORBIDDEN_CODES = new Set([
  'MARKET_RIGHTS_MISSING',
  'MARKET_RIGHTS_AMBIGUOUS',
  'MARKET_RIGHTS_MALFORMED',
  'MARKET_RIGHTS_BLOCKED',
  'MARKET_RIGHTS_ROW_MISMATCH',
  'EVENT_RIGHTS_BLOCKED',
  'EVENT_SOURCE_DISABLED',
]);
const INVALID_CODES = new Set([
  'INVALID_CLOCK',
  'INVALID_ID',
  'INVALID_WINDOW',
  'FUTURE_ANCHOR',
  'EVENT_ANCHOR_PRECISION_UNSUPPORTED',
]);

export function registerEventStudyRoutes(app: FastifyInstance, db: Db, now: () => Date): void {
  app.post(
    '/fundamental/event-studies',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
    },
    async (req) => {
      const userId = authOf(req).user.id;
      if (!userId) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');

      const body = Body.parse(req.body);
      try {
        return await executeEventStudy(db, body, now());
      } catch (error) {
        if (!(error instanceof EventStudyExecutionError)) throw error;

        const notFound = NOT_FOUND_CODES.has(error.code);
        const forbidden = FORBIDDEN_CODES.has(error.code);
        const invalid = INVALID_CODES.has(error.code);
        const code = forbidden
          ? 'DATA_RIGHTS_DENIED'
          : notFound
            ? 'NOT_FOUND'
            : invalid
              ? 'VALIDATION_FAILED'
              : 'CONFLICT';
        const status = forbidden ? 403 : notFound ? 404 : invalid ? 400 : 409;
        throw new AppError(code, status, error.message);
      }
    },
  );
}
