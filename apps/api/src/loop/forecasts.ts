import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  bookMetrics,
  canonicalJson,
  dec,
  forecastExpiry,
  ForecastValidationError,
  isForecastActive,
  marketImpliedProbability,
  sha256Hex,
  validateBinaryForecast,
  type CanonicalMarket,
  type OrderBookSnapshot,
  type Outcome,
} from '@synodos/domain';
import type { MarketDataProvider } from '@synodos/venues';
import { audit } from '../audit';
import { withTransaction, type Db, type Queryable } from '../db/pool';
import { AppError } from '../errors';
import { decodeCursor, encodeCursor, filterHash } from '../intel/cursor';
import { loadMarketContext, tradeDataRights } from '../trading/evaluation';
import { insertSnapshot, upsertMarket } from '../trading/repository';
import { effectiveResolution, lockMarketResolution } from './resolution';

/**
 * Immutable user forecasts (SYN-22).
 *
 * Captured only at explicit boundaries, never on a re-render:
 *  - PROBABILITY_WORKSPACE  the user presses "Record forecast" (POST /forecasts, client idempotency key);
 *  - PAPER_ENTRY            a probability paper entry without a forecastId (inside Transaction A);
 *  - SIGNAL_ENTRY           a paper entry against a published signal (inside Transaction A).
 * The same idempotency key returns the same forecast (or 409 if the request differs). Rows are
 * append-only (DB trigger + runtime grants). An expired forecast cannot authorize a new entry but remains
 * scoreable forever.
 */
const shortId = z.string().trim().min(1).max(100);

export const CreateForecastRequest = z.object({
  idempotencyKey: z.uuid(),
  marketId: z.string().min(1).max(200),
  outcomeId: z.string().min(1).max(200),
  // Validated as exact decimals by the domain (NaN / Infinity / numbers are rejected there).
  probabilityYes: z.string().max(64),
  probabilityNo: z.string().max(64).nullish(),
  uncertaintyLow: z.string().max(64).nullish(),
  uncertaintyHigh: z.string().max(64).nullish(),
  ttlSeconds: z.number().int().optional(),
  evidenceIds: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  modelId: shortId.default('user-estimate'),
  modelVersion: shortId.default('manual-1'),
  featureVersion: shortId.nullish(),
  strategyRef: z.string().trim().min(1).max(200).nullish(),
});
export type CreateForecastRequest = z.infer<typeof CreateForecastRequest>;

export type ForecastSource = 'PROBABILITY_WORKSPACE' | 'PAPER_ENTRY' | 'SIGNAL_ENTRY';
export type ForecastType = 'USER_ESTIMATE' | 'SIGNAL_MODEL_EXPERIMENTAL';

export interface ForecastRow {
  id: string;
  user_id: string;
  idempotency_key: string;
  market_id: string;
  outcome_id: string;
  probability_yes: string;
  probability_no: string;
  uncertainty_low: string | null;
  uncertainty_high: string | null;
  market_probability: string | null;
  forecast_type: ForecastType;
  source: ForecastSource;
  model_id: string;
  model_version: string;
  feature_version: string | null;
  evidence_ids: string[];
  market_snapshot_id: string | null;
  provider: Record<string, unknown>;
  strategy_ref: string | null;
  signal_id: string | null;
  signal_version: number | null;
  report_id?: string | null;
  request_hash: string;
  category: string;
  horizon_seconds: string;
  data_class: 'SYNTHETIC' | 'VENUE_API';
  created_at: Date;
  expires_at: Date;
}

const COLUMNS = `f.id, f.user_id, f.idempotency_key, f.market_id, f.outcome_id, f.probability_yes::text, f.probability_no::text,
  f.uncertainty_low::text, f.uncertainty_high::text, f.market_probability::text, f.forecast_type, f.source, f.model_id,
  f.model_version, f.feature_version, f.evidence_ids, f.market_snapshot_id, f.provider, f.strategy_ref, f.signal_id,
  f.signal_version, f.request_hash, f.category, f.horizon_seconds::text, f.data_class, f.created_at, f.expires_at`;

