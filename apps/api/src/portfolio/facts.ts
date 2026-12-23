import {
  dec,
  type BookLevel,
  type PortfolioInput,
  type RiskPolicy,
  type VenueDataRightsPolicy,
  type VenueId,
} from '@synodos/domain';
import { withSnapshot, type Db } from '../db/pool';
import { loadDataRightsPolicy } from '../trading/referenceData';
import { getPortfolio, loadRiskPolicy, type PortfolioRow } from '../trading/repository';
import { recentlyTakenBids } from '../trading/sharedBook';
import {
  REPORT_FACTS_COLUMNS,
  REPORT_FACTS_SQL,
  toReportFacts,
  type ReportFactsRow,
} from './reportFacts';
import type { OpenPositionRow } from './valuation';

export interface OpenPositionDetail extends OpenPositionRow {
  id: string;
  opened_at: Date;
  question: string;
  engine: string;
  trade_type: string;
}

export interface PortfolioFacts {
  portfolio: PortfolioRow;
  snapshotAt: Date;
  accounting: Omit<PortfolioInput, 'valuations'>;
  openPositions: OpenPositionDetail[];
  /** Already used bids by snapshot id (`recentlyTakenBids`). */
  takenBids: Map<string, BookLevel[]>;
  recentLedger: Record<string, unknown>[];
  riskPolicy: RiskPolicy;
  rights: VenueDataRightsPolicy | null;
}

/**
 * Everything the portfolio figures need, from ONE database snapshot.
 */
export async function readPortfolioFacts(
  db: Db,
  userId: string,
  venue: VenueId,
): Promise<PortfolioFacts> {
  return withSnapshot(db, async (tx) => {
    const portfolio = await getPortfolio(tx, userId);
    const { rows: ledger } = await tx.query<{
      snapshot_at: Date;
      cash: string;
      realized: string;
      fees: string;
      other_rows: number;
      other_amount: string;
      other_realized: string;
      other_fees: string;
    }>(
      `SELECT statement_timestamp() AS snapshot_at,
              COALESCE(SUM(amount), 0)::text AS cash,
              COALESCE(SUM(realized_pnl), 0)::text AS realized,
              COALESCE(-SUM(amount) FILTER (WHERE entry_type = 'FEE'), 0)::text AS fees,
              COUNT(*) FILTER (WHERE other)::int AS other_rows,
              COALESCE(SUM(amount) FILTER (WHERE other), 0)::text AS other_amount,
              COALESCE(SUM(realized_pnl) FILTER (WHERE other), 0)::text AS other_realized,
              COALESCE(-SUM(amount) FILTER (WHERE other AND entry_type = 'FEE'), 0)::text AS other_fees
         FROM (SELECT *, report_id IS NULL AND entry_type <> 'SIMULATED_DEPOSIT' AS other
                 FROM ledger_entries WHERE portfolio_id = $1) l`,
      [portfolio.id],
    );
    const { rows: reports } = await tx.query<ReportFactsRow>(
      `SELECT ${REPORT_FACTS_COLUMNS} FROM ${REPORT_FACTS_SQL} x ORDER BY x.created_at DESC, x.id`,
      [portfolio.id, userId],
    );
    const { rows: openPositions } = await tx.query<OpenPositionDetail>(
      `SELECT p.id, p.report_id, p.market_id, p.outcome_id, p.quantity, p.cost_basis, p.realized_pnl, p.fees_paid, p.opened_at, m.question, r.engine, r.trade_type
         FROM positions p JOIN markets m ON m.market_id = p.market_id JOIN trade_reports r ON r.id = p.report_id
        WHERE p.portfolio_id = $1 AND p.quantity > 0 ORDER BY p.opened_at DESC, p.id`,
      [portfolio.id],
    );
    const takenBids = await recentlyTakenBids(tx, portfolio.id, openPositions);
    const { rows: recentLedger } = await tx.query(
      `SELECT id, entry_type, fee_type, amount, realized_pnl, currency, report_id, memo, created_at FROM ledger_entries
        WHERE portfolio_id = $1 ORDER BY id DESC LIMIT 50`,
      [portfolio.id],
    );
    const riskPolicy = await loadRiskPolicy(tx, userId);
    const rights = await loadDataRightsPolicy(tx, venue);

    const l = ledger[0]!;
    return {
      portfolio,
      snapshotAt: l.snapshot_at,
      accounting: {
        startingCash: dec(portfolio.starting_cash),
        ledger: { cash: dec(l.cash), realized: dec(l.realized), fees: dec(l.fees) },
        unattributed: {
          rows: l.other_rows,
          amount: dec(l.other_amount),
          realized: dec(l.other_realized),
          fees: dec(l.other_fees),
        },
        reports: reports.map(toReportFacts),
      },
      openPositions,
      takenBids,
      recentLedger,
      riskPolicy,
      rights,
    };
  });
}
