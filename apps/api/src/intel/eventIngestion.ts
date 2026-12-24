import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import { withTransaction, type Db, type Queryable } from '../db/pool';
import {
  assertSourceAdapterEligible,
  EVENT_LIFECYCLE_STATES,
  FUNDAMENTAL_EVENT_CATEGORIES,
  recordCanonicalEvent,
  recordEventAssetLink,
  recordSourceObservation,
  sourceObservationInputSchema,
  type FundamentalSourceAdapterMode,
} from './fundamentalEvents';
import {
  enqueueJob,
  errorCategory,
  isPermanent,
  JOB_PRIORITY,
  PermanentJobError,
  safeErrorMessage,
  type JobContext,
  type JobHandlers,
  type JobRow,
} from './jobs';

const sourceIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{1,79}$/u);
const cursorSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      !/\p{Cc}/u.test(value) &&
      !/^https?:/iu.test(value) &&
      !/(?:bearer\s+|api[_-]?key\s*=|secret\s*=|token\s*=)/iu.test(value),
    'Cursor must be opaque pagination state, not a URL or credential.',
  )
  .nullable();

const factCandidateSchema = z
  .object({
    factType: z.string().trim().min(1).max(80),
    subject: z.string().trim().min(1).max(160),
    valueText: z.string().trim().min(1).max(1000),
  })
  .strict();

const assetLinkCandidateSchema = z
  .object({
    assetId: z.string().trim().min(2).max(160),
    relationship: z.enum(['DIRECT', 'INDIRECT', 'SPECULATIVE']),
    mechanism: z.string().trim().min(12).max(1200),
    confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  })
  .strict();

const eventCandidateSchema = z
  .object({
    category: z.enum(FUNDAMENTAL_EVENT_CATEGORIES),
    status: z.enum(EVENT_LIFECYCLE_STATES),
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN']),
    title: z.string().trim().min(1).max(500),
    summary: z.string().trim().max(4000).nullable().optional(),
    eventOccurredAt: z.string().min(20).max(40).nullable().optional(),
    timePrecision: z.enum(['EXACT', 'DATE', 'ESTIMATED', 'UNKNOWN']),
    facts: z.array(factCandidateSchema).max(100).optional(),
    geographies: z.array(z.string().trim().min(2).max(120)).max(50).optional(),
    assetIdsForFingerprint: z.array(z.string().trim().min(2).max(160)).max(100).optional(),
    assetLinks: z.array(assetLinkCandidateSchema).max(100).optional(),
  })
  .strict();

/** One entry of a source: what was observed, and the event it describes. */
export const eventEnvelopeSchema = z
  .object({
    observation: sourceObservationInputSchema,
    event: eventCandidateSchema,
  })
  .strict();

export const UNREADABLE_REASONS = [
  'INCOMPLETE_ENTRY',
  'MISSING_ID',
  'MISSING_TITLE',
  'MISSING_DATE',
  'INVALID_DATE',
  'FUTURE_DATE',
  'INVALID_LINK',
  'INVALID_FIELD',
] as const;
/** An entry of a feed that was left out: which one, and why. Never its content. */
export interface UnreadableEntry {
  entry: string;
  reason: (typeof UNREADABLE_REASONS)[number];
}
/** What the whole feed held, not only the page of it that is being processed. */
export interface FeedSummary {
  entries: number;
  unreadable: number;
  /** The first unreadable entries, at most 20. */
  sample: UnreadableEntry[];
}

const adapterPageSchema = z
  .object({
    items: z.array(z.unknown()).max(50),
    nextCursor: cursorSchema.optional(),
    feed: z
      .object({
        entries: z.number().int().min(0),
        unreadable: z.number().int().min(0),
        sample: z
          .array(
            z.object({ entry: z.string().max(160), reason: z.enum(UNREADABLE_REASONS) }).strict(),
          )
          .max(20),
      })
      .strict()
      .optional(),
  })
  .strict();

/** The source gave no usable answer: no connection, time limit, or an HTTP error. */
export class FeedUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeedUnavailableError';
  }
}
/** The source answered, but not with a readable feed. */
export class FeedInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeedInvalidError';
  }
}

/** How a scan ended. FAILED: neither the source nor its feed, e.g. the database or a missing permission. */
export type ScanOutcome = 'PROCESSED' | 'PARTIAL' | 'EMPTY' | 'UNAVAILABLE' | 'INVALID' | 'FAILED';