/** Public shape. Probabilities stay decimal strings; the record is labelled with its data class. */
export function serializeForecast(f: ForecastRow, now: Date) {
  return {
    id: f.id,
    marketId: f.market_id,
    outcomeId: f.outcome_id,
    probabilityYes: dec(f.probability_yes).toFixed(),
    probabilityNo: dec(f.probability_no).toFixed(),
    uncertaintyLow: f.uncertainty_low === null ? null : dec(f.uncertainty_low).toFixed(),
    uncertaintyHigh: f.uncertainty_high === null ? null : dec(f.uncertainty_high).toFixed(),
    marketProbability: f.market_probability === null ? null : dec(f.market_probability).toFixed(),
    forecastType: f.forecast_type,
    source: f.source,
    modelId: f.model_id,
    modelVersion: f.model_version,
    featureVersion: f.feature_version,
    evidenceIds: f.evidence_ids,
    marketSnapshotId: f.market_snapshot_id,
    provider: f.provider,
    strategyRef: f.strategy_ref,
    signal: f.signal_id ? { signalId: f.signal_id, version: f.signal_version } : null,
    category: f.category,
    horizonSeconds: Number(f.horizon_seconds),
    dataClass: f.data_class,
    createdAt: f.created_at.toISOString(),
    expiresAt: f.expires_at.toISOString(),
    active: isForecastActive({ expiresAt: f.expires_at }, now),
    immutable: true as const,
  };
}

export interface CaptureContext {
  now: Date;
  source: ForecastSource;
  type: ForecastType;
  market: CanonicalMarket;
  outcome: Outcome;
  /** Decision-time book (already persisted in market_snapshots by the caller's transaction). */
  book: OrderBookSnapshot | null;
  provider: Record<string, unknown>;
  signal?: { signalId: string; version: number } | null;
  /** Compared on idempotent replay: a different request under the same key is a conflict. */
  requestFingerprint: unknown;
}

function asAppError(err: unknown): never {
  if (err instanceof ForecastValidationError)
    throw new AppError('VALIDATION_FAILED', 422, err.message, { code: err.code });
  throw err;
}

/**
 * Insert a forecast inside the caller's transaction (idempotent per user + key). Returns the stored row
 * and whether it was a replay. Never updates: a replay with a different request is a 409.
 */
export async function captureForecast(
  tx: Queryable,
  userId: string,
  req: Omit<CreateForecastRequest, 'marketId' | 'outcomeId'>,
  c: CaptureContext,
): Promise<{ forecast: ForecastRow; replayed: boolean }> {
  let probs;
  let expiresAt: Date;
  try {
    probs = validateBinaryForecast({
      probabilityYes: req.probabilityYes,
      probabilityNo: req.probabilityNo ?? null,
      uncertaintyLow: req.uncertaintyLow ?? null,
      uncertaintyHigh: req.uncertaintyHigh ?? null,
    });
    expiresAt = forecastExpiry(c.now, new Date(c.market.closeTime), req.ttlSeconds);
  } catch (err) {
    asAppError(err);
  }
  const metrics = c.book ? bookMetrics(c.book.bids, c.book.asks) : null;
  const implied = metrics
    ? marketImpliedProbability(metrics.bestBid, metrics.bestAsk, dec(c.outcome.payoutIfTrue))
    : null;
  const requestHash = sha256Hex(canonicalJson(c.requestFingerprint));
  const id = randomUUID();
  const ins = await tx.query<{ id: string }>(
    `INSERT INTO user_forecasts (id, user_id, idempotency_key, market_id, outcome_id, probability_yes, probability_no,
       uncertainty_low, uncertainty_high, market_probability, forecast_type, source, model_id, model_version,
       feature_version, evidence_ids, market_snapshot_id, provider, strategy_ref, signal_id, signal_version,
       category, horizon_seconds, data_class, created_at, expires_at, request_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
     ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING id`,
    [
      id,
      userId,
      req.idempotencyKey,
      c.market.marketId,
      c.outcome.outcomeId,
      probs.probabilityYes.toFixed(),
      probs.probabilityNo.toFixed(),
      probs.uncertaintyLow?.toFixed() ?? null,
      probs.uncertaintyHigh?.toFixed() ?? null,
      implied?.toFixed() ?? null,
      c.type,
      c.source,
      req.modelId,
      req.modelVersion,
      req.featureVersion ?? null,
      req.evidenceIds,
      c.book?.snapshotId ?? null,
      JSON.stringify(c.provider),
      req.strategyRef ?? null,
      c.signal?.signalId ?? null,
      c.signal?.version ?? null,
      c.market.category,
      Math.max(0, Math.floor((new Date(c.market.closeTime).getTime() - c.now.getTime()) / 1000)),
      c.market.provenance.dataClass,
      c.now.toISOString(),
      expiresAt.toISOString(),
      requestHash,
    ],
  );
  const { rows } = await tx.query<ForecastRow>(
    `SELECT ${COLUMNS} FROM user_forecasts f WHERE f.user_id = $1 AND f.idempotency_key = $2`,
    [userId, req.idempotencyKey],
  );
  const row = rows[0]!;
  const replayed = !ins.rowCount;
  if (replayed && row.request_hash !== requestHash)
    throw new AppError(
      'CONFLICT',
      409,
      'Idempotency key was already used for a different forecast',
    );
  return { forecast: row, replayed };
}

