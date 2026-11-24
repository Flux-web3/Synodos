import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import { AppError } from '../errors';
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

  if (!intel) return;
  // Signal pipeline backstop for idle periods (same authentication); returns job counts only.
  const pipeline = async (req: FastifyRequest) => {
    if (!authorized(req)) throw new AppError('UNAUTHENTICATED', 401, 'Not authorized');
    const r = await intel.runNow();
    if (!r) throw new AppError('INTERNAL', 500, 'Pipeline run failed');
    return r;
  };
  app.get('/internal/pipeline', opts, pipeline);
  app.post('/internal/pipeline', opts, pipeline);
}
