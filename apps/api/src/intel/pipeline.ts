import type { FastifyBaseLogger } from 'fastify';
import type { MarketDataProvider } from '@synodos/venues';
import type { Db } from '../db/pool';
import type { PaperTradingService } from '../trading/paperService';
import { deliverAlert } from './alerts';
import { ingestObservations, syncIntelCatalog } from './catalog';
import { generateSignals } from './engine';
import { runWorkerOnce, schedulePipeline, type JobHandlers, type WorkerResult } from './jobs';
import { settlePropositions } from './settlement';
import { monitorPaperExits } from './signalPaper';

export interface PipelineDeps {
  db: Db;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
  trading: PaperTradingService;
  intervalMs: number;
  log: Pick<FastifyBaseLogger, 'warn' | 'error' | 'info'>;
}

export function pipelineHandlers(d: PipelineDeps): JobHandlers {
  return {
    INGEST_OBSERVATIONS: async () => void (await ingestObservations(d.db, d.now())),
    GENERATE_SIGNALS: async () => void (await generateSignals(d)),
    DELIVER_ALERTS: async (job) =>
      void (await deliverAlert(
        d.db,
        job.payload as { signalId: string; version: number; kind: never },
        d.now(),
      )),
    MONITOR_PAPER_EXITS: async () => {
      const r = await monitorPaperExits(d);
      if (r.errors.length) d.log.warn({ exitMonitor: r.errors }, 'paper exit monitor errors');
    },
    SETTLE_PROPOSITIONS: async () => void (await settlePropositions(d.db, d.now())),
  };
}

/**
 * Pipeline trigger with the same shape as the reconcile trigger: a server timer calls runNow(); a
 * serverless instance calls maybeRun() on requests (throttled); /internal/pipeline is the idle backstop.
 * Work is durable in the jobs table, so overlapping triggers in several processes are safe.
 */
export function createPipelineTrigger(d: PipelineDeps) {
  const handlers = pipelineHandlers(d);
  let catalogSynced: Promise<void> | null = null;
  let inFlight: Promise<WorkerResult | null> | null = null;
  let lastStartedAt = Number.NEGATIVE_INFINITY;

  async function tick(): Promise<WorkerResult> {
    if (!catalogSynced)
      catalogSynced = syncIntelCatalog(d.db, d.provider).catch((e: unknown) => {
        catalogSynced = null;
        throw e;
      });
    await catalogSynced;
    await schedulePipeline(d.db, d.now());
    const total: WorkerResult = { claimed: 0, succeeded: 0, failed: 0 };
    // Drain a bounded number of batches (alerts enqueued by generation are picked up in the next one).
    for (let i = 0; i < 5; i += 1) {
      const r = await runWorkerOnce(d.db, handlers, d.now());
      total.claimed += r.claimed;
      total.succeeded += r.succeeded;
      total.failed += r.failed;
      if (r.claimed === 0) break;
    }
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
    if (d.intervalMs <= 0) return;
    if (inFlight) return void (await inFlight);
    if (d.now().getTime() - lastStartedAt < d.intervalMs) return;
    await runNow();
  }

  return { runNow, maybeRun, syncCatalog: () => syncIntelCatalog(d.db, d.provider) };
}

export type PipelineTrigger = ReturnType<typeof createPipelineTrigger>;