/** The last scan of a source, in the table where the pipeline keeps its other checkpoints. */
async function recordScan(
  q: Queryable,
  sourceId: string,
  scan: {
    scanId: string;
    state: 'RUNNING' | 'COMPLETED' | 'FAILED';
    outcome?: ScanOutcome;
    feed?: FeedSummary;
    error?: string;
  },
): Promise<void> {
  const failed = scan.state === 'FAILED';
  await q.query(
    `INSERT INTO pipeline_checkpoints AS c (name, run_id, batch, completed, failed, state, details, last_error_category, last_success_at)
     VALUES ($1, $2, 1, $3, $4, $5, $6::jsonb || jsonb_build_object('failedAttempts', $7::int), $8, CASE WHEN $5 = 'COMPLETED' THEN now() END)
     ON CONFLICT (name) DO UPDATE SET
       run_id = EXCLUDED.run_id, state = EXCLUDED.state, last_error_category = EXCLUDED.last_error_category,
       batch = CASE WHEN c.run_id = EXCLUDED.run_id THEN c.batch + 1 ELSE 1 END,
       -- The last page of a scan, and a failure, know nothing about the feed as a whole: keep what is known.
       completed = CASE WHEN $9 THEN EXCLUDED.completed ELSE c.completed END,
       failed = CASE WHEN $9 THEN EXCLUDED.failed ELSE c.failed END,
       details = c.details || $6::jsonb || jsonb_build_object('failedAttempts',
         CASE WHEN $7 = 0 THEN 0 ELSE COALESCE((c.details->>'failedAttempts')::int, 0) + 1 END),
       last_success_at = COALESCE(EXCLUDED.last_success_at, c.last_success_at), updated_at = now()`,
    [
      `fundamental:${sourceId}`,
      scan.scanId,
      scan.feed ? scan.feed.entries - scan.feed.unreadable : 0,
      scan.feed?.unreadable ?? 0,
      scan.state,
      JSON.stringify({
        ...(scan.outcome ? { outcome: scan.outcome } : {}),
        ...(scan.feed ? { unreadable: scan.feed.sample } : {}),
      }),
      failed ? 1 : 0,
      scan.error ?? null,
      scan.feed !== undefined,
    ],
  );
}

export interface FundamentalEventAdapter {
  readonly sourceId: string;
  readonly mode: FundamentalSourceAdapterMode;
  /** Completed scans schedule another scan only when this interval is set. */
  readonly pollIntervalMs?: number;
  fetchBatch(args: {
    cursor: string | null;
    limit: number;
    now: Date;
    signal: AbortSignal;
  }): Promise<{ items: unknown[]; nextCursor?: string | null; feed?: FeedSummary }>;
}

/**
 * The next regular scan. A second chain of the same source (a scan started by hand, a dead job started again
 * while the source was being polled) ends here: if another scan is already waiting, that one continues.
 */
async function enqueueNextPoll(
  tx: Queryable,
  job: JobRow,
  sourceId: string,
  now: Date,
  runAt: Date,
  batchSize: number,
): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('fundamental-poll:' || $1, 0))", [
    sourceId,
  ]);
  // Only first pages (another scan's later page comes here itself at its end), and only QUEUED ones: two scans that end together must not both rely on the other, which is still RUNNING.
  const { rowCount } = await tx.query(
    `SELECT 1 FROM jobs WHERE kind = 'INGEST_FUNDAMENTAL_EVENTS' AND queue = $1 AND status = 'QUEUED' AND id <> $2
        AND payload->>'sourceId' = $3 AND payload->>'cursor' IS NULL LIMIT 1`,
    [`fundamental:${sourceId}`, job.id, sourceId],
  );
  if (rowCount) return;
  await enqueueFundamentalSource(tx, sourceId, now, {
    cursor: null,
    batchSize,
    correlationId: job.correlation_id ?? undefined,
    scanId: runAt.toISOString(),
    runAfter: runAt,
  });
}

