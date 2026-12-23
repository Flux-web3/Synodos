import type { FastifyBaseLogger } from 'fastify';
import type { MarketDataProvider } from '@synodos/venues';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';
import type { PaperTradingService } from '../trading/paperService';
import { deliverAlert } from './alerts';
import { computeFeatureSnapshot, ingestInstrument, syncCatalogPage } from './catalog';
import {
  evaluateProposition,
  expireSignals,
  generateSignals,
  loadActivePropositions,
  loadProposition,
} from './engine';
import {
  enqueueJob,
  enqueueMany,
  MAX_DEFERS,
  PermanentJobError,
  purgeJobs,
  type JobHandlers,
} from './jobs';
import { settleMarketHandler } from '../loop/marketSettlement';
import { resolveFromSyntheticProvider } from '../loop/resolution';
import type { KeyedLimiter } from './limit';
import { scoreSignals } from './scoring';
import { settlePropositions } from './settlement';
import { killSwitchEngaged } from './controls';
import { monitorPaperExits } from './signalPaper';
import { createFundamentalEventHandlers, type FundamentalEventAdapter } from './eventIngestion';
import type { IntelUniverse } from './universe';

export interface ProcessingConfig {
  catalogPageSize: number;
  evalPageSize: number;
  maxQueuedEvaluations: number;
  jobRetentionHours: number;
  /** Load-harness baseline only (row-by-row inserts); never set from configuration. */
  ingestRowByRow?: boolean;
}

export interface ProcessingDeps {
  db: Db;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
  trading: PaperTradingService;
  universe: IntelUniverse;
  limiter: KeyedLimiter;
  cfg: ProcessingConfig;
  fundamentalEventAdapters?: readonly FundamentalEventAdapter[];
  log: Pick<FastifyBaseLogger, 'warn' | 'error' | 'info'>;
}

const UPSTREAM_KINDS = [
  'SYNC_CATALOG',
  'INGEST_OBSERVATIONS',
  'INGEST_INSTRUMENT',
  'COMPUTE_FEATURES',
];

async function checkpoint(q: Queryable, name: string) {
  const { rows } = await q.query<{
    run_id: string | null;
    cursor: string | null;
    state: string;
    completed: number;
  }>(`SELECT run_id, cursor, state, completed FROM pipeline_checkpoints WHERE name = $1`, [name]);
  return rows[0] ?? null;
}

async function saveCheckpoint(
  q: Queryable,
  name: string,
  v: {
    runId: string;
    cursor: string | null;
    completed: number;
    failed?: number;
    state: 'RUNNING' | 'COMPLETED' | 'FAILED';
    details?: unknown;
  },
): Promise<void> {
  await q.query(
    `INSERT INTO pipeline_checkpoints (name, run_id, cursor, batch, completed, failed, state, details, last_success_at)
     VALUES ($1, $2, $3, 1, $4, $5, $6, $7, CASE WHEN $6 = 'COMPLETED' THEN now() END)
     ON CONFLICT (name) DO UPDATE SET
       batch = CASE WHEN pipeline_checkpoints.run_id = EXCLUDED.run_id THEN pipeline_checkpoints.batch + 1 ELSE 1 END,
       run_id = EXCLUDED.run_id, cursor = EXCLUDED.cursor, completed = EXCLUDED.completed, failed = EXCLUDED.failed,
       state = EXCLUDED.state, details = EXCLUDED.details,
       last_success_at = CASE WHEN EXCLUDED.state = 'COMPLETED' THEN now() ELSE pipeline_checkpoints.last_success_at END,
       updated_at = now()`,
    [name, v.runId, v.cursor, v.completed, v.failed ?? 0, v.state, JSON.stringify(v.details ?? {})],
  );
}

