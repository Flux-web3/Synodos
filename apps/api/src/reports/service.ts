import {
  dec,
  DecisionSnapshot,
  describeExecutionModels,
  evaluateDataRights,
  executionModelKey,
  verifySnapshotIntegrity,
  toDecimalString,
  ZERO,
  type VenueDataRightsPolicy,
  type VenueId,
} from '@synodos/domain';
import type { MarketDataProvider } from '@synodos/venues';
import { audit } from '../audit';
import { withSnapshot, type Db, type Tx } from '../db/pool';
import { AppError } from '../errors';
import { markView, valuePositions, type OpenPositionRow } from '../portfolio/valuation';
import { loadDataRightsPolicy } from '../trading/referenceData';
import { loadRiskPolicy } from '../trading/repository';
import { recentlyTakenBids } from '../trading/sharedBook';
import { toCsv } from './csv';
import { readHistoryExport, type HistoryFilter, type HistoryItem } from './history';
import {
  currentSignalRights,
  redactSignalDerived,
  redactSignalEvents,
  type SignalRights,
} from './signalRedaction';
import { scalpExitFacts } from './scalpExitFacts';
import { timelineLinks, type TimelineRow } from './timeline';
import { effectiveResolution } from '../loop/resolution';

export class ReportService {
  constructor(
    private readonly db: Db,
    private readonly provider: MarketDataProvider,
    private readonly providerTimeoutMs: number,
    private readonly now: () => Date,
  ) {}

  /**
   * Full report: frozen pre-trade snapshot, execution records, post-trade facts. Tenant-scoped. All stored
   * parts come from one database snapshot, so a settlement during the read cannot mix two states.
   */
  async get(
    userId: string,
    reportId: string,
    opts: { mark: boolean; signalUses?: ('DISPLAY' | 'EXPORT')[] } = { mark: true },
  ) {
    const stored = await withSnapshot(this.db, (tx) => this.readStored(tx, userId, reportId, opts));
    const { valuation, view } = stored;
    if (!valuation) return view;
    // Prices are fetched after the snapshot is closed. Same valuation as the portfolio page, so one
    // position never has two different estimates.
    const valued = await valuePositions(
      { provider: this.provider, timeoutMs: this.providerTimeoutMs, now: this.now },
      valuation.held,
      valuation.takenBids,
      valuation.rights,
      valuation.policy,
    );
    const { open } = valuation;
    return {
      ...view,
      postTrade: { ...view.postTrade, mark: markView(open, valued.get(open.report_id)) },
    };
  }

  private async readStored(
    tx: Tx,
    userId: string,
    reportId: string,
    opts: { mark: boolean; signalUses?: ('DISPLAY' | 'EXPORT')[] },
  ) {
    const { rows } = await tx.query(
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
          tx,
          this.now(),
          parsed.data.signal,
          opts.signalUses ?? ['DISPLAY'],
        )
      : null;
    const withheld = !!signalRights && !signalRights.allowed;
    const snapshot = withheld ? redactSignalDerived(parsed.data) : parsed.data;

    // One after the other: a connection runs one query at a time.
    const orders = await tx.query(
      `SELECT id, purpose, side, order_type, time_in_force, limit_price, quantity, filled_quantity, average_fill_price, status, cancel_reason,
                            capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version, fill_model_version,
                            created_at, updated_at
                       FROM orders WHERE report_id = $1 ORDER BY created_at`,
      [reportId],
    );
    const orderEvents = await tx.query(
      `SELECT e.order_id, e.from_status, e.to_status, e.reason, e.actor, e.occurred_at FROM order_events e JOIN orders o ON o.id = e.order_id
                      WHERE o.report_id = $1 ORDER BY e.id`,
      [reportId],
    );
    const fills = await tx.query(
      `SELECT f.id, f.order_id, o.purpose, f.sequence, f.side, f.price, f.quantity, f.liquidity, f.fees, f.fee_total, f.simulated,
                            f.fill_model_version, f.book_snapshot_id, f.occurred_at
                       FROM fills f JOIN orders o ON o.id = f.order_id WHERE f.report_id = $1 ORDER BY f.occurred_at, o.created_at, f.sequence`,
      [reportId],
    );
    const events = await tx.query<TimelineRow>(
      `SELECT sequence, event_type, phase, payload, actor, occurred_at FROM trade_report_events WHERE report_id = $1 ORDER BY sequence`,
      [reportId],
    );
    const posRows = await tx.query(
      `SELECT id, quantity, cost_basis, realized_pnl, fees_paid, status, opened_at, closed_at FROM positions WHERE report_id = $1`,
      [reportId],
    );
    const settlements = await tx.query<{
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
    );
    const head = await effectiveResolution(tx, r.market_id);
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

    const valuation = opts.mark && position ? await this.valuationInputs(tx, userId, r) : null;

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
    facts.push(...scalpExitFacts(snapshot, orders.rows, events.rows, settlements.rows));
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

    const view = {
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
        /** By whom this trade was filled, and whether that can be compared with new trades. */
        models: describeExecutionModels(
          fills.rows.length
            ? [executionModelKey(fills.rows.map((f) => f.fill_model_version as string))]
            : [],
        ),
        entry,
        exit,
      },
      postTrade: {
        position,
        mark: null as ReturnType<typeof markView> | null,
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
        feesPaid: position ? toDecimalString(dec(position.fees_paid)) : '0',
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
      timeline: (withheld ? redactSignalEvents(events.rows) : events.rows).map((e) => ({
        ...e,
        // The internal user id is not shown, not even to its owner: reports are exported and shared.
        actor: e.actor.startsWith('user:') ? 'user' : e.actor,
        links: timelineLinks(e, {
          orders: new Set(orders.rows.map((o) => o.id as string)),
          fills: new Set(fills.rows.map((f) => f.id as string)),
          settled: !!head || settlements.rows.length > 0,
        }),
      })),
    };
    return { view, valuation };
  }

