import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  type SignalSnapshotRef,
  ACCOUNTING_SCALE,
  FeeSchedule,
  OrderBookSnapshot,
  OrderCapabilityProfile,
  PAPER_FILL_MODEL_VERSION,
  applyFill,
  assertAccountingScale,
  canonicalJson,
  allocateLevels,
  dec,
  DEFAULT_SCALP_PARAMS,
  exitDepthRatio,
  VALUE_STOP,
  EMPTY_POSITION,
  evaluateExitRisk,
  PaperEntryRequest,
  REPORT_SCHEMA_VERSION,
  serializeFeeLines,
  sha256Hex,
  snapshotHash,
  totalFees,
  validateOrderAgainstProfile,
  walkBook,
  type BookLevel,
  type BookWalkResult,
  type Decimal,
  type OrderRequest,
  type PaperExitRequest,
  type PaperPreviewRequest,
  type PositionState,
  type SimulationResult,
} from '@synodos/domain';
import type { MarketDataProvider } from '@synodos/venues';
import { z } from 'zod';
import { audit } from '../audit';
import type { Db, Queryable, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { AppError } from '../errors';
import { assertEntriesAllowed, entryOrderStopped, lockKillSwitch } from '../intel/controls';
import {
  evaluateEntry,
  evaluateOnBook,
  type EntryEvaluation,
  type EntryInput,
  type MonitoredStop,
  loadMarketContext,
  ser,
  serializeEvaluation,
  tradeDataRights,
} from './evaluation';
import type { ExecutionPort, PaperAssumptionsConfig } from './execution';
import {
  appendReportEvent,
  getPortfolio,
  insertDecision,
  insertSnapshot,
  loadRiskPolicy,
  OrderStateConflictError,
  transitionOrder,
  upsertMarket,
  type TradeReportRepository,
  quantityInOutcome,
} from './repository';
import { insertAllocation, loadAllocation, loadTaken, lockRemaining } from './sharedBook';
import { buildDecisionSnapshot } from './snapshot';
import {
  JOB_LEASE_MS,
  PermanentJobError,
  runJobsById,
  type JobContext,
  type JobResult,
  type JobRow,
} from '../intel/jobs';
import { deterministicUuid } from '../intel/ids';
import { assertMarketUnresolved, captureForecast, loadForecastForEntry } from '../loop/forecasts';
import { effectiveResolution, lockMarketResolution } from '../loop/resolution';

export interface PaperTradingDeps {
  db: Db;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
  execution: ExecutionPort;
  reports: TradeReportRepository;
  assumptions: PaperAssumptionsConfig;
  /**
   * Durable execution (ADR-005 amendment, SYN-56). Every authorized order is executed by an
   * EXECUTE_PAPER_ORDER job enqueued in the SAME transaction as the report and order. `expedite` (default)
   * also runs that job immediately in this process through the normal claim path (lease, fence, queue
   * capacity); `worker` leaves it to the dedicated worker (INTEL_PIPELINE_MODE=worker) and answers 202.
   */
  executionMode?: 'expedite' | 'worker';
  /** An order not executed within this window is expired, never filled on a stale book (fail closed). */
  executionDeadlineMs?: number;
  jobLeaseMs?: number;
}

export interface TradeResult {
  replayed: boolean;
  label: 'PAPER / SIMULATED';
  /** COMPLETED: the order reached a terminal state; QUEUED: durable, the worker will execute it. */
  execution: 'COMPLETED' | 'QUEUED';
  forecastId?: string | null;
  reportId: string;
  orderId: string;
  decisionId: string;
  reportStatus: string;
  order: {
    status: string;
    filledQuantity: string;
    averageFillPrice: string | null;
    cancelReason: string | null;
  };
}

const ACTOR_SIM = 'system:paper-simulator';
const ACTOR_SVC = 'system:paper-trading';
const EXEC_QUEUE = 'paper:exec';

/** Frozen execution inputs carried by the durable job (written in the authorization transaction). */
const ExecutionPayload = z.object({
  orderId: z.uuid(),
  reportId: z.uuid(),
  userId: z.uuid(),
  decisionId: z.uuid(),
  purpose: z.enum(['ENTRY', 'EXIT']),
  correlationId: z.string().min(1),
  exitReason: z.string().nullable(),
  marketId: z.string().min(1),
  outcomeId: z.string().min(1),
  order: z.object({
    side: z.enum(['BUY', 'SELL']),
    orderType: z.enum(['LIMIT', 'MARKET']),
    timeInForce: z.enum(['IOC', 'FOK', 'GTC', 'GTD']),
    limitPrice: z.string(),
    quantity: z.string(),
    instrumentFamily: z.string(),
  }),
  bookSnapshotId: z.string().min(1),
  profile: OrderCapabilityProfile,
  feeSchedule: FeeSchedule,
  authorizedAt: z.iso.datetime({ offset: true }),
  deadlineMs: z.number().int().positive(),
  /**
   * On every EXIT since fill model v2, and on every ENTRY since v3. An order without it was authorized
   * without a share of the book of its own.
   */
  bidsAllocated: z.literal(true).optional(),
  asksAllocated: z.literal(true).optional(),
});
type ExecutionPayload = z.infer<typeof ExecutionPayload>;

/** Extra wait for the other outcome's book once the trade itself is ready. It informs the report only. */
const OTHER_SIDE_GRACE_MS = 250;
async function within<T>(value: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  try {
    return await Promise.race([value, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The stop of the plan a position is opened on. The exit monitor will use exactly this price. */
function monitoredStop(signal: SignalSnapshotRef): MonitoredStop {
  const { stop } = signal.plan as { stop?: { price: string | null } };
  const price = stop?.price ?? null;
  return signal.strategy === 'PRICE_SCALP'
    ? { price, minTicksBelowBid: DEFAULT_SCALP_PARAMS.stopTicks, lossDistance: null }
    : { price, minTicksBelowBid: VALUE_STOP.minTicksBelowBid, lossDistance: VALUE_STOP.distance };
}

/** Why an authorized order was expired without being executed. */
const EXPIRY_NOTE = {
  EXECUTION_DEADLINE_PASSED:
    'The order was not executed within its execution deadline (stale decision-time book); reservation released.',
  MARKET_RESOLVED:
    'The market has a resolution event; the order was not executed and its reservation was released.',
  KILL_SWITCH_ENGAGED:
    'The operator kill switch was activated before this entry was filled; the order was not executed and its reservation was released.',
  NO_BIDS_ALLOCATED:
    'The exit was authorized by an earlier version, without a share of the bids of its own; it was not executed.',
  NO_ASKS_ALLOCATED:
    'The entry was authorized by an earlier version, without a share of the offers of its own; it was not executed, and its reservation was released.',
  EXECUTION_MODEL_CHANGED:
    'The order was authorized under another version of the execution model; it was not executed, and any reservation was released.',
};
type ExpiryReason = keyof typeof EXPIRY_NOTE;

const signalAlreadyEntered = () =>
  new AppError('CONFLICT', 409, 'You already have a paper position for this signal venue action');

/** Rolls back an authorization whose evaluation no longer passes on the asks that are left. */
class RejectedUnderLock extends Error {}

type Collected = 'DONE' | 'SIMULATION_ERROR';
/** Committed by Transaction A, not executed yet. */
interface Authorized {
  jobId: string;
  userId: string;
  reportId: string;
  orderId: string;
}
const UNFINISHED = new Set(['AUTHORIZED', 'SUBMITTING', 'UNKNOWN']);

export class PaperTradingService {
  /** Tells the expedited path in this process how its execution ended. */
  private readonly collectors = new Map<string, (c: Collected) => void>();
  constructor(private readonly d: PaperTradingDeps) {}

  /** EXECUTE_PAPER_ORDER job handler (registered on the worker and used by the expedited path). */
  readonly executionHandler = (job: JobRow, ctx: JobContext): Promise<JobResult> =>
    this.executeQueued(job, ctx);

  private evalDeps() {
    return {
      db: this.d.db,
      provider: this.d.provider,
      providerTimeoutMs: this.d.providerTimeoutMs,
      now: this.d.now,
      depthHaircut: this.d.assumptions.depthHaircut,
    };
  }

  /** Pure evaluation; nothing is persisted and nothing is submitted. */
  async preview(userId: string, req: PaperPreviewRequest) {
    const e = await evaluateEntry(this.evalDeps(), userId, {
      ...req,
      probability: req.probability ? { value: req.probability.value } : null,
      exitConditions: req.exitConditions,
    });
    return { persisted: false, ...serializeEvaluation(e) };
  }

  private async findReplay(
    userId: string,
    idempotencyKey: string,
    request: unknown,
    reportId?: string,
    q: Queryable = this.d.db,
  ): Promise<TradeResult | null> {
    const { rows } = await q.query<{ order_id: string; report_id: string; request: unknown }>(
      `SELECT o.id AS order_id, o.report_id, d.request
         FROM orders o JOIN trade_decisions d ON d.id = o.decision_id
        WHERE o.user_id = $1 AND o.idempotency_key = $2`,
      [userId, idempotencyKey],
    );
    const r = rows[0];
    if (!r) return null;
    if (
      canonicalJson(r.request) !== canonicalJson(request) ||
      (reportId && r.report_id !== reportId)
    ) {
      throw new AppError(
        'CONFLICT',
        409,
        'Idempotency key was already used for a different request',
      );
    }
    return { ...(await this.resultOf(q, userId, r.order_id)), replayed: true };
  }

  /** The answer for an order, always from what is stored: a repetition shows the same as the first answer. */
  private async resultOf(q: Queryable, userId: string, orderId: string): Promise<TradeResult> {
    const { rows } = await q.query<{
      report_id: string;
      decision_id: string;
      forecast_id: string | null;
      status: string;
      filled_quantity: string;
      average_fill_price: string | null;
      cancel_reason: string | null;
      report_status: string;
    }>(
      `SELECT o.report_id, o.decision_id, o.status, o.filled_quantity::text, o.average_fill_price::text,
              o.cancel_reason, r.status AS report_status,
              CASE o.purpose WHEN 'ENTRY' THEN r.forecast_id END AS forecast_id
         FROM orders o JOIN trade_reports r ON r.id = o.report_id WHERE o.id = $1 AND o.user_id = $2`,
      [orderId, userId],
    );
    const o = rows[0]!;
    return {
      replayed: false,
      label: 'PAPER / SIMULATED',
      execution: UNFINISHED.has(o.status) ? 'QUEUED' : 'COMPLETED',
      forecastId: o.forecast_id,
      reportId: o.report_id,
      orderId,
      decisionId: o.decision_id,
      reportStatus: o.report_status,
      order: {
        status: o.status,
        filledQuantity: ser(dec(o.filled_quantity))!,
        averageFillPrice: o.average_fill_price === null ? null : ser(dec(o.average_fill_price)),
        cancelReason: o.cancel_reason,
      },
    };
  }

  /**
   * A repeated request gets the order of the first one, at whatever point the two meet. `authorize` may
   * fail only because its twin was faster (the offers are taken, the position is closing, the venue is
   * down by now), so after any failure the twin is looked for before the error is reported. A refusal made
   * no order and is not remembered: repeating it is a new attempt.
   */
  private async once(
    find: () => Promise<TradeResult | null>,
    authorize: () => Promise<Authorized | TradeResult>,
  ): Promise<TradeResult> {
    const first = await find();
    if (first) return first;
    let done: Authorized | TradeResult;
    try {
      done = await authorize();
    } catch (err) {
      const twin = await find().catch((e: unknown) => {
        // The key belongs to a different request, or the database is down: the first error stands then.
        if (e instanceof AppError) throw e;
        return null;
      });
      if (twin) return twin;
      throw err;
    }
    return 'jobId' in done ? this.dispatch(done) : done;
  }

  /** The entry this user already made with this key, before anything about the signal is checked again. */
  async repeatedEntry(
    userId: string,
    idempotencyKey: string,
    request: () => PaperEntryRequest,
  ): Promise<TradeResult | null> {
    const { rowCount } = await this.d.db.query(
      'SELECT 1 FROM orders WHERE user_id = $1 AND idempotency_key = $2',
      [userId, idempotencyKey],
    );
    return rowCount ? this.findReplay(userId, idempotencyKey, request()) : null;
  }

  private async refuseSecondPosition(
    q: Queryable,
    userId: string,
    signal: SignalSnapshotRef | undefined,
  ): Promise<void> {
    if (!signal) return;
    const { rowCount } = await q.query(
      'SELECT 1 FROM signal_paper_links WHERE user_id = $1 AND action_id = $2',
      [userId, signal.actionId],
    );
    if (rowCount) throw signalAlreadyEntered();
  }

  /**
   * Paper entry. Invariant: the Trade Decision Report (skeleton + frozen snapshot) and the AUTHORIZED
   * order are committed together BEFORE the execution port is called. If that commit fails, nothing is
   * submitted.
   *
   * All entries on one snapshot share its asks (ADR-007). The entry is evaluated on what earlier ones left
   * over, and gets its part under a lock in the same transaction. If the asks changed in between, it is
   * evaluated again there, so the report, the reservation and the risk decision always describe exactly
   * the asks the order can be filled with.
   */
  async enter(
    userId: string,
    raw: unknown,
    correlationId: string,
    signal?: SignalSnapshotRef,
    /**
     * Extra authorization evaluated INSIDE Transaction A, after the portfolio lock and before any order
     * row exists (signal entries re-check current data rights here; R1). Throwing aborts the entry.
     */
    authorize?: (tx: Tx) => Promise<void>,
  ): Promise<TradeResult> {
    const req = PaperEntryRequest.parse(raw);
    return this.once(
      () => this.findReplay(userId, req.idempotencyKey, req),
      () => this.authorizeEntry(userId, req, correlationId, signal, authorize),
    );
  }

  private async authorizeEntry(
    userId: string,
    req: PaperEntryRequest,
    correlationId: string,
    signal: SignalSnapshotRef | undefined,
    authorize: ((tx: Tx) => Promise<void>) | undefined,
  ): Promise<Authorized | TradeResult> {
    // Clear early answer for every caller; the check inside Transaction A below is authoritative.
    await assertEntriesAllowed(this.d.db);
    await this.refuseSecondPosition(this.d.db, userId, signal);
    // A referenced forecast must be the caller's, for this market/outcome, unexpired, and carry the same
    // probability as the request (re-checked under lock inside Transaction A).
    if (req.forecastId) {
      const f = await loadForecastForEntry(
        this.d.db,
        userId,
        req.forecastId,
        req.marketId,
        req.outcomeId,
        this.d.now(),
      );
      if (!req.probability || !dec(req.probability.value).equals(dec(f.probability_yes)))
        throw new AppError(
          'VALIDATION_FAILED',
          422,
          'The entry probability must equal the referenced forecast',
          { code: 'FORECAST_MISMATCH' },
        );
    }

    const input: EntryInput = {
      ...req,
      probability: req.probability ? { value: req.probability.value } : null,
      exitConditions: req.rationale.exitConditions,
    };
    const opts = { otherSide: true, ...(signal && { monitoredStop: monitoredStop(signal) }) };
    let e = await evaluateEntry(this.evalDeps(), userId, input, opts);
    const decisionId = randomUUID();
    const decision = () => ({
      id: decisionId,
      userId,
      portfolioId: e.portfolio.id,
      purpose: 'ENTRY' as const,
      engine: req.engine,
      tradeType: req.tradeType,
      marketId: e.ctx.market.marketId,
      outcomeId: e.ctx.outcome.outcomeId,
      decision: e.risk.decision,
      reasonCodes: e.risk.reasonCodes,
      riskPolicyId: e.risk.policyId,
      riskPolicyVersion: e.risk.policyVersion,
      evaluation: {
        ...serializeEvaluation(e),
        // Which signal the inputs come from: the decision page applies the current rights of its sources.
        ...(signal && {
          signal: {
            signalId: signal.signalId,
            signalVersion: signal.signalVersion,
            actionId: signal.actionId,
          },
        }),
      },
      request: req,
    });
    const lockPortfolio = (tx: Tx) =>
      tx.query('SELECT id FROM portfolios WHERE id = $1 FOR NO KEY UPDATE', [e.portfolio.id]);
    const reject = async (): Promise<TradeResult> => {
      const earlier = await withTransaction(this.d.db, async (tx) => {
        // The same request may have been authorized meanwhile, and be the reason why nothing is left.
        await lockPortfolio(tx);
        const again = await this.findReplay(userId, req.idempotencyKey, req, undefined, tx);
        if (again) return again;
        await upsertMarket(tx, e.ctx.market);
        await insertSnapshot(tx, e.ctx.book);
        await insertDecision(tx, decision());
        await audit(tx, {
          actorType: 'USER',
          actorId: userId,
          subjectUserId: userId,
          action: 'trade.entry_rejected',
          entityType: 'trade_decision',
          entityId: decisionId,
          correlationId,
          metadata: { reasonCodes: e.risk.reasonCodes },
        });
        return null;
      });
      if (earlier) return earlier;
      throw new AppError(
        'RISK_REJECTED',
        422,
        'Trade rejected by risk controls; no order was created',
        {
          decisionId,
          reasonCodes: e.risk.reasonCodes,
          checks: e.risk.checks,
        },
      );
    };
    if (e.risk.decision === 'REJECT') return reject();

    const reportId = randomUUID();
    const orderId = randomUUID();
    const otherBook = await within(e.ctx.otherBook, OTHER_SIDE_GRACE_MS);
    const otherTaken = otherBook ? await loadTaken(this.d.db, 'BUY', otherBook.snapshotId) : [];

    let authorizedAt = this.d.now();
    let jobId = '';
    // ---- Transaction A: report + frozen snapshot + forecast + authorized order + durable execution job.
    // All commit together, BEFORE anything can reach the execution port. ----
    try {
      const earlier = await withTransaction(this.d.db, async (tx) => {
        // No entry on a market whose resolution chain has started (shared lock vs. resolution appends).
        // Taken BEFORE any trading row lock: see the lock order on lockMarketResolution.
        await lockMarketResolution(tx, e.ctx.market.marketId, 'shared');
        await assertMarketUnresolved(tx, e.ctx.market.marketId);
        // Every entry, manual or signal, is authorized here: an activation either committed first (refused
        // now) or waits until this entry is committed (and stops it before its fill).
        await lockKillSwitch(tx, 'shared');
        await assertEntriesAllowed(tx);
        // Risk reservation: serialise entries per portfolio and re-check cash/exposure net of open reservations.
        // NO KEY: an exit or a rejection of the same user holds the market row while it refers to the
        // portfolio. A plain FOR UPDATE would make it wait here, and this entry for the market: a deadlock.
        await lockPortfolio(tx);
        // The same request may have been here first. It must not compete with itself for the asks.
        const again = await this.findReplay(userId, req.idempotencyKey, req, undefined, tx);
        if (again) return again;
        await this.refuseSecondPosition(tx, userId, signal);
        if (authorize) await authorize(tx);
        await upsertMarket(tx, e.ctx.market);
        await insertSnapshot(tx, e.ctx.book);
        const { book, left } = await lockRemaining(
          tx,
          'BUY',
          e.ctx.book,
          dec(this.d.assumptions.depthHaircut),
        );
        if (!isDeepStrictEqual(left, e.asksLeft)) {
          const { bids, asks } = book;
          const ctx = { ...e.ctx, book: { ...e.ctx.book, bids, asks } };
          e = await evaluateOnBook(this.evalDeps(), tx, input, { ...e, ctx }, opts);
          if (e.risk.decision === 'REJECT') throw new RejectedUnderLock();
          authorizedAt = e.now;
        }
        const allocated = allocateLevels(left, e.order);
        const reserved = assertAccountingScale(e.expectedCost!);
        await this.recheckReservation(
          tx,
          e.portfolio.id,
          e.ctx.market.marketId,
          reserved,
          e.policy.maxMarketExposure,
        );
        if (signal) await this.recheckExitDepth(tx, e);
        const snapshot = buildDecisionSnapshot({
          e,
          allocated,
          req,
          ids: { reportId, decisionId, userId },
          assumptions: this.d.assumptions,
          signal,
          otherBook,
          otherTaken,
        });
        await insertDecision(tx, decision());
        const forecastId = await this.entryForecast(tx, userId, req, e, signal, authorizedAt);
        await this.d.reports.createEntryReport(tx, {
          forecastId,
          reportId,
          userId,
          portfolioId: e.portfolio.id,
          decisionId,
          engine: req.engine,
          tradeType: req.tradeType,
          marketId: e.ctx.market.marketId,
          outcomeId: e.ctx.outcome.outcomeId,
          schemaVersion: REPORT_SCHEMA_VERSION,
          snapshot,
          snapshotHash: snapshotHash(snapshot),
          evidence: req.rationale.evidence.map((ev) => ({
            ...ev,
            contentHash: sha256Hex(canonicalJson(ev)),
          })),
        });
        await tx.query(
          `INSERT INTO orders (id, user_id, portfolio_id, report_id, decision_id, idempotency_key, mode, purpose, market_id, outcome_id, side, order_type,
             time_in_force, limit_price, quantity, status, reserved_amount, capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version,
             fill_model_version)
           VALUES ($1,$2,$3,$4,$5,$6,'PAPER','ENTRY',$7,$8,'BUY','LIMIT',$9,$10,$11,'CREATED',$12,$13,$14,$15,$16,$17)`,
          [
            orderId,
            userId,
            e.portfolio.id,
            reportId,
            decisionId,
            req.idempotencyKey,
            e.ctx.market.marketId,
            e.ctx.outcome.outcomeId,
            req.timeInForce,
            req.limitPrice,
            req.quantity,
            reserved,
            e.ctx.profile.profileId,
            e.ctx.profile.version,
            e.ctx.feeSchedule.scheduleId,
            e.ctx.feeSchedule.version,
            PAPER_FILL_MODEL_VERSION,
          ],
        );
        // Signal linkage is part of Transaction A: it commits with the report, before any submission.
        // UNIQUE (user_id, action_id) prevents a second paper position against the same venue action.
        if (signal)
          await tx.query(
            `INSERT INTO signal_paper_links (report_id, user_id, signal_id, version, action_id) VALUES ($1, $2, $3, $4, $5)`,
            [reportId, userId, signal.signalId, signal.signalVersion, signal.actionId],
          );
        await transitionOrder(
          tx,
          orderId,
          null,
          ['CREATED', 'RISK_PENDING', 'AUTHORIZED'],
          ACTOR_SVC,
          'risk ALLOW',
          correlationId,
        );
        await insertAllocation(tx, 'BUY', orderId, e.ctx.book.snapshotId, allocated);
        jobId = await this.enqueueExecution(tx, {
          orderId,
          reportId,
          userId,
          decisionId,
          purpose: 'ENTRY',
          correlationId,
          exitReason: null,
          marketId: e.ctx.market.marketId,
          outcomeId: e.ctx.outcome.outcomeId,
          order: e.order,
          book: e.ctx.book,
          profile: e.ctx.profile,
          feeSchedule: e.ctx.feeSchedule,
          authorizedAt,
        });
        await audit(tx, {
          actorType: 'USER',
          actorId: userId,
          subjectUserId: userId,
          action: 'trade.entry_authorized',
          entityType: 'trade_report',
          entityId: reportId,
          correlationId,
        });
        return null;
      });
      if (earlier) return earlier;
    } catch (err) {
      if (err instanceof RejectedUnderLock) return reject();
      if (err instanceof AppError) throw err;
      if (
        (err as { code?: string }).code === '23505' &&
        String((err as { constraint?: string }).constraint).startsWith('signal_paper_links')
      )
        throw signalAlreadyEntered();
      await audit(this.d.db, {
        actorType: 'SYSTEM',
        actorId: null,
        subjectUserId: userId,
        action: 'trade.report_persistence_failed',
        correlationId,
        metadata: { decisionId },
      }).catch(() => undefined);
      throw new AppError(
        'REPORT_PERSISTENCE_FAILED',
        503,
        'Trade blocked: the Trade Decision Report could not be persisted, so no order was submitted',
        { decisionId },
        { cause: err },
      );
    }

    // Execution is only reachable after Transaction A committed (the job did not exist before).
    return { jobId, userId, reportId, orderId };
  }

  /**
   * The forecast this entry is based on: the referenced one (re-checked under lock: owned, same market,
   * unexpired at the authorization instant) or, for a probability entry, a new immutable forecast
   * captured in this transaction. Scalp entries without a probability carry none.
   */
  private async entryForecast(
    tx: Tx,
    userId: string,
    req: PaperEntryRequest,
    e: Awaited<ReturnType<typeof evaluateEntry>>,
    signal: SignalSnapshotRef | undefined,
    now: Date,
  ): Promise<string | null> {
    if (req.forecastId) {
      const f = await loadForecastForEntry(
        tx,
        userId,
        req.forecastId,
        e.ctx.market.marketId,
        e.ctx.outcome.outcomeId,
        now,
      );
      return f.id;
    }
    if (!req.probability) return null;
    const p = req.probability;
    const viaSignal = Boolean(signal) && p.source === 'SIGNAL_MODEL_EXPERIMENTAL';
    const { forecast } = await captureForecast(
      tx,
      userId,
      {
        // Derived from the entry's own key: unique per entry, and a replayed entry never reaches here.
        idempotencyKey: deterministicUuid(`entry-forecast:${userId}:${req.idempotencyKey}`),
        probabilityYes: p.value,
        uncertaintyLow: p.uncertaintyLow,
        uncertaintyHigh: p.uncertaintyHigh,
        evidenceIds: req.rationale.evidence.slice(0, 50).map((ev) => sha256Hex(canonicalJson(ev))),
        modelId: viaSignal ? `signal:${signal!.strategy}` : 'user-estimate',
        modelVersion: viaSignal ? signal!.modelVersion : 'manual-1',
        featureVersion: viaSignal ? signal!.featureSetVersion : null,
        strategyRef: viaSignal
          ? `${signal!.strategy}@${signal!.strategyVersion}`
          : `${req.engine}:${req.tradeType}`,
      },
      {
        now,
        source: viaSignal ? 'SIGNAL_ENTRY' : 'PAPER_ENTRY',
        type: viaSignal ? 'SIGNAL_MODEL_EXPERIMENTAL' : 'USER_ESTIMATE',
        market: e.ctx.market,
        outcome: e.ctx.outcome,
        book: e.ctx.book,
        provider: viaSignal
          ? { provider: 'SYNODOS_SIGNAL_MODEL', costUsd: '0' }
          : { provider: 'USER', costUsd: '0' },
        signal: viaSignal ? { signalId: signal!.signalId, version: signal!.signalVersion } : null,
        requestFingerprint: { entryIdempotencyKey: req.idempotencyKey },
      },
    );
    return forecast.id;
  }

  /** Durable intent: the execution job is written in the caller's (authorization) transaction. */
  private async enqueueExecution(
    tx: Tx,
    a: {
      orderId: string;
      reportId: string;
      userId: string;
      decisionId: string;
      purpose: 'ENTRY' | 'EXIT';
      correlationId: string;
      exitReason: string | null;
      marketId: string;
      outcomeId: string;
      order: OrderRequest;
      book: OrderBookSnapshot;
      profile: OrderCapabilityProfile;
      feeSchedule: FeeSchedule;
      authorizedAt: Date;
    },
  ): Promise<string> {
    const payload: ExecutionPayload = {
      orderId: a.orderId,
      reportId: a.reportId,
      userId: a.userId,
      decisionId: a.decisionId,
      purpose: a.purpose,
      correlationId: a.correlationId,
      exitReason: a.exitReason,
      marketId: a.marketId,
      outcomeId: a.outcomeId,
      order: {
        side: a.order.side,
        orderType: a.order.orderType,
        timeInForce: a.order.timeInForce,
        limitPrice: a.order.limitPrice.toFixed(),
        quantity: a.order.quantity.toFixed(),
        instrumentFamily: a.order.instrumentFamily,
      },
      bookSnapshotId: a.book.snapshotId,
      profile: a.profile,
      feeSchedule: a.feeSchedule,
      authorizedAt: a.authorizedAt.toISOString(),
      deadlineMs: this.d.executionDeadlineMs ?? 60_000,
      ...(a.purpose === 'EXIT' ? { bidsAllocated: true } : { asksAllocated: true }),
    };
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO jobs (kind, payload, dedupe_key, run_after, max_attempts, queue, priority, correlation_id)
       VALUES ('EXECUTE_PAPER_ORDER', $1, $2, $3, 5, $4, $5, $6) RETURNING id::text`,
      [
        JSON.stringify(payload),
        `paper-exec:${a.orderId}`,
        a.authorizedAt.toISOString(),
        EXEC_QUEUE,
        9,
        a.correlationId,
      ],
    );
    return rows[0]!.id;
  }

  /**
   * After the authorization transaction committed: run the job now (expedite) or leave it to the worker.
   * The answer always reflects persisted state: COMPLETED with the recorded outcome, or QUEUED (202).
   */
  private async dispatch(a: Authorized): Promise<TradeResult> {
    let collected: Collected | null = null;
    if ((this.d.executionMode ?? 'expedite') === 'expedite') {
      this.collectors.set(a.orderId, (c) => {
        collected = c;
      });
      try {
        // A concurrent claimer may hold the queue's advisory lock for a few ms: retry briefly.
        for (let i = 0; i < 5 && !collected; i += 1) {
          const out = await runJobsById(
            this.d.db,
            { EXECUTE_PAPER_ORDER: this.executionHandler },
            [a.jobId],
            this.d.now,
            { kinds: ['EXECUTE_PAPER_ORDER'], leaseMs: this.d.jobLeaseMs ?? JOB_LEASE_MS },
          );
          if (out.length > 0) break; // claimed and ran (success, retry scheduled, or stale)
          await new Promise((r) => setTimeout(r, 10 + i * 20));
        }
      } catch {
        // Database trouble after commit: the job is durable; the worker or a later drain executes it.
      } finally {
        this.collectors.delete(a.orderId);
      }
    }
    if (collected === 'SIMULATION_ERROR')
      throw new AppError('INTERNAL', 500, 'Paper simulation failed; order marked FAILED', {
        reportId: a.reportId,
      });
    return this.resultOf(this.d.db, a.userId, a.orderId);
  }

  /**
   * EXECUTE_PAPER_ORDER. At-least-once delivery, exactly-once effects:
   *  - an order that is no longer AUTHORIZED was already executed or resolved: acknowledge, do nothing;
   *  - an entry stopped by the kill switch: EXPIRE, checked again inside the fill transaction;
   *  - past the execution deadline, or once the market has a resolution event: EXPIRE (never fill a
   *    stale decision-time book). The resolution is checked again inside the fill transaction, under the
   *    shared resolution lock, so no fill can commit after a resolution event;
   *  - an order is filled with the part of the book it was allocated when it was authorized, however often
   *    and in whatever order the jobs run; one authorized by an older version, without one, EXPIRES;
   *  - otherwise simulate deterministically from the FROZEN inputs and record fills, ledger, position,
   *    report events AND the job acknowledgement in ONE fenced transaction. A crash before that commit
   *    leaves the order AUTHORIZED and the job reclaimable; the re-run recomputes the same result.
   *    transitionOrder (row lock + status check), UNIQUE (order_id, sequence) on fills and the lease fence
   *    make a duplicate fill, ledger entry or report event impossible.
   */
  private async executeQueued(job: JobRow, ctx: JobContext): Promise<JobResult> {
    const p = ExecutionPayload.parse(job.payload);
    const now = ctx.now();
    const { rows } = await this.d.db.query<{
      status: string;
      capability_profile_id: string;
      capability_version: string;
      fee_schedule_id: string;
      fee_schedule_version: string;
      fill_model_version: string | null;
    }>(
      `SELECT status, capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version, fill_model_version
         FROM orders WHERE id = $1 AND user_id = $2 AND report_id = $3`,
      [p.orderId, p.userId, p.reportId],
    );
    const ord = rows[0];
    if (!ord) throw new PermanentJobError(`order ${p.orderId} not found for this job`);
    if (ord.status !== 'AUTHORIZED') return; // already executed or resolved elsewhere: idempotent no-op
    const a = {
      userId: p.userId,
      reportId: p.reportId,
      orderId: p.orderId,
      correlationId: p.correlationId,
      purpose: p.purpose,
      marketId: p.marketId,
      outcomeId: p.outcomeId,
      exitReason: p.exitReason,
    };
    const actor = `${ACTOR_SIM} job:${job.id} attempt:${job.attempts}`;

    const expired = now.getTime() >= new Date(p.authorizedAt).getTime() + p.deadlineMs;
    const resolved = await effectiveResolution(this.d.db, p.marketId);
    const stopped = p.purpose === 'ENTRY' && (await entryOrderStopped(this.d.db, p.orderId));
    if (expired || resolved || stopped) {
      const reason = expired
        ? 'EXECUTION_DEADLINE_PASSED'
        : resolved
          ? 'MARKET_RESOLVED'
          : 'KILL_SWITCH_ENGAGED';
      return this.inTx(ctx, (tx) => this.expireOrder(tx, a, reason, actor));
    }

    const { rows: snap } = await this.d.db.query<{ book: unknown }>(
      `SELECT book FROM market_snapshots WHERE snapshot_id = $1 AND market_id = $2 AND outcome_id = $3`,
      [p.bookSnapshotId, p.marketId, p.outcomeId],
    );
    const book = snap[0] ? OrderBookSnapshot.safeParse(snap[0].book) : null;
    if (
      !book?.success ||
      p.profile.profileId !== ord.capability_profile_id ||
      p.profile.version !== ord.capability_version ||
      p.feeSchedule.scheduleId !== ord.fee_schedule_id ||
      p.feeSchedule.version !== ord.fee_schedule_version
    ) {
      // The frozen inputs do not match what was authorized: fail closed, never simulate on guesses.
      return this.inTx(ctx, (tx) =>
        this.failOrder(tx, a, 'EXECUTION_INPUT_MISMATCH', 'frozen inputs mismatch', actor),
      );
    }
    // An order keeps the rules it was authorized under; this version can only apply its own.
    if (ord.fill_model_version && ord.fill_model_version !== PAPER_FILL_MODEL_VERSION)
      return this.inTx(ctx, (tx) => this.expireOrder(tx, a, 'EXECUTION_MODEL_CHANGED', actor));
    const { side } = p.order;
    if (!(side === 'BUY' ? p.asksAllocated : p.bidsAllocated)) {
      const reason = side === 'BUY' ? 'NO_ASKS_ALLOCATED' : 'NO_BIDS_ALLOCATED';
      return this.inTx(ctx, (tx) => this.expireOrder(tx, a, reason, actor));
    }
    const allocated = await loadAllocation(this.d.db, side, p.orderId, p.bookSnapshotId);
    let sim: SimulationResult;
    try {
      sim = await this.d.execution.execute({
        order: {
          ...p.order,
          limitPrice: dec(p.order.limitPrice),
          quantity: dec(p.order.quantity),
          instrumentFamily: p.order.instrumentFamily as OrderRequest['instrumentFamily'],
        },
        book: book.data,
        allocated,
        profile: p.profile,
        feeSchedule: p.feeSchedule,
      });
    } catch (err) {
      const r = await this.inTx(ctx, (tx) =>
        this.failOrder(tx, a, 'SIMULATION_ERROR', (err as Error).message, actor),
      );
      this.collectors.get(p.orderId)?.('SIMULATION_ERROR');
      return r;
    }
    try {
      const r = await this.inTx(ctx, async (tx) => {
        // The check above ran before the simulation, so the market may have resolved since. Re-check under
        // the shared resolution lock, held until commit: a resolution either committed first (seen here:
        // EXPIRE, no fill) or its append waits until these fills are committed.
        await lockMarketResolution(tx, a.marketId, 'shared');
        if (await effectiveResolution(tx, a.marketId))
          return this.expireOrder(tx, a, 'MARKET_RESOLVED', actor);
        // The same for the kill switch, for entries only: exits must still be able to fill.
        if (a.purpose === 'ENTRY') {
          await lockKillSwitch(tx, 'shared');
          if (await entryOrderStopped(tx, a.orderId))
            return this.expireOrder(tx, a, 'KILL_SWITCH_ENGAGED', actor);
        }
        await this.recordExecution(tx, a, sim, actor);
      });
      this.collectors.get(p.orderId)?.('DONE');
      return r;
    } catch (err) {
      if (err instanceof OrderStateConflictError) return; // resolved concurrently (reconciler): no-op
      throw err; // retried with backoff: re-simulated from the same frozen inputs
    }
  }

  /** Effects + job acknowledgement in one fenced transaction. */
  private async inTx(ctx: JobContext, fn: (tx: Tx) => Promise<unknown>): Promise<JobResult> {
    await withTransaction(this.d.db, async (tx) => {
      await ctx.fence(tx);
      await fn(tx);
      await ctx.complete(tx);
    });
    return { completedInTx: true };
  }

  private async expireOrder(
    tx: Tx,
    a: { reportId: string; orderId: string; correlationId: string; purpose: 'ENTRY' | 'EXIT' },
    reason: ExpiryReason,
    actor: string,
  ): Promise<void> {
    const { rows } = await tx.query<{ status: string; user_id: string }>(
      'SELECT status, user_id FROM trade_reports WHERE id = $1 FOR UPDATE',
      [a.reportId],
    );
    await transitionOrder(tx, a.orderId, 'AUTHORIZED', ['EXPIRED'], actor, reason, a.correlationId);
    await tx.query(`UPDATE orders SET reserved_amount = 0, cancel_reason = $2 WHERE id = $1`, [
      a.orderId,
      reason,
    ]);
    const status = rows[0]!.status;
    const next =
      a.purpose === 'ENTRY' && status === 'PENDING_EXECUTION'
        ? 'CANCELLED'
        : a.purpose === 'EXIT' && status === 'CLOSING'
          ? 'OPEN'
          : status;
    if (next !== status)
      await tx.query('UPDATE trade_reports SET status = $2 WHERE id = $1', [a.reportId, next]);
    await appendReportEvent(
      tx,
      a.reportId,
      'TradeReportOrderUpdated',
      'EXECUTION',
      {
        orderId: a.orderId,
        purpose: a.purpose,
        status: 'EXPIRED',
        reason,
        reportStatus: next,
        note: EXPIRY_NOTE[reason],
      },
      ACTOR_SIM,
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: rows[0]!.user_id,
      action: 'trade.order_expired',
      entityType: 'order',
      entityId: a.orderId,
      correlationId: a.correlationId,
      metadata: { reason },
    });
  }

  private async failOrder(
    tx: Tx,
    a: { reportId: string; orderId: string; correlationId: string; purpose: 'ENTRY' | 'EXIT' },
    cancelReason: 'SIMULATION_ERROR' | 'EXECUTION_INPUT_MISMATCH',
    message: string,
    actor: string,
  ): Promise<void> {
    await tx.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [a.reportId]);
    await transitionOrder(
      tx,
      a.orderId,
      'AUTHORIZED',
      ['SUBMITTING', 'FAILED'],
      actor,
      message.slice(0, 200),
      a.correlationId,
    );
    await tx.query(`UPDATE orders SET reserved_amount = 0, cancel_reason = $2 WHERE id = $1`, [
      a.orderId,
      cancelReason,
    ]);
    if (a.purpose === 'ENTRY')
      await tx.query(`UPDATE trade_reports SET status = 'FAILED' WHERE id = $1`, [a.reportId]);
    else await tx.query(`UPDATE trade_reports SET status = 'OPEN' WHERE id = $1`, [a.reportId]);
    await appendReportEvent(
      tx,
      a.reportId,
      'TradeReportOrderUpdated',
      'EXECUTION',
      {
        orderId: a.orderId,
        status: 'FAILED',
        error:
          cancelReason === 'SIMULATION_ERROR' ? 'simulation error' : 'execution input mismatch',
      },
      ACTOR_SIM,
    );
  }

  /** Another entry may have taken the same bids since the evaluation: counted again under the lock. */
  private async recheckExitDepth(tx: Tx, e: EntryEvaluation): Promise<void> {
    const { marketId } = e.ctx.market;
    const held = await quantityInOutcome(tx, e.portfolio.id, marketId, e.ctx.outcome.outcomeId);
    const stop = e.riskInput.exitPlan.stopLoss!;
    if (
      exitDepthRatio(e.ctx.book.bids, e.order.quantity.plus(held), stop).lessThan(
        dec(e.policy.minFillRatio),
      )
    )
      throw new AppError(
        'RISK_REJECTED',
        422,
        'Trade rejected: other positions already need the same buyers',
        { reasonCodes: ['EXIT_DEPTH_AFTER_RESERVATIONS'] },
      );
  }

  private async recheckReservation(
    tx: Tx,
    portfolioId: string,
    marketId: string,
    cost: string,
    maxMarketExposure: string,
  ): Promise<void> {
    const { rows } = await tx.query<{
      cash: string;
      reserved: string;
      reserved_market: string;
      exposure: string;
    }>(
      `SELECT
         (SELECT COALESCE(SUM(amount), 0) FROM ledger_entries WHERE portfolio_id = $1) AS cash,
         (SELECT COALESCE(SUM(reserved_amount), 0) FROM orders WHERE portfolio_id = $1 AND status IN ('AUTHORIZED', 'SUBMITTING', 'UNKNOWN')) AS reserved,
         (SELECT COALESCE(SUM(reserved_amount), 0) FROM orders WHERE portfolio_id = $1 AND market_id = $2 AND status IN ('AUTHORIZED', 'SUBMITTING', 'UNKNOWN')) AS reserved_market,
         (SELECT COALESCE(SUM(cost_basis), 0) FROM positions WHERE portfolio_id = $1 AND market_id = $2 AND status = 'OPEN') AS exposure`,
      [portfolioId, marketId],
    );
    const r = rows[0]!;
    const codes: string[] = [];
    if (dec(r.cash).minus(dec(r.reserved)).lessThan(dec(cost)))
      codes.push('CAPITAL_AVAILABLE_AFTER_RESERVATIONS');
    if (
      dec(r.exposure)
        .plus(dec(r.reserved_market))
        .plus(dec(cost))
        .greaterThan(dec(maxMarketExposure))
    )
      codes.push('MARKET_EXPOSURE_AFTER_RESERVATIONS');
    if (codes.length)
      throw new AppError(
        'RISK_REJECTED',
        422,
        'Trade rejected: concurrent reservations exhaust the risk budget',
        { reasonCodes: codes },
      );
  }

  private async recordExecution(
    tx: Tx,
    a: {
      userId: string;
      reportId: string;
      orderId: string;
      correlationId: string;
      purpose: 'ENTRY' | 'EXIT';
      marketId: string;
      outcomeId: string;
      exitReason: string | null;
    },
    sim: SimulationResult,
    actor: string = ACTOR_SIM,
  ): Promise<void> {
    await tx.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [a.reportId]);
    const { rows: pf } = await tx.query<{ portfolio_id: string; currency: string }>(
      `SELECT r.portfolio_id, p.base_currency AS currency FROM trade_reports r JOIN portfolios p ON p.id = r.portfolio_id WHERE r.id = $1`,
      [a.reportId],
    );
    const portfolioId = pf[0]!.portfolio_id;
    const currency = pf[0]!.currency;
    await transitionOrder(
      tx,
      a.orderId,
      'AUTHORIZED',
      sim.statusPath,
      actor,
      sim.cancelReason,
      a.correlationId,
    );
    await tx.query(
      `UPDATE orders SET filled_quantity = $2, average_fill_price = $3, cancel_reason = $4, reserved_amount = 0 WHERE id = $1`,
      [
        a.orderId,
        assertAccountingScale(sim.filledQuantity),
        // Derived statistic: rounded deliberately to the column scale (not a ledger value).
        sim.averagePrice?.toDecimalPlaces(ACCOUNTING_SCALE).toFixed() ?? null,
        sim.cancelReason,
      ],
    );

    const { rows: posRows } = await tx.query<{
      id: string;
      quantity: string;
      cost_basis: string;
      realized_pnl: string;
      fees_paid: string;
      opened_at: Date;
    }>(
      'SELECT id, quantity, cost_basis, realized_pnl, fees_paid, opened_at FROM positions WHERE report_id = $1 FOR UPDATE',
      [a.reportId],
    );
    const existing = posRows[0];
    let pos: PositionState = existing
      ? {
          quantity: dec(existing.quantity),
          costBasis: dec(existing.cost_basis),
          realizedPnl: dec(existing.realized_pnl),
          feesPaid: dec(existing.fees_paid),
        }
      : EMPTY_POSITION;
    const side = a.purpose === 'ENTRY' ? 'BUY' : 'SELL';
    const { rows: priorFills } = await tx.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM fills WHERE report_id = $1`,
      [a.reportId],
    );
    let fillIndex = Number(priorFills[0]!.n);

    for (const f of sim.fills) {
      const feeTotal = totalFees(f.fees);
      const { rows: fr } = await tx.query<{ id: string }>(
        `INSERT INTO fills (order_id, report_id, user_id, sequence, side, price, quantity, liquidity, fees, fee_total, simulated, fill_model_version, book_snapshot_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,$12) RETURNING id`,
        [
          a.orderId,
          a.reportId,
          a.userId,
          f.sequence,
          side,
          assertAccountingScale(f.price),
          assertAccountingScale(f.quantity),
          f.liquidity,
          JSON.stringify(serializeFeeLines(f.fees)),
          assertAccountingScale(feeTotal),
          sim.modelVersion,
          sim.bookSnapshotId,
        ],
      );
      const fillId = fr[0]!.id;
      const acc = applyFill(pos, { side, price: f.price, quantity: f.quantity, fees: feeTotal });
      const gross = f.price.times(f.quantity);
      await tx.query(
        `INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, amount, realized_pnl, currency, order_id, fill_id, report_id, memo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Simulated paper fill')`,
        [
          portfolioId,
          a.userId,
          side === 'BUY' ? 'TRADE_BUY' : 'TRADE_SELL',
          assertAccountingScale(side === 'BUY' ? gross.negated() : gross),
          assertAccountingScale(acc.realizedPnlDelta),
          currency,
          a.orderId,
          fillId,
          a.reportId,
        ],
      );
      for (const line of f.fees) {
        if (line.amount.isZero()) continue;
        await tx.query(
          `INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, fee_type, amount, currency, order_id, fill_id, report_id, memo)
           VALUES ($1,$2,'FEE',$3,$4,$5,$6,$7,$8,$9)`,
          [
            portfolioId,
            a.userId,
            line.type,
            assertAccountingScale(line.amount.negated()),
            currency,
            a.orderId,
            fillId,
            a.reportId,
            line.basis,
          ],
        );
      }
      pos = acc.position;
      fillIndex += 1;
      const eventType =
        a.purpose === 'EXIT'
          ? 'TradeReportPartialExit'
          : fillIndex === 1
            ? 'TradeReportFirstFill'
            : 'TradeReportPartialFill';
      await appendReportEvent(
        tx,
        a.reportId,
        eventType,
        'EXECUTION',
        {
          fillId,
          orderId: a.orderId,
          sequence: f.sequence,
          side,
          price: f.price.toFixed(),
          quantity: f.quantity.toFixed(),
          fees: serializeFeeLines(f.fees),
          realizedPnlDelta: acc.realizedPnlDelta.toFixed(),
          simulated: true,
          fillModel: sim.modelVersion,
        },
        ACTOR_SIM,
      );
    }

    await appendReportEvent(
      tx,
      a.reportId,
      'TradeReportOrderUpdated',
      'EXECUTION',
      {
        orderId: a.orderId,
        purpose: a.purpose,
        status: sim.finalStatus,
        filledQuantity: sim.filledQuantity.toFixed(),
        remainingQuantity: sim.remainingQuantity.toFixed(),
        averageFillPrice: sim.averagePrice?.toFixed() ?? null,
        slippagePerUnit: sim.slippagePerUnit?.toFixed() ?? null,
        cancelReason: sim.cancelReason,
        bookSnapshotId: sim.bookSnapshotId,
        fillModel: sim.modelVersion,
        assumptions: {
          simulatedLatencyMs: sim.assumptions.simulatedLatencyMs,
          depthHaircut: sim.assumptions.depthHaircut.toFixed(),
        },
      },
      ACTOR_SIM,
    );

    let reportStatus: string;
    if (a.purpose === 'ENTRY') {
      if (sim.filledQuantity.greaterThan(0)) {
        await tx.query(
          `INSERT INTO positions (user_id, portfolio_id, report_id, market_id, outcome_id, quantity, cost_basis, realized_pnl, fees_paid, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'OPEN')`,
          [
            a.userId,
            portfolioId,
            a.reportId,
            a.marketId,
            a.outcomeId,
            assertAccountingScale(pos.quantity),
            assertAccountingScale(pos.costBasis),
            assertAccountingScale(pos.realizedPnl),
            assertAccountingScale(pos.feesPaid),
          ],
        );
        reportStatus = 'OPEN';
      } else {
        reportStatus = 'UNFILLED';
        await appendReportEvent(
          tx,
          a.reportId,
          'TradeReportUnfilled',
          'EXECUTION',
          { orderId: a.orderId, reason: sim.cancelReason },
          ACTOR_SIM,
        );
      }
    } else {
      const flat = pos.quantity.isZero();
      await tx.query(
        `UPDATE positions SET quantity = $2, cost_basis = $3, realized_pnl = $4, fees_paid = $5, status = $6,
           closed_at = CASE WHEN $6 = 'CLOSED' THEN now() ELSE NULL END, updated_at = now() WHERE report_id = $1`,
        [
          a.reportId,
          assertAccountingScale(pos.quantity),
          assertAccountingScale(pos.costBasis),
          assertAccountingScale(pos.realizedPnl),
          assertAccountingScale(pos.feesPaid),
          flat ? 'CLOSED' : 'OPEN',
        ],
      );
      reportStatus = flat ? 'CLOSED' : 'OPEN';
      if (flat) {
        const holdingSeconds = existing
          ? Math.round((this.d.now().getTime() - existing.opened_at.getTime()) / 1000)
          : null;
        await appendReportEvent(
          tx,
          a.reportId,
          'TradeReportClosed',
          'POST_TRADE',
          {
            exitReason: a.exitReason,
            realizedPnl: pos.realizedPnl.toFixed(),
            feesPaid: pos.feesPaid.toFixed(),
            holdingSeconds,
            note: 'Final values derived from persisted simulated fills and ledger entries.',
          },
          ACTOR_SVC,
        );
      }
    }
    await tx.query(
      `UPDATE trade_reports SET status = $2, closed_at = CASE WHEN $2 = 'CLOSED' THEN now() ELSE closed_at END WHERE id = $1`,
      [a.reportId, reportStatus],
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: a.userId,
      action: `trade.${a.purpose.toLowerCase()}_recorded`,
      entityType: 'trade_report',
      entityId: a.reportId,
      correlationId: a.correlationId,
      metadata: { orderStatus: sim.finalStatus },
    });
  }

  /** Paper exit appended to the same report. Exits are gated by evaluateExitRisk. */
  async exit(
    userId: string,
    reportId: string,
    req: PaperExitRequest,
    correlationId: string,
    /** Set when the exit is initiated by an automated monitor (attributed to it, never to the user). */
    initiator?: { system: string },
  ): Promise<TradeResult> {
    return this.once(
      () => this.findReplay(userId, req.idempotencyKey, { ...req, reportId }, reportId),
      () => this.authorizeExit(userId, reportId, req, correlationId, initiator),
    );
  }

  private async authorizeExit(
    userId: string,
    reportId: string,
    req: PaperExitRequest,
    correlationId: string,
    initiator: { system: string } | undefined,
  ): Promise<Authorized | TradeResult> {
    /** Under the lock of the report: the same request may have been here first. */
    const repeated = (tx: Tx) =>
      this.findReplay(userId, req.idempotencyKey, { ...req, reportId }, reportId, tx);
    const { rows } = await this.d.db.query<{
      status: string;
      engine: string;
      trade_type: string;
      market_id: string;
      outcome_id: string;
      portfolio_id: string;
      quantity: string | null;
    }>(
      `SELECT r.status, r.engine, r.trade_type, r.market_id, r.outcome_id, r.portfolio_id, p.quantity
         FROM trade_reports r LEFT JOIN positions p ON p.report_id = r.id WHERE r.id = $1 AND r.user_id = $2`,
      [reportId, userId],
    );
    const r = rows[0];
    if (!r) throw new AppError('NOT_FOUND', 404, 'Report not found');
    if (r.status !== 'OPEN' || !r.quantity)
      throw new AppError(
        'CONFLICT',
        409,
        `Report is ${r.status}; only OPEN positions can be exited`,
      );

    const ctx = await loadMarketContext(
      this.d.provider,
      this.d.providerTimeoutMs,
      r.market_id,
      r.outcome_id,
    );
    const now = this.d.now();
    const held = dec(r.quantity);
    const exitQty = req.quantity ? dec(req.quantity) : held;
    const order: OrderRequest = {
      side: 'SELL',
      orderType: 'LIMIT',
      timeInForce: req.timeInForce,
      limitPrice: dec(req.limitPrice),
      quantity: exitQty,
      instrumentFamily: ctx.market.instrumentFamily,
    };
    const [rights, policy] = await Promise.all([
      tradeDataRights(this.d.db, ctx.market, now),
      loadRiskPolicy(this.d.db, userId),
    ]);
    const capability = validateOrderAgainstProfile(order, ctx.profile);
    const risk = evaluateExitRisk(
      {
        mode: 'PAPER',
        now,
        marketStatus: ctx.market.status,
        bookReceivedAt: new Date(ctx.book.provenance.receivedAt),
        dataRights: rights,
        capability,
        feeScheduleKnown: ctx.feeSchedule.status === 'KNOWN',
        positionQuantity: held,
        exitQuantity: exitQty,
      },
      policy,
    );
    /** What the exit can expect of the bids, alone and after the exits before it. */
    const shareOfBids = async (tx: Tx) => {
      await insertSnapshot(tx, ctx.book);
      if (!exitQty.greaterThan(0)) return null;
      const haircut = dec(this.d.assumptions.depthHaircut);
      const { book, left } = await lockRemaining(tx, 'SELL', ctx.book, haircut);
      const allocated = allocateLevels(left, order);
      const walk = (bids: BookLevel[], share?: Decimal) =>
        walkBook(bids, 'SELL', exitQty, order.limitPrice, share);
      return {
        allocated,
        expected: walk(allocated),
        displayed: walk(book.bids, haircut),
      };
    };
    const decisionId = randomUUID();
    const decision = (expected: BookWalkResult | undefined) => ({
      id: decisionId,
      userId,
      portfolioId: r.portfolio_id,
      purpose: 'EXIT' as const,
      engine: r.engine,
      tradeType: r.trade_type,
      marketId: r.market_id,
      outcomeId: r.outcome_id,
      reasonCodes: risk.reasonCodes,
      riskPolicyId: risk.policyId,
      riskPolicyVersion: risk.policyVersion,
      evaluation: {
        label: 'PAPER / SIMULATED',
        risk,
        bookSnapshotId: ctx.book.snapshotId,
        expectedExitQuantity: ser(expected?.filledQuantity),
        expectedAveragePrice: ser(expected?.averagePrice),
      },
      request: { ...req, reportId },
    });
    if (risk.decision === 'REJECT') {
      const earlier = await withTransaction(this.d.db, async (tx) => {
        // Report row before the snapshot's bids, as below.
        await tx.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [reportId]);
        const again = await repeated(tx);
        if (again) return again;
        const share = await shareOfBids(tx);
        await insertDecision(tx, { ...decision(share?.expected), decision: 'REJECT' });
        await appendReportEvent(
          tx,
          reportId,
          'TradeReportRiskEvent',
          'EXECUTION',
          { decisionId, action: 'EXIT_REJECTED', reasonCodes: risk.reasonCodes },
          ACTOR_SVC,
        );
        return null;
      });
      if (earlier) return earlier;
      throw new AppError(
        'RISK_REJECTED',
        422,
        'Exit rejected by risk controls; no order was created',
        { decisionId, reasonCodes: risk.reasonCodes, checks: risk.checks },
      );
    }

    const orderId = randomUUID();
    const authorizedAt = this.d.now();
    let jobId = '';
    try {
      const earlier = await withTransaction(this.d.db, async (tx) => {
        // A resolved market is settled, never exited (shared lock vs. resolution appends).
        await lockMarketResolution(tx, r.market_id, 'shared');
        await assertMarketUnresolved(tx, r.market_id);
        const { rows: lock } = await tx.query<{ status: string; quantity: string | null }>(
          `SELECT r.status, p.quantity FROM trade_reports r LEFT JOIN positions p ON p.report_id = r.id WHERE r.id = $1 FOR UPDATE OF r`,
          [reportId],
        );
        const again = await repeated(tx);
        if (again) return again;
        if (
          lock[0]?.status !== 'OPEN' ||
          !lock[0].quantity ||
          dec(lock[0].quantity).lessThan(exitQty)
        ) {
          throw new AppError('CONFLICT', 409, 'Position changed concurrently; exit not submitted');
        }
        await upsertMarket(tx, ctx.market);
        const share = (await shareOfBids(tx))!;
        await insertDecision(tx, { ...decision(share.expected), decision: 'ALLOW' });
        await tx.query(
          `INSERT INTO orders (id, user_id, portfolio_id, report_id, decision_id, idempotency_key, mode, purpose, market_id, outcome_id, side, order_type,
             time_in_force, limit_price, quantity, status, capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version, fill_model_version)
           VALUES ($1,$2,$3,$4,$5,$6,'PAPER','EXIT',$7,$8,'SELL','LIMIT',$9,$10,$11,'CREATED',$12,$13,$14,$15,$16)`,
          [
            orderId,
            userId,
            r.portfolio_id,
            reportId,
            decisionId,
            req.idempotencyKey,
            r.market_id,
            r.outcome_id,
            req.timeInForce,
            req.limitPrice,
            assertAccountingScale(exitQty),
            ctx.profile.profileId,
            ctx.profile.version,
            ctx.feeSchedule.scheduleId,
            ctx.feeSchedule.version,
            PAPER_FILL_MODEL_VERSION,
          ],
        );
        await transitionOrder(
          tx,
          orderId,
          null,
          ['CREATED', 'RISK_PENDING', 'AUTHORIZED'],
          ACTOR_SVC,
          'exit risk ALLOW',
          correlationId,
        );
        await insertAllocation(tx, 'SELL', orderId, ctx.book.snapshotId, share.allocated);
        jobId = await this.enqueueExecution(tx, {
          orderId,
          reportId,
          userId,
          decisionId,
          purpose: 'EXIT',
          correlationId,
          exitReason: req.reason,
          marketId: r.market_id,
          outcomeId: r.outcome_id,
          order,
          book: ctx.book,
          profile: ctx.profile,
          feeSchedule: ctx.feeSchedule,
          authorizedAt,
        });
        await tx.query(`UPDATE trade_reports SET status = 'CLOSING' WHERE id = $1`, [reportId]);
        await appendReportEvent(
          tx,
          reportId,
          'TradeReportExitRequested',
          'EXECUTION',
          {
            orderId,
            decisionId,
            reason: req.reason,
            note: req.note,
            quantity: exitQty.toFixed(),
            limitPrice: req.limitPrice,
            timeInForce: req.timeInForce,
            fillModel: PAPER_FILL_MODEL_VERSION,
            // The remainder of a partial exit: short of bids, or were they allocated to earlier exits?
            bids: {
              snapshotId: ctx.book.snapshotId,
              displayedQuantity: ser(share.displayed.filledQuantity),
              allocatedQuantity: ser(share.expected.filledQuantity),
            },
            initiatedBy: initiator ? `system:${initiator.system}` : 'user',
          },
          initiator ? `system:${initiator.system}` : `user:${userId}`,
        );
        await audit(tx, {
          actorType: initiator ? 'SYSTEM' : 'USER',
          actorId: initiator ? null : userId,
          subjectUserId: userId,
          action: 'trade.exit_authorized',
          entityType: 'trade_report',
          entityId: reportId,
          correlationId,
          ...(initiator ? { metadata: { initiator: initiator.system, reason: req.reason } } : {}),
        });
        return null;
      });
      if (earlier) return earlier;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        'REPORT_PERSISTENCE_FAILED',
        503,
        'Exit blocked: report events could not be persisted, so no order was submitted',
        undefined,
        { cause: err },
      );
    }
    return { jobId, userId, reportId, orderId };
  }
}

export async function portfolioIdFor(db: Db, userId: string): Promise<string> {
  return (await getPortfolio(db, userId)).id;
}