export async function enqueueFundamentalSource(
  db: Queryable,
  sourceId: string,
  now: Date = new Date(),
  options: {
    cursor?: string | null;
    batchSize?: number;
    correlationId?: string;
    scanId?: string;
    runAfter?: Date;
  } = {},
): Promise<boolean> {
  sourceIdSchema.parse(sourceId);
  const cursor = options.cursor ?? null;
  if (cursor !== null) cursorSchema.parse(cursor);
  const scanId = z
    .string()
    .min(1)
    .max(120)
    .parse(options.scanId ?? `manual-${now.getTime()}`);
  const batchSize = options.batchSize ?? 20;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new PermanentJobError('Fundamental event batch size must be between 1 and 50.');
  }
  const cursorKey =
    cursor === null ? 'start' : createHash('sha256').update(cursor).digest('hex').slice(0, 20);
  return enqueueJob(
    db,
    'INGEST_FUNDAMENTAL_EVENTS',
    { sourceId, cursor, batchSize, scanId },
    {
      dedupeKey: `fundamental-ingest:${sourceId}:${scanId}:${cursorKey}`,
      queue: `fundamental:${sourceId}`,
      runAfter: options.runAfter ?? now,
      priority: JOB_PRIORITY.INGEST_FUNDAMENTAL_EVENTS,
      correlationId: options.correlationId ?? `fundamental:${sourceId}`,
    },
  );
}

/**
 * Source adapters return bounded, normalized event candidates. No model is called here: licensed model
 * extraction is a separate rights-gated stage. A provider may only be called after source activation and
 * current ingestion permission are checked; every append rechecks rights and is fenced by the job lease.
 */
