import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/pool';
import {
  claimJobsDetailed,
  type QueueClaimReason,
  JOB_LEASE_MS,
  releaseJob,
  runClaimedJob,
  runWorkerOnce,
  schedulePipeline,
  type JobHandlers,
  type JobRow,
  type ScheduleOptions,
  type WorkerResult,
} from './jobs';

/**
 * Dedicated worker runtime (Workstream C). Claims continuously with a bounded number of in-flight jobs,
 * renews leases via heartbeats (runClaimedJob), schedules periodic pipeline jobs (dedupe per bucket, so
 * several workers never double-enqueue), and shuts down gracefully:
 *   SIGTERM/SIGINT → state DRAINING: no new claims → wait up to `shutdownGraceMs` for in-flight jobs →
 *   release (token-checked) any job still held, without consuming its attempt → state STOPPED.
 * A crash instead of a graceful stop is recovered by lease expiry (another worker reclaims).
 */

export interface WorkerOptions {
  workerId?: string;
  concurrency: number;
  batchSize: number;
  leaseMs?: number;
  pollMs: number;
  shutdownGraceMs: number;
  perQueueRunning: number;
  schedule?: ScheduleOptions | false;
  clock?: () => Date;
}

export type WorkerState = 'STARTING' | 'RUNNING' | 'DRAINING' | 'STOPPED';

export class JobWorker {
  readonly id: string;
  private state: WorkerState = 'STARTING';
  private readonly inFlight = new Map<string, { job: JobRow; done: Promise<unknown> }>();
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private processed = 0;
  private failed = 0;
  private lastClaimAt: Date | null = null;
  private lastError: string | null = null;
  /** Count of candidate queues per claim outcome in the last claim (e.g. QUEUE_AT_CAPACITY). */
  private lastClaimReasons: Partial<Record<QueueClaimReason, number>> = {};
  private readonly clock: () => Date;
  private readonly leaseMs: number;

  constructor(
    private readonly db: Db,
    private readonly handlers: JobHandlers,
    private readonly o: WorkerOptions,
    private readonly log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>,
  ) {
    this.id = o.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.clock = o.clock ?? (() => new Date());
    this.leaseMs = o.leaseMs ?? JOB_LEASE_MS;
  }

  status() {
    return {
      workerId: this.id,
      state: this.state,
      inFlight: this.inFlight.size,
      processed: this.processed,
      failed: this.failed,
      lastClaimAt: this.lastClaimAt?.toISOString() ?? null,
      lastError: this.lastError,
      lastClaimReasons: this.lastClaimReasons,
    };
  }
  /** Liveness: the loop is alive. Readiness: RUNNING and claiming recently. */
  live(): boolean {
    return this.state === 'RUNNING' || this.state === 'DRAINING';
  }
  ready(): boolean {
    return (
      this.state === 'RUNNING' &&
      (!this.lastClaimAt ||
        this.clock().getTime() - this.lastClaimAt.getTime() < Math.max(30_000, this.o.pollMs * 10))
    );
  }

  private async beat(): Promise<void> {
    await this.db.query(
      `INSERT INTO worker_heartbeats (worker_id, state, in_flight, processed, failed, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (worker_id) DO UPDATE SET state = EXCLUDED.state, in_flight = EXCLUDED.in_flight,
         processed = EXCLUDED.processed, failed = EXCLUDED.failed, last_seen_at = now(),
         stopped_at = CASE WHEN EXCLUDED.state = 'STOPPED' THEN now() ELSE NULL END`,
      [
        this.id,
        this.state === 'STARTING' ? 'RUNNING' : this.state,
        this.inFlight.size,
        this.processed,
        this.failed,
      ],
    );
  }

