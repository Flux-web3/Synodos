import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withTimeout, type MarketDataProvider } from '@synodos/venues';
import { audit } from '../audit';
import { withTransaction, type Db, type Queryable } from '../db/pool';
import { AppError } from '../errors';
import { enqueueJob } from '../intel/jobs';

/**
 * SYNTHETIC market resolution (SYN-32).
 *
 * Each market has at most one append-only chain of resolution events. The newest event (the head) is the
 * market's effective resolution:
 *   RESOLVED (winning outcome) → settle; VOID → refund cost basis; DISPUTED → fail closed (no settlement,
 *   positions preserved, reports flagged RESOLUTION_REVIEW).
 * A correction, a dispute or the resolution of a dispute is a NEW event that supersedes the current head;
 * nothing is ever updated or deleted (DB triggers + runtime grants; chain guard in migration 0015).
 *
 * Sources are SYNTHETIC only: an operator fixture (SYNTHETIC_FIXTURE, admin CLI) or the synthetic market
 * data adapter's own fixture (SYNTHETIC_PROVIDER). There is no external resolution provider; markets whose
 * data class is not SYNTHETIC are refused (fail closed) until an ADR introduces one.
 *
 * Appending an event and enqueueing its SETTLE_MARKET job happen in one transaction (outbox).
 */
export interface ResolutionEventRow {
  id: string;
  event_id: string;
  market_id: string;
  status: 'RESOLVED' | 'VOID' | 'DISPUTED';
  outcome_id: string | null;
  source: 'SYNTHETIC_FIXTURE' | 'SYNTHETIC_PROVIDER';
  data_class: 'SYNTHETIC';
  evidence_ref: string;
  evidence: Record<string, unknown>;
  supersedes_event_id: string | null;
  dedupe_key: string;
  recorded_by: string;
  resolved_at: Date;
  recorded_at: Date;
}

const EVENT_COLUMNS = `id::text, event_id, market_id, status, outcome_id, source, data_class, evidence_ref, evidence,
  supersedes_event_id, dedupe_key, recorded_by, resolved_at, recorded_at`;
// Qualified on purpose: a bare `id` in ORDER BY means the TEXT output column above, which sorts '10' before '9'.
const NEWEST = 'market_resolution_events.id';

/** The market's effective resolution (head of its chain), or null while unresolved. */
export async function effectiveResolution(
  q: Queryable,
  marketId: string,
): Promise<ResolutionEventRow | null> {
  const { rows } = await q.query<ResolutionEventRow>(
    `SELECT ${EVENT_COLUMNS} FROM market_resolution_events WHERE market_id = $1 ORDER BY ${NEWEST} DESC LIMIT 1`,
    [marketId],
  );
  return rows[0] ?? null;
}

export async function resolutionHistory(
  q: Queryable,
  marketId: string,
): Promise<ResolutionEventRow[]> {
  const { rows } = await q.query<ResolutionEventRow>(
    `SELECT ${EVENT_COLUMNS} FROM market_resolution_events WHERE market_id = $1 ORDER BY ${NEWEST}`,
    [marketId],
  );
  return rows;
}

/**
 * Serialises resolution appends per market (exclusive) against everything that must not happen on a resolved
 * market: entry and exit authorization, forecast capture and fill recording (shared, held to commit).
 *
 * Lock order: this lock comes BEFORE any portfolio, report, order, position or market row lock. (Fill
 * recording holds its own job row first; nothing holding this lock waits for that row.) A waiting exclusive
 * request queues later shared ones, so a transaction that held a portfolio row while waiting here could
 * deadlock with a fill that holds the shared lock and needs that portfolio row.
 */