export function createFundamentalEventHandlers(
  db: Db,
  adapters: readonly FundamentalEventAdapter[],
  log?: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>,
): JobHandlers {
  const registry = new Map<string, FundamentalEventAdapter>();
  for (const adapter of adapters) {
    if (registry.has(adapter.sourceId))
      throw new Error(`Duplicate fundamental adapter for ${adapter.sourceId}.`);
    if (
      adapter.pollIntervalMs !== undefined &&
      (!Number.isInteger(adapter.pollIntervalMs) ||
        adapter.pollIntervalMs < 60_000 ||
        adapter.pollIntervalMs > 86_400_000)
    ) {
      throw new Error(`Invalid poll interval for fundamental source ${adapter.sourceId}.`);
    }
    registry.set(adapter.sourceId, adapter);
  }

  /** Log and keep how an attempt failed. The queue decides about the retry; this must never hide the error. */
  async function reportFailure(job: JobRow, ctx: JobContext, err: unknown): Promise<void> {
    if ((err as Error)?.name === 'LeaseLostError') return; // another worker owns the scan now
    const source = sourceIdSchema.safeParse(job.payload.sourceId);
    if (!source.success || !registry.has(source.data)) return; // no source: the dead job says it all
    const outcome: ScanOutcome =
      err instanceof FeedUnavailableError
        ? 'UNAVAILABLE'
        : err instanceof FeedInvalidError
          ? 'INVALID'
          : 'FAILED';
    const permanent = isPermanent(err);
    const lastAttempt = permanent || job.attempts >= job.max_attempts;
    log?.[lastAttempt ? 'error' : 'warn'](
      {
        fundamentalScan: {
          sourceId: source.data,
          jobId: job.id,
          outcome,
          permanent,
          reason: safeErrorMessage(err),
          attempt: job.attempts,
          maxAttempts: job.max_attempts,
          restarts: job.requeue_count ?? 0,
        },
      },
      permanent
        ? 'official source: scan failed for good, an operator must act'
        : lastAttempt
          ? 'official source: scan failed, it starts again after a pause'
          : 'official source: scan failed, it is retried',
    );
    await withTransaction(db, async (tx) => {
      await ctx.fence(tx);
      await recordScan(tx, source.data, {
        scanId: String(job.payload.scanId ?? 'legacy').slice(0, 120),
        state: 'FAILED',
        outcome,
        error: (err as { code?: string }).code ?? errorCategory(err),
      });
    }).catch(() => undefined); // e.g. the database is what failed; the job itself keeps the error
  }

  const ingest = async (job: JobRow, ctx: JobContext): Promise<void> => {
    const sourceId = sourceIdSchema.parse(job.payload.sourceId);
    const adapter = registry.get(sourceId);
    if (!adapter)
      throw new PermanentJobError(
        `No fundamental event adapter is registered for source ${sourceId}.`,
      );
    const askedCursor = cursorSchema.parse(
      (job.payload.cursor as string | null | undefined) ?? null,
    );
    const askedScanId = z
      .string()
      .min(1)
      .max(120)
      .parse(job.payload.scanId ?? 'legacy');
    // Started again after it had failed: the feed may be another one by now, so its old position means
    // nothing. The scan begins at the start, under an id of its own, or its pages would count as repeats.
    const restarts = job.requeue_count ?? 0;
    const cursor = restarts > 0 ? null : askedCursor;
    const scanId = restarts > 0 ? `restart-${job.id}-${restarts}` : askedScanId;
    const limit = Number(job.payload.batchSize ?? 20);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new PermanentJobError('Fundamental event batch size must be between 1 and 50.');
    }
    if (ctx.signal.aborted) throw new Error('Fundamental event ingestion was aborted.');
    await assertSourceAdapterEligible(db, sourceId, adapter.mode, ctx.now());

    const page = adapterPageSchema.parse(
      await adapter.fetchBatch({
        cursor,
        limit,
        now: ctx.now(),
        signal: ctx.signal,
      }),
    );
    if (page.items.length > limit)
      throw new PermanentJobError('Adapter returned more items than the requested batch limit.');
    const nextCursor = page.nextCursor ?? null;
    if (nextCursor !== null && nextCursor === cursor) {
      throw new PermanentJobError(
        'Adapter cursor did not advance; refusing an infinite ingestion loop.',
      );
    }
    const feed: FeedSummary = page.feed ?? {
      entries: page.items.length,
      unreadable: 0,
      sample: [],
    };
    const outcome: ScanOutcome =
      feed.unreadable > 0 ? 'PARTIAL' : feed.entries === 0 ? 'EMPTY' : 'PROCESSED';
    if (cursor === null) {
      const about = { sourceId, jobId: job.id, scanId, outcome, ...feed };
      if (outcome === 'PARTIAL')
        log?.warn({ fundamentalScan: about }, 'official source: entries could not be read');
      else log?.info({ fundamentalScan: about }, 'official source: feed read');
    }

    for (const raw of page.items) {
      if (ctx.signal.aborted) throw new Error('Fundamental event ingestion was aborted.');
      const envelope = eventEnvelopeSchema.parse(raw);
      if (envelope.observation.sourceId !== sourceId) {
        throw new PermanentJobError(
          'Adapter observation source ID does not match its registered source.',
        );
      }
      const requiredDataClass =
        adapter.mode === 'SYNTHETIC_FIXTURE'
          ? 'SYNTHETIC'
          : adapter.mode === 'PUBLIC_EXTERNAL'
            ? 'PUBLIC_EXTERNAL'
            : 'LICENSED_EXTERNAL';
      if (envelope.observation.dataClass !== requiredDataClass) {
        throw new PermanentJobError('Adapter data class does not match its registered mode.');
      }

      const observation = await recordSourceObservation(
        db,
        envelope.observation,
        ctx.now(),
        ctx.fence,
      );
      const event = await recordCanonicalEvent(
        db,
        {
          ...envelope.event,
          facts: (envelope.event.facts ?? []).map((fact) => ({
            ...fact,
            observationId: observation.observationId,
          })),
          sourceObservations: [
            { observationId: observation.observationId, lineageType: 'ORIGINATES' },
          ],
          assetIdsForFingerprint: envelope.event.assetIdsForFingerprint ?? [],
        },
        ctx.now(),
        ctx.fence,
      );

      for (const link of envelope.event.assetLinks ?? []) {
        await recordEventAssetLink(
          db,
          {
            eventId: event.eventId,
            eventVersion: event.version,
            ...link,
            evidenceObservationIds: [observation.observationId],
          },
          ctx.now(),
          ctx.fence,
        );
      }
    }

    await withTransaction(db, async (tx) => {
      await ctx.fence(tx);
      if (cursor === null || nextCursor === null)
        await recordScan(tx, sourceId, {
          scanId,
          state: nextCursor === null ? 'COMPLETED' : 'RUNNING',
          ...(cursor === null ? { outcome, feed } : {}),
        });
      if (nextCursor !== null) {
        await enqueueFundamentalSource(tx, sourceId, ctx.now(), {
          cursor: nextCursor,
          batchSize: limit,
          correlationId: job.correlation_id ?? undefined,
          scanId,
        });
      } else if (adapter.pollIntervalMs !== undefined) {
        const runAt = new Date(ctx.now().getTime() + adapter.pollIntervalMs);
        await enqueueNextPoll(tx, job, sourceId, ctx.now(), runAt, limit);
      }
    });
  };

  return {
    INGEST_FUNDAMENTAL_EVENTS: async (job: JobRow, ctx: JobContext) => {
      try {
        await ingest(job, ctx);
      } catch (err) {
        await reportFailure(job, ctx, err);
        throw err;
      }
    },
  };
}
