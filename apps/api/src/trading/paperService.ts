import { randomUUID } from 'node:crypto';
import {
  type SignalSnapshotRef,
  ACCOUNTING_SCALE,
  applyFill,
  assertAccountingScale,
  canonicalJson,
  dec,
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
  type OrderRequest,
  type PaperExitRequest,
  type PaperPreviewRequest,
  type PositionState,
  type SimulationResult,
} from '@synodos/domain';
import type { MarketDataProvider } from '@synodos/venues';
import { audit } from '../audit';
import type { Db, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { AppError } from '../errors';
import {
  evaluateEntry,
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
  transitionOrder,
  upsertMarket,
  type TradeReportRepository,
} from './repository';
import { buildDecisionSnapshot } from './snapshot';

export interface PaperTradingDeps {
  db: Db;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
  execution: ExecutionPort;
  reports: TradeReportRepository;
  assumptions: PaperAssumptionsConfig;
}

export interface TradeResult {
  replayed: boolean;
  label: 'PAPER / SIMULATED';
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

export class PaperTradingService {
  constructor(private readonly d: PaperTradingDeps) {}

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
  ): Promise<TradeResult | null> {
    const { rows } = await this.d.db.query<{
      order_id: string;
      report_id: string;
      decision_id: string;
      request: unknown;
      status: string;
      filled_quantity: string;
      average_fill_price: string | null;
      cancel_reason: string | null;
      report_status: string;
    }>(
      `SELECT o.id AS order_id, o.report_id, o.decision_id, d.request, o.status, o.filled_quantity, o.average_fill_price, o.cancel_reason, r.status AS report_status
         FROM orders o JOIN trade_decisions d ON d.id = o.decision_id JOIN trade_reports r ON r.id = o.report_id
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
    return {
      replayed: true,
      label: 'PAPER / SIMULATED',
      reportId: r.report_id,
      orderId: r.order_id,
      decisionId: r.decision_id,
      reportStatus: r.report_status,
      order: {
        status: r.status,
        filledQuantity: r.filled_quantity,
        averageFillPrice: r.average_fill_price,
        cancelReason: r.cancel_reason,
      },
    };
  }

  /**
   * Paper entry. Invariant: the Trade Decision Report (skeleton + frozen snapshot) and the AUTHORIZED
   * order are committed together BEFORE the execution port is called. If that commit fails, nothing is
   * submitted.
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
    const replay = await this.findReplay(userId, req.idempotencyKey, req);
    if (replay) return replay;

    const e = await evaluateEntry(this.evalDeps(), userId, {
      ...req,
      probability: req.probability ? { value: req.probability.value } : null,
      exitConditions: req.rationale.exitConditions,
    });
    const evaluationJson = serializeEvaluation(e);
    const decisionId = randomUUID();
    const base = {
      id: decisionId,
      userId,
      portfolioId: e.portfolio.id,
      purpose: 'ENTRY' as const,
      engine: req.engine,
      tradeType: req.tradeType,
      marketId: e.ctx.market.marketId,
      outcomeId: e.ctx.outcome.outcomeId,
      reasonCodes: e.risk.reasonCodes,
      riskPolicyId: e.risk.policyId,
      riskPolicyVersion: e.risk.policyVersion,
      evaluation: evaluationJson,
      request: req,
    };

    if (e.risk.decision === 'REJECT') {
      await withTransaction(this.d.db, async (tx) => {
        await upsertMarket(tx, e.ctx.market);
        await insertSnapshot(tx, e.ctx.book);
        await insertDecision(tx, { ...base, decision: 'REJECT' });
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
      });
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
    }

    const reportId = randomUUID();
    const orderId = randomUUID();
    const snapshot = buildDecisionSnapshot({
      e,
      req,
      ids: { reportId, decisionId, userId },
      assumptions: this.d.assumptions,
      signal,
    });
    const hash = snapshotHash(snapshot);
    const reserved = e.expectedCost!;

    // ---- Transaction A: report + frozen snapshot + authorized order. Must commit before submission. ----
    try {
      await withTransaction(this.d.db, async (tx) => {
        // Risk reservation: serialise entries per portfolio and re-check cash/exposure net of open reservations.
        await tx.query('SELECT id FROM portfolios WHERE id = $1 FOR UPDATE', [e.portfolio.id]);
        if (authorize) await authorize(tx);
        await this.recheckReservation(
          tx,
          e.portfolio.id,
          e.ctx.market.marketId,
          assertAccountingScale(reserved),
          e.policy.maxMarketExposure,
        );
        await upsertMarket(tx, e.ctx.market);
        await insertSnapshot(tx, e.ctx.book);
        await insertDecision(tx, { ...base, decision: 'ALLOW' });
        await this.d.reports.createEntryReport(tx, {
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
          snapshotHash: hash,
          evidence: req.rationale.evidence.map((ev) => ({
            ...ev,
            contentHash: sha256Hex(canonicalJson(ev)),
          })),
        });
        await tx.query(
          `INSERT INTO orders (id, user_id, portfolio_id, report_id, decision_id, idempotency_key, mode, purpose, market_id, outcome_id, side, order_type,
             time_in_force, limit_price, quantity, status, reserved_amount, capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version)
           VALUES ($1,$2,$3,$4,$5,$6,'PAPER','ENTRY',$7,$8,'BUY','LIMIT',$9,$10,$11,'CREATED',$12,$13,$14,$15,$16)`,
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
            assertAccountingScale(reserved),
            e.ctx.profile.profileId,
            e.ctx.profile.version,
            e.ctx.feeSchedule.scheduleId,
            e.ctx.feeSchedule.version,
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
        await audit(tx, {
          actorType: 'USER',
          actorId: userId,
          subjectUserId: userId,
          action: 'trade.entry_authorized',
          entityType: 'trade_report',
          entityId: reportId,
          correlationId,
        });
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (
        (err as { code?: string }).code === '23505' &&
        String((err as { constraint?: string }).constraint).includes('idempotency')
      ) {
        const again = await this.findReplay(userId, req.idempotencyKey, req);
        if (again) return again;
      }
      if (
        (err as { code?: string }).code === '23505' &&
        String((err as { constraint?: string }).constraint).startsWith('signal_paper_links')
      )
        throw new AppError(
          'CONFLICT',
          409,
          'You already have a paper position for this signal venue action',
        );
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

    // ---- Submission to the paper engine: only reachable after Transaction A committed. ----
    return this.executeAndRecord({
      userId,
      reportId,
      orderId,
      decisionId,
      correlationId,
      purpose: 'ENTRY',
      ctxOrder: e.order,
      ctx: e.ctx,
      exitReason: null,
    });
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

  private async executeAndRecord(a: {
    userId: string;
    reportId: string;
    orderId: string;
    decisionId: string;
    correlationId: string;
    purpose: 'ENTRY' | 'EXIT';
    ctxOrder: OrderRequest;
    ctx: Awaited<ReturnType<typeof loadMarketContext>>;
    exitReason: string | null;
  }): Promise<TradeResult> {
    let sim: SimulationResult;
    try {
      sim = await this.d.execution.execute({
        order: a.ctxOrder,
        book: a.ctx.book,
        profile: a.ctx.profile,
        feeSchedule: a.ctx.feeSchedule,
      });
    } catch (err) {
      await withTransaction(this.d.db, async (tx) => {
        await tx.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [a.reportId]);
        await transitionOrder(
          tx,
          a.orderId,
          'AUTHORIZED',
          ['SUBMITTING', 'FAILED'],
          ACTOR_SIM,
          (err as Error).message,
          a.correlationId,
        );
        await tx.query(`UPDATE orders SET reserved_amount = 0, cancel_reason = $2 WHERE id = $1`, [
          a.orderId,
          'SIMULATION_ERROR',
        ]);
        if (a.purpose === 'ENTRY')
          await tx.query(`UPDATE trade_reports SET status = 'FAILED' WHERE id = $1`, [a.reportId]);
        else await tx.query(`UPDATE trade_reports SET status = 'OPEN' WHERE id = $1`, [a.reportId]);
        await appendReportEvent(
          tx,
          a.reportId,
          'TradeReportOrderUpdated',
          'EXECUTION',
          { orderId: a.orderId, status: 'FAILED', error: 'simulation error' },
          ACTOR_SIM,
        );
      });
      throw new AppError(
        'INTERNAL',
        500,
        'Paper simulation failed; order marked FAILED',
        { reportId: a.reportId },
        { cause: err },
      );
    }

    try {
      const reportStatus = await withTransaction(this.d.db, (tx) =>
        this.recordExecution(tx, a, sim),
      );
      return {
        replayed: false,
        label: 'PAPER / SIMULATED',
        reportId: a.reportId,
        orderId: a.orderId,
        decisionId: a.decisionId,
        reportStatus,
        order: {
          status: sim.finalStatus,
          filledQuantity: ser(sim.filledQuantity)!,
          averageFillPrice: ser(sim.averagePrice),
          cancelReason: sim.cancelReason,
        },
      };
    } catch (err) {
      // Simulation happened but could not be recorded: never pretend success, never resubmit.
      await withTransaction(this.d.db, async (tx) => {
        await tx.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [a.reportId]);
        await transitionOrder(
          tx,
          a.orderId,
          'AUTHORIZED',
          ['SUBMITTING', 'UNKNOWN'],
          ACTOR_SIM,
          'execution recording failed',
          a.correlationId,
        );
        await tx.query(
          `UPDATE trade_reports SET status = 'RECONCILIATION_REQUIRED' WHERE id = $1`,
          [a.reportId],
        );
        await appendReportEvent(
          tx,
          a.reportId,
          'TradeReportReconciliationRequired',
          'EXECUTION',
          { orderId: a.orderId, reason: 'execution recording failed' },
          ACTOR_SIM,
        );
      }).catch(() => undefined);
      throw new AppError(
        'EXECUTION_RECORDING_FAILED',
        500,
        'Execution could not be recorded; report marked RECONCILIATION_REQUIRED',
        { reportId: a.reportId },
        { cause: err },
      );
    }
  }

  private async recordExecution(
    tx: Tx,
    a: {
      userId: string;
      reportId: string;
      orderId: string;
      correlationId: string;
      purpose: 'ENTRY' | 'EXIT';
      ctx: Awaited<ReturnType<typeof loadMarketContext>>;
      exitReason: string | null;
    },
    sim: SimulationResult,
  ): Promise<string> {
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
      ACTOR_SIM,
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
            a.ctx.market.marketId,
            a.ctx.outcome.outcomeId,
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
    return reportStatus;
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
    const replay = await this.findReplay(
      userId,
      req.idempotencyKey,
      { ...req, reportId },
      reportId,
    );
    if (replay) return replay;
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
    const expected = exitQty.greaterThan(0)
      ? walkBook(ctx.book.bids, 'SELL', exitQty, order.limitPrice)
      : null;
    const decisionId = randomUUID();
    const decision = {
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
    };
    if (risk.decision === 'REJECT') {
      await withTransaction(this.d.db, async (tx) => {
        await insertSnapshot(tx, ctx.book);
        await insertDecision(tx, { ...decision, decision: 'REJECT' });
        await tx.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [reportId]);
        await appendReportEvent(
          tx,
          reportId,
          'TradeReportRiskEvent',
          'EXECUTION',
          { decisionId, action: 'EXIT_REJECTED', reasonCodes: risk.reasonCodes },
          ACTOR_SVC,
        );
      });
      throw new AppError(
        'RISK_REJECTED',
        422,
        'Exit rejected by risk controls; no order was created',
        { decisionId, reasonCodes: risk.reasonCodes, checks: risk.checks },
      );
    }

    const orderId = randomUUID();
    try {
      await withTransaction(this.d.db, async (tx) => {
        const { rows: lock } = await tx.query<{ status: string; quantity: string | null }>(
          `SELECT r.status, p.quantity FROM trade_reports r LEFT JOIN positions p ON p.report_id = r.id WHERE r.id = $1 FOR UPDATE OF r`,
          [reportId],
        );
        if (
          lock[0]?.status !== 'OPEN' ||
          !lock[0].quantity ||
          dec(lock[0].quantity).lessThan(exitQty)
        ) {
          throw new AppError('CONFLICT', 409, 'Position changed concurrently; exit not submitted');
        }
        await upsertMarket(tx, ctx.market);
        await insertSnapshot(tx, ctx.book);
        await insertDecision(tx, { ...decision, decision: 'ALLOW' });
        await tx.query(
          `INSERT INTO orders (id, user_id, portfolio_id, report_id, decision_id, idempotency_key, mode, purpose, market_id, outcome_id, side, order_type,
             time_in_force, limit_price, quantity, status, capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version)
           VALUES ($1,$2,$3,$4,$5,$6,'PAPER','EXIT',$7,$8,'SELL','LIMIT',$9,$10,$11,'CREATED',$12,$13,$14,$15)`,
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
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if ((err as { code?: string }).code === '23505') {
        const again = await this.findReplay(
          userId,
          req.idempotencyKey,
          { ...req, reportId },
          reportId,
        );
        if (again) return again;
      }
      throw new AppError(
        'REPORT_PERSISTENCE_FAILED',
        503,
        'Exit blocked: report events could not be persisted, so no order was submitted',
        undefined,
        { cause: err },
      );
    }
    return this.executeAndRecord({
      userId,
      reportId,
      orderId,
      decisionId,
      correlationId,
      purpose: 'EXIT',
      ctxOrder: order,
      ctx,
      exitReason: req.reason,
    });
  }
}

export async function portfolioIdFor(db: Db, userId: string): Promise<string> {
  return (await getPortfolio(db, userId)).id;
}