export function processingHandlers(d: ProcessingDeps): JobHandlers {
  const obs = d.universe.observation;
  const instrumentById = new Map(obs.instruments.map((i) => [i.instrumentId, i]));
  const engineDeps = {
    db: d.db,
    provider: d.provider,
    providerTimeoutMs: d.providerTimeoutMs,
    now: d.now,
    source: obs,
    venueLimiter: d.limiter,
  };
  return {
    ...createFundamentalEventHandlers(d.db, d.fundamentalEventAdapters ?? [], d.log),
    /** Durable paper execution (SYN-56): frozen inputs, fenced effects, ack in the same transaction. */
    EXECUTE_PAPER_ORDER: d.trading.executionHandler,
    /** Apply a market's effective SYNTHETIC resolution: settle, review or correct (SYN-52). */
    SETTLE_MARKET: settleMarketHandler(d.db),
    /** Ask the SYNTHETIC adapter for resolutions of closed synthetic markets that matter (SYN-32). */
    RESOLVE_MARKETS: async (_job, ctx) => {
      const r = await resolveFromSyntheticProvider(
        d.db,
        d.provider,
        d.providerTimeoutMs,
        ctx.now(),
      );
      if (r.unanswered)
        d.log.warn(
          {
            resolver: {
              checked: r.checked,
              unanswered: r.unanswered.length,
              sample: r.unanswered.slice(0, 5),
            },
          },
          'markets without a usable resolution answer (isolated, asked again later)',
        );
    },
    /** One catalogue page per job; continuation is a new job (each page independently retryable). */
    SYNC_CATALOG: async (job, ctx) => {
      const runId = String(job.payload.runId ?? `catalog-${job.id}`);
      let cursor = (job.payload.cursor as string | null | undefined) ?? null;
      if (job.payload.cursor === undefined) {
        const cp = await checkpoint(d.db, 'catalog-sync');
        // Resume an interrupted run of the same id (restart) instead of re-processing completed pages.
        if (cp && cp.run_id === runId && cp.state === 'RUNNING' && cp.cursor) cursor = cp.cursor;
        if (cp && cp.run_id === runId && cp.state === 'COMPLETED') return;
      }
      const r = await syncCatalogPage(d.db, d.provider, d.universe, {
        runId,
        cursor,
        limit: d.cfg.catalogPageSize,
        now: ctx.now(),
        fence: ctx.fence,
        limiter: d.limiter,
      });
      if (r.failed)
        d.log.warn(
          { catalog: { runId, failed: r.failed, sample: r.errors.slice(0, 5) } },
          'catalogue items failed (isolated)',
        );
      if (r.next)
        await enqueueJob(
          d.db,
          'SYNC_CATALOG',
          { runId, cursor: r.next },
          {
            dedupeKey: `catalog:${runId}:${r.next}`,
            runAfter: ctx.now(),
            correlationId: job.correlation_id ?? runId,
          },
        );
    },
    /** Fan-out: one ingestion job per instrument, queued per data source (fair and per-source bounded). */
    INGEST_OBSERVATIONS: async (job, ctx) => {
      const bucket = Number(job.payload.bucket ?? Math.floor(ctx.now().getTime() / 300_000));
      await enqueueMany(
        d.db,
        'INGEST_INSTRUMENT',
        obs.instruments.map((i) => ({
          payload: { instrumentId: i.instrumentId, bucket },
          dedupeKey: `ingest:${bucket}:${i.instrumentId}`,
          queue: `source:${i.sourceId}`,
        })),
        { runAfter: ctx.now(), correlationId: `ingest-${bucket}` },
      );
    },
    INGEST_INSTRUMENT: async (job, ctx) => {
      const inst = instrumentById.get(String(job.payload.instrumentId));
      if (!inst)
        throw new PermanentJobError(`unknown instrument ${String(job.payload.instrumentId)}`);
      await ingestInstrument(d.db, obs, inst, ctx.now(), {
        fence: ctx.fence,
        rowByRow: d.cfg.ingestRowByRow,
      });
      const bucket = Number(job.payload.bucket);
      await enqueueJob(
        d.db,
        'COMPUTE_FEATURES',
        { instrumentId: inst.instrumentId, bucket },
        {
          dedupeKey: `features:${bucket}:${inst.instrumentId}`,
          runAfter: ctx.now(),
          queue: `source:${inst.sourceId}`,
        },
      );
    },
    COMPUTE_FEATURES: async (job, ctx) => {
      const inst = instrumentById.get(String(job.payload.instrumentId));
      if (!inst)
        throw new PermanentJobError(`unknown instrument ${String(job.payload.instrumentId)}`);
      await computeFeatureSnapshot(d.db, inst, ctx.now(), { fence: ctx.fence });
    },
    /**
     * Fan-out of per-proposition evaluations for one time bucket. Waits (defer, no attempt consumed) while
     * upstream catalogue/ingestion/feature work for this tick is pending; resumable via checkpoint; stops
     * enqueuing under backpressure (the skipped propositions are picked up by the next bucket).
     */
    PLAN_EVALUATION: async (job, ctx) => {
      const now = ctx.now();
      const { rows: pending } = await d.db.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM jobs WHERE kind = ANY ($1) AND status IN ('QUEUED', 'RUNNING') AND run_after <= $2`,
        [UPSTREAM_KINDS, now.toISOString()],
      );
      // Defer with zero delay and demoted priority (finishJob): upstream jobs always run first; capped by
      // MAX_DEFERS, and evaluation falls back to stored bars, so correctness never depends on this gate.
      if (Number(pending[0]!.n) > 0 && job.defer_count < MAX_DEFERS)
        return { defer: { delayMs: 0, reason: 'UPSTREAM_PENDING' } };
      const bucket = Number(job.payload.bucket);
      const bucketMs = Number(job.payload.bucketMs ?? 60_000);
      const runId = `eval-${bucketMs}-${bucket}`;
      const cp = await checkpoint(d.db, 'eval-plan');
      if (cp && cp.run_id === runId && cp.state === 'COMPLETED') return;
      let cursor = cp && cp.run_id === runId ? cp.cursor : null;
      let enqueued = cp && cp.run_id === runId ? cp.completed : 0;
      for (;;) {
        const { rows: q } = await d.db.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM jobs WHERE kind = 'EVALUATE_PROPOSITION' AND status = 'QUEUED'`,
        );
        const queued = Number(q[0]!.n);
        if (queued >= d.cfg.maxQueuedEvaluations) {
          await saveCheckpoint(d.db, 'eval-plan', {
            runId,
            cursor,
            completed: enqueued,
            state: 'COMPLETED',
            details: { backpressure: true, queued },
          });
          d.log.warn(
            { backpressure: { queued, max: d.cfg.maxQueuedEvaluations } },
            'evaluation planning stopped by backpressure',
          );
          return;
        }
        const props = await loadActivePropositions(d.db, {
          after: cursor ?? undefined,
          limit: Math.min(d.cfg.evalPageSize, d.cfg.maxQueuedEvaluations - queued),
        });
        if (props.length === 0) break;
        await withTransaction(d.db, async (tx) => {
          await ctx.fence(tx);
          enqueued += await enqueueMany(
            tx,
            'EVALUATE_PROPOSITION',
            props.map((p) => ({
              payload: { propositionId: p.propositionId, bucket, bucketMs },
              dedupeKey: `eval:${p.propositionId}:${bucketMs}:${bucket}`,
              queue: `category:${p.category}`,
            })),
            { runAfter: now, correlationId: runId },
          );
          cursor = props[props.length - 1]!.propositionId;
          await saveCheckpoint(tx, 'eval-plan', {
            runId,
            cursor,
            completed: enqueued,
            state: 'RUNNING',
          });
        });
      }
      await saveCheckpoint(d.db, 'eval-plan', {
        runId,
        cursor,
        completed: enqueued,
        state: 'COMPLETED',
      });
    },
    EVALUATE_PROPOSITION: async (job, ctx) => {
      const id = String(job.payload.propositionId);
      const prop = await loadProposition(d.db, id);
      if (!prop) throw new PermanentJobError(`unknown proposition ${id}`);
      // A job queued before resolution/delisting must not evaluate a closed proposition.
      const { rows: st } = await d.db.query<{ status: string }>(
        `SELECT status FROM catalog_entity_state WHERE entity_kind = 'PROPOSITION' AND entity_id = $1`,
        [id],
      );
      if (st[0] && st[0].status !== 'ACTIVE') return;
      const now = ctx.now();
      try {
        await evaluateProposition(engineDeps, prop, now, {
          fence: ctx.fence,
          killSwitch: await killSwitchEngaged(d.db),
        });
        await d.db.query(
          `INSERT INTO market_processing_state (proposition_id, last_bucket, last_status, consecutive_failures, last_success_at)
           VALUES ($1, $2, 'OK', 0, $3)
           ON CONFLICT (proposition_id) DO UPDATE SET last_bucket = EXCLUDED.last_bucket, last_status = 'OK', consecutive_failures = 0,
             last_error_category = NULL, last_success_at = EXCLUDED.last_success_at, updated_at = now()`,
          [id, Number(job.payload.bucket ?? 0), now.toISOString()],
        );
      } catch (err) {
        if ((err as Error).name !== 'LeaseLostError')
          await d.db.query(
            `INSERT INTO market_processing_state (proposition_id, last_bucket, last_status, consecutive_failures, last_error_category)
             VALUES ($1, $2, 'ERROR', 1, $3)
             ON CONFLICT (proposition_id) DO UPDATE SET last_bucket = EXCLUDED.last_bucket, last_status = 'ERROR',
               consecutive_failures = market_processing_state.consecutive_failures + 1, last_error_category = EXCLUDED.last_error_category, updated_at = now()`,
            [id, Number(job.payload.bucket ?? 0), (err as Error).name || 'ERROR'],
          );
        throw err;
      }
    },
    LIFECYCLE_CHECK: async (_job, ctx) => void (await expireSignals(d.db, ctx.now())),
    GENERATE_SIGNALS: async () => void (await generateSignals(engineDeps)),
    DELIVER_ALERTS: async (job, ctx) =>
      void (await deliverAlert(
        d.db,
        job.payload as { signalId: string; version: number; kind: never },
        ctx.now(),
        { fence: ctx.fence },
      )),
    MONITOR_PAPER_EXITS: async () => {
      const r = await monitorPaperExits(d);
      if (r.errors.length) d.log.warn({ exitMonitor: r.errors }, 'paper exit monitor errors');
    },
    SETTLE_PROPOSITIONS: async (_job, ctx) => {
      const { failed } = await settlePropositions(d.db, ctx.now(), undefined, d.universe);
      if (failed.length === 0) return;
      d.log.error({ failed }, 'propositions that could not be settled');
      throw new Error(`${failed.length} proposition(s) could not be settled`);
    },
    SCORE_SIGNALS: async (job, ctx) =>
      void (await scoreSignals(d.db, d.provider, ctx.now(), {
        runId: `score-${String(job.payload.bucket ?? job.id)}`,
        fence: ctx.fence,
      })),
    PURGE_JOBS: async (_job, ctx) =>
      void (await purgeJobs(d.db, ctx.now(), d.cfg.jobRetentionHours)),
  };
}