/** Reject anything on a market whose resolution chain has started (resolved, void or disputed). */
export async function assertMarketUnresolved(q: Queryable, marketId: string): Promise<void> {
  const head = await effectiveResolution(q, marketId);
  if (head)
    throw new AppError('TRADE_NOT_PERMITTED', 422, 'This market already has a resolution event', {
      reasonCodes: ['MARKET_RESOLVED'],
      resolution: head.status,
    });
}

/**
 * The forecast authorizing an entry: owned by this user, same market and outcome, and NOT expired at the
 * authorization instant. No row lock: the row is immutable, and expiry is decided against the same clock
 * reading inside Transaction A (the runtime role has no UPDATE on forecasts, which FOR SHARE would need).
 */
export async function loadForecastForEntry(
  q: Queryable,
  userId: string,
  forecastId: string,
  marketId: string,
  outcomeId: string,
  now: Date,
): Promise<ForecastRow> {
  const { rows } = await q.query<ForecastRow>(
    `SELECT ${COLUMNS} FROM user_forecasts f WHERE f.id = $1 AND f.user_id = $2`,
    [forecastId, userId],
  );
  const f = rows[0];
  if (!f) throw new AppError('NOT_FOUND', 404, 'Forecast not found'); // never reveal another user's
  if (f.market_id !== marketId || f.outcome_id !== outcomeId)
    throw new AppError(
      'VALIDATION_FAILED',
      422,
      'The forecast is for a different market or outcome',
      {
        code: 'FORECAST_MISMATCH',
      },
    );
  if (!isForecastActive({ expiresAt: f.expires_at }, now))
    throw new AppError(
      'TRADE_NOT_PERMITTED',
      422,
      'The forecast has expired and cannot authorize a new entry',
      { reasonCodes: ['FORECAST_EXPIRED'], expiresAt: f.expires_at.toISOString() },
    );
  return f;
}

export class ForecastService {
  constructor(
    private readonly d: {
      db: Db;
      provider: MarketDataProvider;
      providerTimeoutMs: number;
      now: () => Date;
    },
  ) {}