  /** Every open position in the report's outcome (they compete for the same bids); null once closed. */
  private async valuationInputs(
    tx: Tx,
    userId: string,
    r: { id: string; portfolio_id: string; market_id: string; outcome_id: string },
  ) {
    const { rows: held } = await tx.query<OpenPositionRow>(
      `SELECT report_id, market_id, outcome_id, quantity, cost_basis, realized_pnl, fees_paid
         FROM positions
        WHERE user_id = $1 AND portfolio_id = $2 AND market_id = $3 AND outcome_id = $4 AND quantity > 0`,
      [userId, r.portfolio_id, r.market_id, r.outcome_id],
    );
    const open = held.find((h) => h.report_id === r.id);
    if (!open) return null;
    return {
      held,
      open,
      takenBids: await recentlyTakenBids(tx, r.portfolio_id, held),
      rights: await loadDataRightsPolicy(tx, this.provider.venue),
      policy: await loadRiskPolicy(tx, userId),
    };
  }

  private async assertExportRights(userId: string, marketId: string): Promise<void> {
    const { rows } = await this.db.query<{ venue_id: VenueId }>(
      'SELECT venue_id FROM markets WHERE market_id = $1',
      [marketId],
    );
    const venue = rows[0]?.venue_id;
    if (!venue) throw new AppError('NOT_FOUND', 404, 'Market not found');
    await this.assertVenueExport(userId, venue, await loadDataRightsPolicy(this.db, venue));
  }

  private async assertVenueExport(
    userId: string,
    venue: VenueId,
    policy: VenueDataRightsPolicy | null,
  ): Promise<void> {
    const decision = evaluateDataRights(policy, {
      venue,
      category: 'ORDER_BOOKS',
      purpose: 'EXPORT',
      form: 'NORMALIZED',
      at: this.now(),
    });
    if (decision.outcome === 'ALLOW') return;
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

  private async recordExport(
    userId: string,
    reportId: string | null,
    format: 'JSON' | 'CSV',
    scope: 'REPORT' | 'HISTORY',
    rows?: number,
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
      metadata: { format, scope, ...(rows !== undefined && { rows }) },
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
    // The internal user id is replaced, so the stored hash cannot be recomputed from the file alone.
    const preTrade = {
      ...view.preTrade,
      identification: { ...view.preTrade.identification, userId: 'REDACTED' },
    };
    return {
      exportedAt: this.now().toISOString(),
      exportFormatVersion: 'tdr-export-v1',
      redactions: ['preTrade.identification.userId', 'timeline[].actor'],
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
        'report_realized_pnl',
        'report_fees_paid',
        'venue',
        'source',
        'data_class',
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
        view.postTrade.realizedPnl,
        view.postTrade.feesPaid,
        view.preTrade.market.venue,
        view.preTrade.liquidity.bookProvenance.source,
        view.preTrade.liquidity.bookProvenance.dataClass,
      ]),
    );
  }

  /** Every report that matches the filter, from one snapshot. See readHistoryExport. */
  async exportHistoryCsv(
    userId: string,
    filter: HistoryFilter,
  ): Promise<{ csv: string; rows: number; snapshotAt: string }> {
    const history = await readHistoryExport(this.db, userId, filter);
    for (const r of history.rights) await this.assertVenueExport(userId, r.venue, r.policy);
    await this.recordExport(userId, null, 'CSV', 'HISTORY', history.items.length);
    const csv = toCsv(
      HISTORY_COLUMNS.map(([name]) => name),
      history.items.map((l) => HISTORY_COLUMNS.map(([, value]) => value(l))),
    );
    return { csv, rows: history.items.length, snapshotAt: history.snapshotAt };
  }
}

/** New columns go at the end, so that existing readers of the file keep working. */
const HISTORY_COLUMNS: [name: string, value: (l: HistoryItem) => unknown][] = [
  ['report_id', (l) => l.reportId],
  ['label', (l) => l.label],
  ['status', (l) => l.status],
  ['engine', (l) => l.engine],
  ['trade_type', (l) => l.tradeType],
  ['market_id', (l) => l.marketId],
  ['outcome_id', (l) => l.outcomeId],
  ['question', (l) => l.question],
  ['created_at', (l) => l.createdAt],
  ['closed_at', (l) => l.closedAt],
  ['entry_filled_quantity', (l) => l.entryFilledQuantity],
  ['open_quantity', (l) => l.openQuantity],
  ['realized_pnl', (l) => l.realizedPnl],
  ['fees_paid', (l) => l.feesPaid],
  ['venue', (l) => l.venue],
  ['source', (l) => l.source],
  ['data_class', (l) => l.dataClass],
  ['category', (l) => l.category],
  ['strategy', (l) => l.strategyId],
  ['strategy_version', (l) => l.strategyVersion],
  ['result', (l) => l.result],
  ['corrections_included_in_realized', (l) => l.corrections],
  ['open_cost_basis', (l) => l.openCostBasis],
  ['execution_model', (l) => l.executionModel],
  ['execution_model_is_current', (l) => l.executionModelIsCurrent],
];
