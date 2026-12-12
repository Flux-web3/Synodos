import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import { AppError } from '../errors';
import type { Db } from '../db/pool';
import { opsStatus } from '../intel/ops';
import { processVIESurge, VIESurgeAttributionError } from '../intel/vieSurgeAttribution';
import type { PipelineTrigger } from '../intel/pipeline';
import type { ReconcileTrigger } from '../runtime';

function digest(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

/**
 * Scheduled-work trigger for hosts without a long-running process (serverless): a platform scheduler
 * (Vercel Cron, Supabase pg_cron + pg_net, or an operator) calls this to sweep stale paper orders during
 * idle periods. It exists only when CRON_SECRET is configured, requires `Authorization: Bearer <secret>`
 * (compared in constant time) and returns counts only.
 */
export function registerInternalRoutes(
  app: FastifyInstance,
  config: AppConfig,
  reconcile: ReconcileTrigger,
  intel?: PipelineTrigger,
  db?: Db,
): void {
  if (!config.CRON_SECRET) return;
  const expected = digest(`Bearer ${config.CRON_SECRET}`);
  const authorized = (req: FastifyRequest) =>
    timingSafeEqual(digest(String(req.headers.authorization ?? '')), expected);

  const handler = async (req: FastifyRequest) => {
    if (!authorized(req)) throw new AppError('UNAUTHENTICATED', 401, 'Not authorized');
    const r = await reconcile.runNow();
    if (!r) throw new AppError('INTERNAL', 500, 'Reconciliation failed');
    return {
      expired: r.expired.length,
      failed: r.failed.length,
      leftForManualReview: r.leftForManualReview.length,
    };
  };
  const opts = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  // Vercel Cron Jobs call with GET; Schedules and pg_net use POST. Both are authenticated identically.
  app.get('/internal/reconcile', opts, handler);
  app.post('/internal/reconcile', opts, handler);

  if (!intel || !db) return;

  // Internal VIE-compatible handoff. It is registered only when CRON_SECRET is configured.
  app.post('/internal/vie/surges', opts, async (req: FastifyRequest) => {
    if (!authorized(req)) throw new AppError('UNAUTHENTICATED', 401, 'Not authorized');
    try {
      return await processVIESurge(db, req.body);
    } catch (error) {
      if (!(error instanceof VIESurgeAttributionError)) throw error;
      const notFound = ['VERIFIED_CROSSWALK_NOT_FOUND', 'SURGE_MARKET_EVIDENCE_MISSING'].includes(
        error.code,
      );
      const forbidden = [
        'MARKET_RIGHTS_MISSING',
        'MARKET_RIGHTS_BLOCKED',
        'MARKET_RIGHTS_CHANGED',
        'EVENT_RIGHTS_CHANGED',
      ].includes(error.code);
      const invalid = ['INVALID_CLOCK', 'FUTURE_SURGE_TIME'].includes(error.code);
      const code = forbidden
        ? 'DATA_RIGHTS_DENIED'
        : notFound
          ? 'NOT_FOUND'
          : invalid
            ? 'VALIDATION_FAILED'
            : 'CONFLICT';
      throw new AppError(
        code,
        forbidden ? 403 : notFound ? 404 : invalid ? 400 : 409,
        error.message,
      );
    }
  });

  // Signal pipeline backstop for idle periods (same authentication); returns job counts only.
  const pipeline = async (req: FastifyRequest) => {
    if (!authorized(req)) throw new AppError('UNAUTHENTICATED', 401, 'Not authorized');
    const r = await intel.runNow();
    if (!r) throw new AppError('INTERNAL', 500, 'Pipeline run failed');
    return r;
  };
  app.get('/internal/pipeline', opts, pipeline);
  app.post('/internal/pipeline', opts, pipeline);

  // Operator metrics (counts, ages, durations, error categories only). Same bearer secret; never exposed
  // to ordinary users (the user-facing /intel/status carries no queue information).
  app.get('/internal/ops/status', opts, async (req: FastifyRequest) => {
    if (!authorized(req)) throw new AppError('UNAUTHENTICATED', 401, 'Not authorized');
    return opsStatus(db!);
  });
}
