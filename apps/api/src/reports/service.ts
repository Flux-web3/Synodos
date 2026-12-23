import {
  dec,
  DecisionSnapshot,
  evaluateDataRights,
  markToExecutableBid,
  verifySnapshotIntegrity,
  toDecimalString,
  ZERO,
} from '@synodos/domain';
import { withTimeout, type MarketDataProvider } from '@synodos/venues';
import { audit } from '../audit';
import type { Db } from '../db/pool';
import { AppError } from '../errors';
import { loadDataRightsPolicy } from '../trading/referenceData';
import { toCsv } from './csv';
import { currentSignalRights, redactSignalDerived, type SignalRights } from './signalRedaction';
import { REPORT_REALIZED_SQL } from '../loop/marketSettlement';
import { effectiveResolution } from '../loop/resolution';

const REPORT_STATUSES = [
  'RESOLUTION_REVIEW',
  'PENDING_EXECUTION',
  'OPEN',
  'CLOSING',
  'CLOSED',
  'SETTLED',
  'UNFILLED',
  'CANCELLED',
  'FAILED',
  'RECONCILIATION_REQUIRED',
] as const;

export interface ReportListFilter {
  status?: string;
  engine?: string;
  tradeType?: string;
  marketId?: string;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
}

export class ReportService {
  constructor(
    private readonly db: Db,
    private readonly provider: MarketDataProvider,
    private readonly providerTimeoutMs: number,
    private readonly now: () => Date,
  ) {}

  async list(userId: string, f: ReportListFilter) {
    if (f.status && !REPORT_STATUSES.includes(f.status as (typeof REPORT_STATUSES)[number])) {
      throw new AppError('VALIDATION_FAILED', 400, 'Unknown status filter');
    }
    const { rows } = await this.db.query(
      `SELECT r.id, r.status, r.engine, r.trade_type, r.market_id, r.outcome_id, r.created_at, r.closed_at, m.question,
              p.quantity, p.cost_basis, ${REPORT_REALIZED_SQL}::text AS realized_pnl, p.fees_paid, r.forecast_id,
              (SELECT COALESCE(SUM(quantity), 0) FROM fills WHERE report_id = r.id AND side = 'BUY') AS entry_filled_quantity
         FROM trade_reports r JOIN markets m ON m.market_id = r.market_id LEFT JOIN positions p ON p.report_id = r.id
        WHERE r.user_id = $1
          AND ($2::text IS NULL OR r.status = $2) AND ($3::text IS NULL OR r.engine = $3)
          AND ($4::text IS NULL OR r.trade_type = $4) AND ($5::text IS NULL OR r.market_id = $5)
          AND ($6::timestamptz IS NULL OR r.created_at >= $6) AND ($7::timestamptz IS NULL OR r.created_at < $7)
        ORDER BY r.created_at DESC LIMIT $8 OFFSET $9`,
      [
        userId,
        f.status ?? null,
        f.engine ?? null,
        f.tradeType ?? null,
        f.marketId ?? null,
        f.from ?? null,
        f.to ?? null,
        f.limit,
        f.offset,
      ],
    );
    return rows.map((r) => ({
      reportId: r.id,
      label: 'PAPER / SIMULATED',
      status: r.status,
      engine: r.engine,
      tradeType: r.trade_type,
      marketId: r.market_id,
      outcomeId: r.outcome_id,
      question: r.question,
      createdAt: r.created_at,
      closedAt: r.closed_at,
      entryFilledQuantity: r.entry_filled_quantity,
      openQuantity: r.quantity,
      realizedPnl: r.realized_pnl,
      feesPaid: r.fees_paid,
      forecastId: r.forecast_id,
    }));
  }