  /** Explicit capture from the probability workspace ("Record forecast"). */
  async create(userId: string, raw: unknown, correlationId: string) {
    const req = CreateForecastRequest.parse(raw);
    const now = this.d.now();
    const ctx = await loadMarketContext(
      this.d.provider,
      this.d.providerTimeoutMs,
      req.marketId,
      req.outcomeId,
    );
    if (ctx.market.status !== 'OPEN')
      throw new AppError(
        'TRADE_NOT_PERMITTED',
        422,
        'Forecasts can only be recorded on open markets',
        {
          reasonCodes: ['MARKET_NOT_OPEN'],
        },
      );
    // Storing the decision-time book needs the same data rights as a paper entry (fail closed).
    const rights = await tradeDataRights(this.d.db, ctx.market, now);
    if (rights.outcome !== 'ALLOW')
      throw new AppError(
        'DATA_RIGHTS_DENIED',
        403,
        'Data rights do not permit storing this market',
        {
          reasonCodes: rights.reasonCodes,
        },
      );
    const { idempotencyKey: _k, ...fingerprint } = req;
    const out = await withTransaction(this.d.db, async (tx) => {
      // Held to commit: a forecast can never be recorded after the outcome it would be scored on.
      await lockMarketResolution(tx, ctx.market.marketId, 'shared');
      await assertMarketUnresolved(tx, ctx.market.marketId);
      await upsertMarket(tx, ctx.market);
      await insertSnapshot(tx, ctx.book);
      const r = await captureForecast(tx, userId, req, {
        now,
        source: 'PROBABILITY_WORKSPACE',
        type: 'USER_ESTIMATE',
        market: ctx.market,
        outcome: ctx.outcome,
        book: ctx.book,
        provider: { provider: 'USER', costUsd: '0' },
        requestFingerprint: fingerprint,
      });
      if (!r.replayed)
        await audit(tx, {
          actorType: 'USER',
          actorId: userId,
          subjectUserId: userId,
          action: 'forecast.recorded',
          entityType: 'user_forecast',
          entityId: r.forecast.id,
          correlationId,
          metadata: { source: 'PROBABILITY_WORKSPACE', marketId: ctx.market.marketId },
        });
      return r;
    });
    return { replayed: out.replayed, forecast: serializeForecast(out.forecast, now) };
  }

  async get(userId: string, id: string) {
    const { rows } = await this.d.db.query<ForecastRow>(
      `SELECT ${COLUMNS}, (SELECT r.id FROM trade_reports r WHERE r.forecast_id = f.id AND r.user_id = f.user_id
                           ORDER BY r.created_at LIMIT 1) AS report_id
         FROM user_forecasts f WHERE f.id = $1 AND f.user_id = $2`,
      [id, userId],
    );
    if (!rows[0]) throw new AppError('NOT_FOUND', 404, 'Forecast not found');
    const res = await effectiveResolution(this.d.db, rows[0].market_id);
    return {
      forecast: {
        ...serializeForecast(rows[0], this.d.now()),
        reportId: rows[0].report_id ?? null,
      },
      resolution: res
        ? {
            status: res.status,
            outcomeId: res.outcome_id,
            source: res.source,
            dataClass: 'SYNTHETIC',
          }
        : null,
    };
  }

  /** Keyset-paginated list of the caller's forecasts, newest first. */
  async list(userId: string, q: { cursor?: string; limit: number; marketId?: string }) {
    const fh = filterHash('/forecasts', { marketId: q.marketId ?? null });
    const key = decodeCursor(q.cursor, fh);
    const { rows } = await this.d.db.query<ForecastRow>(
      `SELECT ${COLUMNS} FROM user_forecasts f
        WHERE f.user_id = $1 AND ($2::text IS NULL OR f.market_id = $2)
          AND ($3::timestamptz IS NULL OR (f.created_at, f.id) < ($3::timestamptz, $4::uuid))
        ORDER BY f.created_at DESC, f.id DESC LIMIT $5`,
      [userId, q.marketId ?? null, key?.[0] ?? null, key?.[1] ?? null, q.limit + 1],
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    const now = this.d.now();
    return {
      items: page.map((f) => serializeForecast(f, now)),
      nextCursor:
        rows.length > q.limit && last
          ? encodeCursor([last.created_at.toISOString(), last.id], fh)
          : null,
    };
  }
}
