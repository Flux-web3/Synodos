import type { FastifyBaseLogger } from 'fastify';
import type { MarketDataProvider } from '@synodos/venues';
import type { AppConfig } from '../config';
import type { Db } from '../db/pool';
import type { PaperTradingService } from '../trading/paperService';
import { syncIntelCatalog } from './catalog';
import { schedulePipeline, type JobHandlers, type WorkerResult } from './jobs';
import { KeyedLimiter } from './limit';
import { processingHandlers, type ProcessingConfig } from './processing';
import type { FundamentalEventAdapter } from './eventIngestion';
import type { IntelUniverse } from './universe';
import { drainInline } from './worker';

export interface PipelineDeps {
  db: Db;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
  trading: PaperTradingService;
  intervalMs: number;
  log: Pick<FastifyBaseLogger, 'warn' | 'error' | 'info'>;
  universe: IntelUniverse;
  mode: 'inline' | 'worker' | 'off';
  fundamentalEventAdapters?: readonly FundamentalEventAdapter[];
  cfg: ProcessingConfig & {
    concurrency: number;
    batchSize: number;
    perQueueRunning: number;
    evalIntervalMs: number;
    venueConcurrency: number;
    providerConcurrency: number;
    leaseMs: number;
  };
}

/** Pipeline settings from validated configuration (bounds documented in config.ts). */
export function pipelineConfig(c: AppConfig): PipelineDeps['cfg'] {
  return {
    catalogPageSize: c.INTEL_CATALOG_PAGE_SIZE,
    evalPageSize: c.INTEL_EVAL_PAGE_SIZE,
    maxQueuedEvaluations: c.INTEL_MAX_QUEUED_EVALUATIONS,
    jobRetentionHours: c.JOB_RETENTION_HOURS,
    concurrency: c.WORKER_CONCURRENCY,
    batchSize: c.WORKER_BATCH_SIZE,
    perQueueRunning: c.WORKER_QUEUE_RUNNING_CAP,
    evalIntervalMs: c.INTEL_EVAL_INTERVAL_MS,
    venueConcurrency: c.VENUE_CONCURRENCY,
    providerConcurrency: c.PROVIDER_GLOBAL_CONCURRENCY,
    leaseMs: c.WORKER_LEASE_MS,
  };
}

export function pipelineHandlers(d: PipelineDeps): JobHandlers {
  return processingHandlers({
    ...d,
    limiter: new KeyedLimiter(d.cfg.venueConcurrency, d.cfg.providerConcurrency),
  });
}

/**
 * Pipeline trigger. `inline` mode drains the durable job queue in this process (server timer, throttled
 * serverless requests, /internal/pipeline backstop). `worker` mode only schedules: a dedicated worker
 * process (src/worker.ts) does the work. Work is durable in `jobs`, so several processes are safe.
 */
export function createPipelineTrigger(d: PipelineDeps) {
  const handlers = pipelineHandlers(d);
  let inFlight: Promise<WorkerResult | null> | null = null;
  let lastStartedAt = Number.NEGATIVE_INFINITY;
  const schedule = { evalIntervalMs: d.cfg.evalIntervalMs };

  async function tick(): Promise<WorkerResult> {
    if (d.mode !== 'inline') {
      if (d.mode === 'worker') await schedulePipeline(d.db, d.now(), schedule);
      return { claimed: 0, succeeded: 0, failed: 0 };
    }
    const total = await drainInline(d.db, handlers, d.now, {
      concurrency: d.cfg.concurrency,
      batchSize: d.cfg.batchSize,
      perQueueRunning: d.cfg.perQueueRunning,
      maxBatches: 500,
      schedule,
      leaseMs: d.cfg.leaseMs,
    });
    if (total.failed)
      d.log.warn({ pipeline: total }, 'pipeline jobs failed (will retry with backoff)');
    return total;
  }

  function runNow(): Promise<WorkerResult | null> {
    if (inFlight) return inFlight;
    lastStartedAt = d.now().getTime();
    inFlight = tick()
      .catch((err: unknown) => {
        d.log.error({ err }, 'signal pipeline tick failed');
        return null;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  async function maybeRun(): Promise<void> {
    if (d.intervalMs <= 0 || d.mode === 'off') return;
    if (inFlight) return void (await inFlight);
    if (d.now().getTime() - lastStartedAt < d.intervalMs) return;
    await runNow();
  }

  return {
    runNow,
    maybeRun,
    handlers,
    syncCatalog: () => syncIntelCatalog(d.db, d.provider, d.universe, d.now()),
  };
}

export type PipelineTrigger = ReturnType<typeof createPipelineTrigger>;