  async decisions(userId: string, limit: number) {
    const { rows } = await this.db.query(
      `SELECT d.id, d.purpose, d.engine, d.trade_type, d.market_id, d.outcome_id, d.decision, d.reason_codes, d.risk_policy_version, d.created_at,
              r.id AS report_id
         FROM trade_decisions d LEFT JOIN trade_reports r ON r.decision_id = d.id
        WHERE d.user_id = $1 ORDER BY d.created_at DESC LIMIT $2`,
      [userId, limit],
    );
    return rows.map((d) => ({
      decisionId: d.id,
      purpose: d.purpose,
      engine: d.engine,
      tradeType: d.trade_type,
      marketId: d.market_id,
      outcomeId: d.outcome_id,
      decision: d.decision,
      reasonCodes: d.reason_codes,
      riskPolicyVersion: d.risk_policy_version,
      createdAt: d.created_at,
      reportId: d.report_id,
      // Rejected candidates are decisions, never "trades".
      classification:
        d.decision === 'REJECT'
          ? 'REJECTED_CANDIDATE'
          : d.purpose === 'ENTRY'
            ? 'AUTHORIZED_ENTRY'
            : 'AUTHORIZED_EXIT',
    }));
  }

  /** Full report: frozen pre-trade snapshot, execution records, post-trade facts. Tenant-scoped. */
  async get(
    userId: string,
    reportId: string,
    opts: { mark: boolean; signalUses?: ('DISPLAY' | 'EXPORT')[] } = { mark: true },
  ) {
    const { rows } = await this.db.query(
      `SELECT r.*, v.snapshot, v.snapshot_hash AS version_hash, v.schema_version
         FROM trade_reports r JOIN trade_report_versions v ON v.report_id = r.id AND v.version = 1
        WHERE r.id = $1 AND r.user_id = $2`,
      [reportId, userId],
    );
    const r = rows[0];
    if (!r) throw new AppError('NOT_FOUND', 404, 'Report not found');
    // Integrity is computed over the RAW stored snapshot (schema parsing would strip injected keys).
    const check = verifySnapshotIntegrity(r.snapshot, r.snapshot_hash, r.version_hash);
    const integrity = {
      storedHash: r.snapshot_hash as string,
      versionHash: r.version_hash as string,
      recomputedHash: check.recomputedHash,
      status: check.status,
      reason: check.reason,
      schemaVersion: r.schema_version as string,
    };
    const parsed = DecisionSnapshot.safeParse(r.snapshot);
    if (!parsed.success) {
      throw new AppError(
        'REPORT_INTEGRITY_FAILURE',
        500,
        'Stored report snapshot failed schema validation',
        {
          reportId,
          integrity,
        },
      );
    }
    // Signal-derived content is shown (or exported) only under the rights in force now (Workstream I).
    const signalRights: SignalRights | null = parsed.data.signal
      ? await currentSignalRights(
          this.db,
          this.now(),
          parsed.data.signal,
          opts.signalUses ?? ['DISPLAY'],
        )
      : null;
    const snapshot =
      signalRights && !signalRights.allowed ? redactSignalDerived(parsed.data) : parsed.data;

    const [orders, orderEvents, fills, events, posRows, settlements, head] = await Promise.all([
      this.db.query(
        `SELECT id, purpose, side, order_type, time_in_force, limit_price, quantity, filled_quantity, average_fill_price, status, cancel_reason,
                            capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version, created_at, updated_at
                       FROM orders WHERE report_id = $1 ORDER BY created_at`,
        [reportId],
      ),
      this.db.query(
        `SELECT e.order_id, e.from_status, e.to_status, e.reason, e.actor, e.occurred_at FROM order_events e JOIN orders o ON o.id = e.order_id
                      WHERE o.report_id = $1 ORDER BY e.id`,
        [reportId],
      ),
      this.db.query(
        `SELECT f.id, f.order_id, o.purpose, f.sequence, f.side, f.price, f.quantity, f.liquidity, f.fees, f.fee_total, f.simulated,
                            f.fill_model_version, f.book_snapshot_id, f.occurred_at
                       FROM fills f JOIN orders o ON o.id = f.order_id WHERE f.report_id = $1 ORDER BY f.occurred_at, o.created_at, f.sequence`,
        [reportId],
      ),
      this.db.query(
        `SELECT sequence, event_type, phase, payload, actor, occurred_at FROM trade_report_events WHERE report_id = $1 ORDER BY sequence`,
        [reportId],
      ),
      this.db.query(
        `SELECT id, quantity, cost_basis, realized_pnl, fees_paid, status, opened_at, closed_at FROM positions WHERE report_id = $1`,
        [reportId],
      ),
      this.db.query<{
        kind: string;
        basis: string;
        resolution_event_id: string;
        payout_target: string | null;
        payout_delta: string;
        realized_pnl_delta: string;
        created_at: Date;
      }>(
        `SELECT kind, basis, resolution_event_id, payout_target::text, payout_delta::text, realized_pnl_delta::text, created_at
           FROM market_settlements WHERE report_id = $1 ORDER BY id`,
        [reportId],
      ),
      effectiveResolution(this.db, r.market_id),
    ]);
    const corrections = settlements.rows
      .filter((x) => x.kind === 'CORRECTION')
      .reduce((a, x) => a.plus(dec(x.realized_pnl_delta)), ZERO);

    const sumBy = (
      rowsIn: { side: string; price: string; quantity: string; fee_total: string }[],
      side: string,
    ) => {
      const sel = rowsIn.filter((f) => f.side === side);
      const qty = sel.reduce((a, f) => a.plus(dec(f.quantity)), ZERO);
      const notional = sel.reduce((a, f) => a.plus(dec(f.price).times(dec(f.quantity))), ZERO);
      const fees = sel.reduce((a, f) => a.plus(dec(f.fee_total)), ZERO);
      return {
        fills: sel.length,
        quantity: toDecimalString(qty),
        notional: toDecimalString(notional),
        fees: toDecimalString(fees),
        averagePrice: qty.isZero() ? null : notional.dividedBy(qty).toFixed(6),
      };
    };
    const entry = sumBy(fills.rows, 'BUY');
    const exit = sumBy(fills.rows, 'SELL');
    const position = posRows.rows[0] ?? null;

    let mark: unknown = null;
    if (opts.mark && position && position.status === 'OPEN') {
      try {
        const book = await withTimeout(this.provider.venue, this.providerTimeoutMs, () =>
          this.provider.getOrderBook(r.market_id, r.outcome_id),
        );
        const fees = await withTimeout(this.provider.venue, this.providerTimeoutMs, () =>
          this.provider.getFeeSchedule(r.market_id),
        );
        const m = markToExecutableBid(
          {
            quantity: dec(position.quantity),
            costBasis: dec(position.cost_basis),
            realizedPnl: dec(position.realized_pnl),
            feesPaid: dec(position.fees_paid),
          },
          book.bids,
          fees,
        );
        mark = {
          kind: 'ESTIMATE — unrealized, not a fill',
          asOf: book.provenance.receivedAt,
          dataClass: book.provenance.dataClass,
          method: m.method,
          liquidationValue: toDecimalString(m.liquidationValue),
          unrealizedPnl: toDecimalString(m.unrealizedPnl),
          fullyLiquidatable: m.fullyLiquidatable,
        };
      } catch {
        mark = {
          kind: 'UNAVAILABLE',
          reason: 'Market data provider unavailable; no mark computed',
        };
      }
    }

    const expectedAvg = snapshot.order.expectedAveragePrice;
    const closedEvent = events.rows.find((e) => e.event_type === 'TradeReportClosed');
    // Realized P&L includes post-settlement corrections (the closed position itself is final).
    const realized = position ? dec(position.realized_pnl).plus(corrections) : ZERO;
    const costIn = dec(entry.notional).plus(dec(entry.fees));
    const facts: string[] = [];
    facts.push(`Entry filled ${entry.quantity} of ${snapshot.order.requestedQuantity} requested.`);
    if (expectedAvg && entry.averagePrice) {
      facts.push(
        `Actual average entry price ${entry.averagePrice} vs pre-trade estimate ${dec(expectedAvg).toFixed(6)} (difference ${dec(entry.averagePrice).minus(dec(expectedAvg)).toFixed(6)}).`,
      );
    }
    if (r.status === 'CLOSED')
      facts.push(
        `Position closed; realized net P&L ${toDecimalString(realized)} after ${toDecimalString(dec(position!.fees_paid))} in fees.`,
      );
    if (head)
      facts.push(
        head.status === 'DISPUTED'
          ? 'SYNTHETIC resolution is DISPUTED: nothing is settled until it is determined (RESOLUTION_REVIEW).'
          : `SYNTHETIC resolution ${head.status}${head.outcome_id ? ` (${head.outcome_id})` : ''} from ${head.source}; simulated outcome, not a real-world result.`,
      );
    else
      facts.push(
        snapshot.market.status === 'RESOLVED'
          ? 'Market resolved; forecast scoring is available once settlement is recorded.'
          : 'Market not resolved; probability forecast cannot be scored yet (thesis outcome INCONCLUSIVE).',
      );
    if (!corrections.isZero())
      facts.push(
        `Settlement corrected after a superseding resolution: ${toDecimalString(corrections)} posted as compensating ledger entries.`,
      );

    return {
      report: {
        reportId: r.id,
        label: 'PAPER / SIMULATED',
        mode: r.mode,
        status: r.status,
        engine: r.engine,
        tradeType: r.trade_type,
        marketId: r.market_id,
        outcomeId: r.outcome_id,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        closedAt: r.closed_at,
        narrativeStatus: r.narrative_status,
        forecastId: r.forecast_id ?? null,
      },
      integrity,
      signalRights,
      preTrade: snapshot,
      execution: {
        orders: orders.rows.map((o) => ({
          ...o,
          events: orderEvents.rows.filter((e) => e.order_id === o.id),
        })),
        fills: fills.rows,
        entry,
        exit,
      },
      postTrade: {
        position,
        mark,
        realizedPnl: position ? toDecimalString(realized) : '0',
        settlement: {
          label: 'SIMULATED OUTCOMES',
          dataClass: 'SYNTHETIC',
          resolution: head
            ? {
                eventId: head.event_id,
                status: head.status,
                outcomeId: head.outcome_id,
                source: head.source,
                resolvedAt: head.resolved_at,
              }
            : null,
          records: settlements.rows,
          correctionsRealizedPnl: toDecimalString(corrections),
        },
        feesPaid: position ? position.fees_paid : '0',
        returnOnCost:
          position && r.status === 'CLOSED' && !costIn.isZero()
            ? realized.dividedBy(costIn).toFixed(6)
            : null,
        exitReason: closedEvent?.payload?.exitReason ?? null,
        holdingSeconds: closedEvent?.payload?.holdingSeconds ?? null,
        thesisOutcome: 'INCONCLUSIVE',
        analysis: facts,
        analysisMethod:
          'Deterministic facts derived from persisted fills and ledger entries; no generated narrative.',
      },
      timeline: events.rows,
    };
  }

