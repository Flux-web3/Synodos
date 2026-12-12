import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db, Queryable } from '../db/pool';
import {
  assertSourceAdapterEligible,
  EVENT_LIFECYCLE_STATES,
  FUNDAMENTAL_EVENT_CATEGORIES,
  FundamentalEventError,
  recordCanonicalEvent,
  recordEventAssetLink,
  recordSourceObservation,
  sourceObservationInputSchema,
  type FundamentalSourceAdapterMode,
} from './fundamentalEvents';
import {
  enqueueJob,
  JOB_PRIORITY,
  PermanentJobError,
  type JobContext,
  type JobHandlers,
  type JobRow,
} from './jobs';

const cursorSchema = z.string().min(1).max(512).refine(
  (value) => !/[\\u0000-\\u001f\\u007f]/u.test(value) && !/https?:\\/\\//iu.test(value) &&
    !/(?:bearer\\s+|api[_-]?key\\s*=|secret\\s*=|token\\s*=)/iu.test(value),
  'Cursor must be opaque pagination state, not a URL or credential.',
).nullable();

const factCandidateSchema = z.object({
  factType: z.string().trim().min(1).max(80),
  subject: z.string().trim().min(1).max(160),
  valueText: z.string().trim().min(1).max(1000),
}).strict();

const assetLinkCandidateSchema = z.object({
  assetId: z.string().trim().min(2).max(160),
  relationship: z.enum(['DIRECT', 'INDIRECT', 'SPECULATIVE']),
  mechanism: z.string().trim().min(12).max(1200),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
}).strict();

const eventCandidateSchema = z.object({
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
}).strict();

const eventEnvelopeSchema = z.object({
  observation: sourceObservationInputSchema,
  event: eventCandidateSchema,
}).strict();

const adapterPageSchema = z.object({
  items: z.array(z.unknown()).max(50),
  nextCursor: cursorSchema.optional(),
}).strict();

export interface FundamentalEventAdapter {
  readonly sourceId: string;
  readonly mode: FundamentalSourceAdapterMode;
  fetchBatch(args: {
    cursor: string | null;
    limit: number;
    now: Date;
    signal: AbortSignal;
  }): Promise<{ items: unknown[]; nextCursor?: string | null }>;
}

export async function enqueueFundamentalSource(
  db: Queryable,
  sourceId: string,
  now: Date = new Date(),
  options: { cursor?: string | null; batchSize?: number; correlationId?: string } = {},
): Promise<boolean> {
  const cursor = options.cursor ?? null;
  if (cursor !== null) cursorSchema.parse(cursor);
  const batchSize = options.batchSize ?? 20;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new PermanentJobError('Fundamental event batch size must be between 1 and 50.');
  }
  const cursorKey = cursor === null ? 'start' : createHash('sha256').update(cursor).digest('hex').slice(0, 20);
  return enqueueJob(db, 'INGEST_FUNDAMENTAL_EVENTS', { sourceId, cursor, batchSize }, {
    dedupeKey: `fundamental-ingest:${sourceId}:${cursorKey}`,
    queue: `fundamental:${sourceId}`,
    runAfter: now,
    priority: JOB_PRIORITY.INGEST_FUNDAMENTAL_EVENTS,
    correlationId: options.correlationId ?? `fundamental:${sourceId}`,
  });
}

/**
 * Source adapters return bounded, normalized event candidates. No model is called here: licensed model
 * extraction is a separate rights-gated stage. A provider may only be called after source activation and
 * current ingestion permission are checked; every append rechecks rights and is fenced by the job lease.
 */
export function createFundamentalEventHandlers(
  db: Db,
  adapters: readonly FundamentalEventAdapter[],
): JobHandlers {
  const registry = new Map<string, FundamentalEventAdapter>();
  for (const adapter of adapters) {
    if (registry.has(adapter.sourceId)) throw new Error(`Duplicate fundamental adapter for ${adapter.sourceId}.`);
    registry.set(adapter.sourceId, adapter);
  }

  return {
    INGEST_FUNDAMENTAL_EVENTS: async (job: JobRow, ctx: JobContext) => {
      const sourceId = z.string().min(2).max(80).parse(job.payload.sourceId);
      const adapter = registry.get(sourceId);
      if (!adapter) throw new PermanentJobError(`No fundamental event adapter is registered for source ${sourceId}.`);
      const cursor = cursorSchema.parse((job.payload.cursor as string | null | undefined) ?? null);
      const limit = Number(job.payload.batchSize ?? 20);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new PermanentJobError('Fundamental event batch size must be between 1 and 50.');
      }
      if (ctx.signal.aborted) throw new Error('Fundamental event ingestion was aborted.');
      await assertSourceAdapterEligible(db, sourceId, adapter.mode, ctx.now());

      const page = adapterPageSchema.parse(await adapter.fetchBatch({
        cursor, limit, now: ctx.now(), signal: ctx.signal,
      }));
      if (page.items.length > limit) throw new PermanentJobError('Adapter returned more items than the requested batch limit.');
      const nextCursor = page.nextCursor ?? null;
      if (nextCursor !== null && nextCursor === cursor) {
        throw new PermanentJobError('Adapter cursor did not advance; refusing an infinite ingestion loop.');
      }

      for (const raw of page.items) {
        if (ctx.signal.aborted) throw new Error('Fundamental event ingestion was aborted.');
        const envelope = eventEnvelopeSchema.parse(raw);
        if (envelope.observation.sourceId !== sourceId) {
          throw new PermanentJobError('Adapter observation source ID does not match its registered source.');
        }
        const requiredDataClass = adapter.mode === 'SYNTHETIC_FIXTURE' ? 'SYNTHETIC' : 'LICENSED_EXTERNAL';
        if (envelope.observation.dataClass !== requiredDataClass) {
          throw new PermanentJobError('Adapter data class does not match its registered mode.');
        }

        const observation = await recordSourceObservation(db, envelope.observation, ctx.now(), ctx.fence);
        const event = await recordCanonicalEvent(db, {
          ...envelope.event,
          facts: (envelope.event.facts ?? []).map((fact) => ({
            ...fact, observationId: observation.observationId,
          })),
          sourceObservations: [{ observationId: observation.observationId, lineageType: 'ORIGINATES' }],
          assetIdsForFingerprint: envelope.event.assetIdsForFingerprint ?? [],
        }, ctx.now(), ctx.fence);

        for (const link of envelope.event.assetLinks ?? []) {
          await recordEventAssetLink(db, {
            eventId: event.eventId,
            eventVersion: event.version,
            ...link,
            evidenceObservationIds: [observation.observationId],
          }, ctx.now(), ctx.fence);
        }
      }

      if (nextCursor !== null) {
        await (await import('../db/pool')).withTransaction(db, async (tx) => {
          await ctx.fence(tx);
          await enqueueFundamentalSource(tx, sourceId, ctx.now(), {
            cursor: nextCursor, batchSize: limit, correlationId: job.correlation_id ?? undefined,
          });
        });
      }
    },
  };
}

/** Small fixture context helper exported only for type-safe adapter tests. */
export function makeFundamentalFixtureJob(payload: Record<string, unknown>, id: string): JobRow {
  return {
    id, kind: 'INGEST_FUNDAMENTAL_EVENTS', payload, attempts: 1, max_attempts: 5,
    lease_token: '00000000-0000-4000-8000-000000000001',
    queue: 'fundamental:fixture', priority: JOB_PRIORITY.INGEST_FUNDAMENTAL_EVENTS,
    correlation_id: 'fundamental-fixture', defer_count: 0,
  };
}