export const resolutionLockKey = (marketId: string) => `resolution:${marketId}`;
export async function lockMarketResolution(
  q: Queryable,
  marketId: string,
  mode: 'shared' | 'exclusive',
): Promise<void> {
  await q.query(
    mode === 'shared'
      ? `SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))`
      : `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
    [resolutionLockKey(marketId)],
  );
}

export const ResolutionInput = z
  .object({
    marketId: z.string().min(1).max(200),
    status: z.enum(['RESOLVED', 'VOID', 'DISPUTED']),
    outcomeId: z.string().min(1).max(200).nullable().default(null),
    source: z.enum(['SYNTHETIC_FIXTURE', 'SYNTHETIC_PROVIDER']),
    evidenceRef: z.string().trim().min(1).max(500),
    evidence: z.record(z.string(), z.unknown()).default({}),
    /** Optimistic concurrency: the head this event supersedes (null for the first event). */
    supersedesEventId: z.uuid().nullable(),
    dedupeKey: z.string().min(1).max(300),
    recordedBy: z.string().min(1).max(200),
    resolvedAt: z.date(),
  })
  .superRefine((v, ctx) => {
    if ((v.status === 'RESOLVED') !== (v.outcomeId !== null))
      ctx.addIssue({
        code: 'custom',
        path: ['outcomeId'],
        message: 'RESOLVED requires the winning outcome; VOID and DISPUTED must not name one',
      });
  });
export type ResolutionInput = z.input<typeof ResolutionInput>;

export class ResolutionError extends AppError {}

/**
 * Append one resolution event (idempotent by dedupe key) and enqueue its settlement job atomically.
 * Fails closed on: unknown market, non-SYNTHETIC market, unknown outcome, stale head (a concurrent
 * event got there first), and a "correction" that changes nothing.
 */
export async function appendResolutionEvent(
  db: Db,
  raw: ResolutionInput,
  now: Date,
): Promise<{ event: ResolutionEventRow; created: boolean }> {
  const input = ResolutionInput.parse(raw);
  return withTransaction(db, async (tx) => {
    await lockMarketResolution(tx, input.marketId, 'exclusive');
    const existing = await tx.query<ResolutionEventRow>(
      `SELECT ${EVENT_COLUMNS} FROM market_resolution_events WHERE dedupe_key = $1`,
      [input.dedupeKey],
    );
    if (existing.rows[0]) {
      const e = existing.rows[0];
      if (
        e.market_id !== input.marketId ||
        e.status !== input.status ||
        e.outcome_id !== input.outcomeId
      )
        throw new ResolutionError('CONFLICT', 409, 'Dedupe key already used for a different event');
      return { event: e, created: false };
    }
    const { rows: m } = await tx.query<{
      data_class: string;
      canonical: { outcomes: { outcomeId: string }[] };
    }>(`SELECT data_class, canonical FROM markets WHERE market_id = $1`, [input.marketId]);
    if (!m[0]) throw new ResolutionError('NOT_FOUND', 404, 'Market not found');
    if (m[0].data_class !== 'SYNTHETIC')
      throw new ResolutionError(
        'TRADE_NOT_PERMITTED',
        422,
        'Only SYNTHETIC markets can be resolved: there is no external resolution provider',
        { reasonCodes: ['RESOLUTION_SOURCE_NOT_PERMITTED'] },
      );
    if (
      input.outcomeId !== null &&
      !m[0].canonical.outcomes.some((o) => o.outcomeId === input.outcomeId)
    )
      throw new ResolutionError('VALIDATION_FAILED', 422, 'Unknown outcome for this market', {
        code: 'OUTCOME_UNKNOWN',
      });
    const head = await effectiveResolution(tx, input.marketId);
    if ((head?.event_id ?? null) !== input.supersedesEventId)
      throw new ResolutionError(
        'CONFLICT',
        409,
        'The resolution chain moved: supersede the current head explicitly',
        { currentHead: head?.event_id ?? null },
      );
    if (head && head.status === input.status && head.outcome_id === input.outcomeId)
      throw new ResolutionError('CONFLICT', 409, 'The event does not change the resolution', {
        code: 'NO_CHANGE',
      });
    const eventId = randomUUID();
    const { rows } = await tx.query<ResolutionEventRow>(
      `INSERT INTO market_resolution_events (event_id, market_id, status, outcome_id, source, data_class, evidence_ref,
         evidence, supersedes_event_id, dedupe_key, recorded_by, resolved_at)
       VALUES ($1, $2, $3, $4, $5, 'SYNTHETIC', $6, $7, $8, $9, $10, $11) RETURNING ${EVENT_COLUMNS}`,
      [
        eventId,
        input.marketId,
        input.status,
        input.outcomeId,
        input.source,
        input.evidenceRef,
        JSON.stringify(input.evidence),
        input.supersedesEventId,
        input.dedupeKey,
        input.recordedBy,
        input.resolvedAt.toISOString(),
      ],
    );
    await enqueueJob(
      tx,
      'SETTLE_MARKET',
      { marketId: input.marketId, eventId },
      {
        dedupeKey: `settle-market:${eventId}`,
        runAfter: now,
        queue: 'paper:settlement',
        correlationId: `resolution:${eventId}`,
      },
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: null,
      action: head ? 'market.resolution_superseded' : 'market.resolution_recorded',
      entityType: 'market_resolution_event',
      entityId: eventId,
      correlationId: `resolution:${eventId}`,
      metadata: {
        marketId: input.marketId,
        status: input.status,
        outcomeId: input.outcomeId,
        source: input.source,
        dataClass: 'SYNTHETIC',
        supersedes: input.supersedesEventId,
        recordedBy: input.recordedBy,
      },
    });
    return { event: rows[0]!, created: true };
  });
}

/**
 * RESOLVE_MARKETS: ask the SYNTHETIC market-data adapter for the resolution of closed synthetic markets
 * that matter (open positions or forecasts) and record what it reports. Never consults a real source:
 * a non-SYNTHETIC provider is refused outright.
 */
export async function resolveFromSyntheticProvider(
  db: Db,
  provider: MarketDataProvider,
  timeoutMs: number,
  now: Date,
  limit = 200,
): Promise<{ checked: number; recorded: number }> {
  if (provider.dataClass !== 'SYNTHETIC') return { checked: 0, recorded: 0 };
  const { rows } = await db.query<{ market_id: string; rules_hash: string; venue_id: string }>(
    `SELECT m.market_id, m.rules_hash, m.venue_id FROM markets m
      WHERE m.data_class = 'SYNTHETIC' AND m.close_time <= $1
        AND NOT EXISTS (SELECT 1 FROM market_resolution_events e WHERE e.market_id = m.market_id)
        AND (EXISTS (SELECT 1 FROM positions p WHERE p.market_id = m.market_id AND p.status = 'OPEN')
             OR EXISTS (SELECT 1 FROM user_forecasts f WHERE f.market_id = m.market_id))
      ORDER BY m.close_time, m.market_id LIMIT $2`,
    [now.toISOString(), limit],
  );
  let recorded = 0;
  for (const m of rows) {
    const r = await withTimeout(provider.venue, timeoutMs, () =>
      provider.getResolution(m.market_id),
    );
    const status =
      r.status === 'RESOLVED' && r.resolvedOutcomeId
        ? ('RESOLVED' as const)
        : r.status === 'VOIDED'
          ? ('VOID' as const)
          : null;
    if (!status) continue; // closed but not resolved yet: ask again next run
    const out = await appendResolutionEvent(
      db,
      {
        marketId: m.market_id,
        status,
        outcomeId: status === 'RESOLVED' ? r.resolvedOutcomeId : null,
        source: 'SYNTHETIC_PROVIDER',
        evidenceRef: `synthetic-adapter:${m.venue_id}:${r.rulesHash}`,
        evidence: { resolutionSource: r.resolutionSource, providerStatus: r.status },
        supersedesEventId: null,
        dedupeKey: `provider:${m.market_id}:first`,
        recordedBy: 'system:synthetic-resolver',
        resolvedAt: now,
      },
      now,
    ).catch((err: unknown) => {
      // A concurrent operator event got there first: nothing to do (the chain already started).
      if (err instanceof AppError && err.code === 'CONFLICT') return null;
      throw err;
    });
    if (out?.created) recorded += 1;
  }
  return { checked: rows.length, recorded };
}