  private async assertExportRights(userId: string, marketId: string): Promise<void> {
    const { rows } = await this.db.query<{ venue_id: string }>(
      'SELECT venue_id FROM markets WHERE market_id = $1',
      [marketId],
    );
    const venue = rows[0]?.venue_id as Parameters<typeof loadDataRightsPolicy>[1] | undefined;
    if (!venue) throw new AppError('NOT_FOUND', 404, 'Market not found');
    const decision = evaluateDataRights(await loadDataRightsPolicy(this.db, venue), {
      venue,
      category: 'ORDER_BOOKS',
      purpose: 'EXPORT',
      form: 'NORMALIZED',
      at: this.now(),
    });
    if (decision.outcome !== 'ALLOW') {
      await audit(this.db, {
        actorType: 'USER',
        actorId: userId,
        subjectUserId: userId,
        action: 'report.export_denied',
        metadata: { venue, reasonCodes: decision.reasonCodes },
      });
      throw new AppError(
        'DATA_RIGHTS_DENIED',
        403,
        'Export blocked: venue data-rights policy does not permit export',
        decision,
      );
    }
  }

  private async recordExport(
    userId: string,
    reportId: string | null,
    format: 'JSON' | 'CSV',
    scope: 'REPORT' | 'HISTORY',
  ): Promise<void> {
    await this.db.query(
      'INSERT INTO trade_report_exports (user_id, report_id, format, scope) VALUES ($1, $2, $3, $4)',
      [userId, reportId, format, scope],
    );
    await audit(this.db, {
      actorType: 'USER',
      actorId: userId,
      subjectUserId: userId,
      action: 'report.exported',
      entityType: 'trade_report',
      entityId: reportId ?? 'history',
      metadata: { format, scope },
    });
  }