  start(): void {
    if (this.loop) return;
    this.state = 'RUNNING';
    this.loop = this.run();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => {
      const t = setTimeout(r, ms);
      this.wake = () => {
        clearTimeout(t);
        r();
      };
    });
  }

  private async run(): Promise<void> {
    let lastSchedule = 0;
    let lastBeat = 0;
    while (this.state === 'RUNNING') {
      try {
        const now = this.clock();
        if (this.o.schedule !== false && now.getTime() - lastSchedule >= 5_000) {
          await schedulePipeline(this.db, now, this.o.schedule || {});
          lastSchedule = now.getTime();
        }
        if (now.getTime() - lastBeat >= 5_000) {
          await this.beat();
          lastBeat = now.getTime();
        }
        const free = this.o.concurrency - this.inFlight.size;
        if (free > 0) {
          const { jobs, queues } = await claimJobsDetailed(
            this.db,
            this.id,
            Math.min(free, this.o.batchSize),
            now,
            {
              leaseMs: this.leaseMs,
              perQueueRunning: this.o.perQueueRunning,
            },
          );
          this.lastClaimAt = now;
          this.lastClaimReasons = {};
          for (const q of queues)
            this.lastClaimReasons[q.reason] = (this.lastClaimReasons[q.reason] ?? 0) + 1;
          for (const job of jobs) {
            const done = runClaimedJob(
              this.db,
              this.handlers,
              job,
              this.id,
              this.clock,
              this.leaseMs,
              Math.max(1000, this.leaseMs / 3),
            )
              .then((o) => {
                if (o === 'SUCCEEDED' || o === 'DEFERRED') this.processed += 1;
                else if (o !== 'STALE') this.failed += 1;
              })
              .catch((err: unknown) => {
                this.failed += 1;
                this.lastError = (err as Error).name;
              })
              .finally(() => {
                this.inFlight.delete(job.id);
                this.wake?.();
              });
            this.inFlight.set(job.id, { job, done });
          }
          if (jobs.length > 0) continue;
        }
        await this.sleep(this.o.pollMs);
      } catch (err) {
        this.lastError = (err as Error).name || 'ERROR';
        this.log.error(
          { err: { name: (err as Error).name, message: (err as Error).message } },
          'worker loop error (continuing)',
        );
        await this.sleep(Math.min(5_000, this.o.pollMs * 5));
      }
    }
  }

  /** Graceful stop. Returns how many jobs had to be released (not finished within the grace period). */
  async stop(): Promise<{ released: number; finished: number }> {
    if (this.state === 'STOPPED') return { released: 0, finished: 0 };
    this.state = 'DRAINING';
    this.wake?.();
    await this.beat().catch(() => undefined);
    await this.loop?.catch(() => undefined);
    const pending = [...this.inFlight.values()];
    const grace = new Promise((r) => setTimeout(r, this.o.shutdownGraceMs));
    await Promise.race([Promise.all(pending.map((p) => p.done)), grace]);
    let released = 0;
    for (const { job } of this.inFlight.values())
      if (await releaseJob(this.db, job, this.clock())) released += 1;
    const finished = pending.length - released;
    this.state = 'STOPPED';
    await this.beat().catch(() => undefined);
    this.log.info({ worker: this.status(), released }, 'worker stopped');
    return { released, finished };
  }
}

/**
 * Inline processing (API process / serverless): schedule, then drain batches until nothing is claimable
 * or `maxBatches` is reached. Same handlers, leases and fencing as the dedicated worker.
 */
export async function drainInline(
  db: Db,
  handlers: JobHandlers,
  now: () => Date,
  o: {
    concurrency: number;
    batchSize: number;
    perQueueRunning: number;
    maxBatches: number;
    schedule?: ScheduleOptions;
    leaseMs?: number;
  },
): Promise<WorkerResult> {
  await schedulePipeline(db, now(), o.schedule ?? {});
  const workerId = `inline-${process.pid}-${randomUUID().slice(0, 8)}`;
  const total: WorkerResult = { claimed: 0, succeeded: 0, failed: 0, deferred: 0, stale: 0 };
  for (let i = 0; i < o.maxBatches; i += 1) {
    const r = await runWorkerOnce(db, handlers, now(), {
      workerId,
      limit: o.batchSize,
      concurrency: o.concurrency,
      perQueueRunning: o.perQueueRunning,
      leaseMs: o.leaseMs,
      clock: now,
    });
    total.claimed += r.claimed;
    total.succeeded += r.succeeded;
    total.failed += r.failed;
    total.deferred! += r.deferred ?? 0;
    total.stale! += r.stale ?? 0;
    if (r.claimed === 0) break;
  }
  return total;
}