  async exportJson(userId: string, reportId: string) {
    const view = await this.get(userId, reportId, {
      mark: false,
      signalUses: ['DISPLAY', 'EXPORT'],
    });
    await this.assertExportRights(userId, view.report.marketId);
    await this.recordExport(userId, reportId, 'JSON', 'REPORT');
    if (view.signalRights && !view.signalRights.allowed)
      await audit(this.db, {
        actorType: 'USER',
        actorId: userId,
        subjectUserId: userId,
        action: 'report.export_signal_redacted',
        entityType: 'trade_report',
        entityId: reportId,
        metadata: { reasonCodes: view.signalRights.reasonCodes.slice(0, 20) },
      });
    // Redaction: internal user id is replaced; no secrets exist in reports by construction.
    const preTrade = {
      ...view.preTrade,
      identification: { ...view.preTrade.identification, userId: 'REDACTED' },
    };
    return {
      exportedAt: this.now().toISOString(),
      exportFormatVersion: 'tdr-export-v1',
      ...view,
      preTrade,
    };
  }

  async exportCsv(userId: string, reportId: string): Promise<string> {
    const view = await this.get(userId, reportId, { mark: false });
    await this.assertExportRights(userId, view.report.marketId);
    await this.recordExport(userId, reportId, 'CSV', 'REPORT');
    return toCsv(
      [
        'report_id',
        'label',
        'record_type',
        'purpose',
        'order_id',
        'sequence',
        'side',
        'price',
        'quantity',
        'fee_total',
        'fill_model',
        'book_snapshot_id',
        'occurred_at',
      ],
      view.execution.fills.map((f) => [
        view.report.reportId,
        'PAPER / SIMULATED',
        'FILL',
        f.purpose,
        f.order_id,
        f.sequence,
        f.side,
        f.price,
        f.quantity,
        f.fee_total,
        f.fill_model_version,
        f.book_snapshot_id,
        f.occurred_at,
      ]),
    );
  }

  async exportHistoryCsv(userId: string): Promise<string> {
    const list = await this.list(userId, { limit: 1000, offset: 0 });
    for (const m of new Set(list.map((l) => l.marketId))) await this.assertExportRights(userId, m);
    await this.recordExport(userId, null, 'CSV', 'HISTORY');
    return toCsv(
      [
        'report_id',
        'label',
        'status',
        'engine',
        'trade_type',
        'market_id',
        'outcome_id',
        'question',
        'created_at',
        'closed_at',
        'entry_filled_quantity',
        'open_quantity',
        'realized_pnl',
        'fees_paid',
      ],
      list.map((l) => [
        l.reportId,
        l.label,
        l.status,
        l.engine,
        l.tradeType,
        l.marketId,
        l.outcomeId,
        l.question,
        l.createdAt,
        l.closedAt,
        l.entryFilledQuantity,
        l.openQuantity,
        l.realizedPnl,
        l.feesPaid,
      ]),
    );
  }
}
