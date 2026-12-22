import {
  dec,
  type PortfolioInput,
  type ReportFacts,
  type RiskPolicy,
  type VenueDataRightsPolicy,
  type VenueId,
} from '@synodos/domain';
import { withSnapshot, type Db } from '../db/pool';
import { loadDataRightsPolicy } from '../trading/referenceData';
import { getPortfolio, loadRiskPolicy, type PortfolioRow } from '../trading/repository';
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
  recentLedger: Record<string, unknown>[];
  riskPolicy: RiskPolicy;
  rights: VenueDataRightsPolicy | null;
}

interface ReportRow {
  id: string;
  status: string;
  market_id: string;
  venue_id: string | null;
  question: string;
  strategy_id: string | null;
  strategy_version: string | null;
  amount: string;
  realized: string;
  fees: string;
  corrections: string;
  quantity: string | null;
  cost_basis: string | null;
  realized_pnl: string | null;
  fees_paid: string | null;
}

/**
 * Everything the portfolio figures need, from ONE database snapshot. Ledger rows and corrections are
 * aggregated per report before the join, so no join can multiply an amount.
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
    const { rows: reports } = await tx.query<ReportRow>(
      `WITH led AS (
         SELECT report_id, SUM(amount) AS amount, SUM(realized_pnl) AS realized,
                -SUM(amount) FILTER (WHERE entry_type = 'FEE') AS fees
           FROM ledger_entries WHERE portfolio_id = $1 AND report_id IS NOT NULL GROUP BY report_id
       ), cor AS (
         SELECT s.report_id, SUM(s.realized_pnl_delta) AS corrections
           FROM market_settlements s JOIN trade_reports r ON r.id = s.report_id
          WHERE r.portfolio_id = $1 AND s.kind = 'CORRECTION' GROUP BY s.report_id
       )
       SELECT r.id, r.status, r.market_id, m.venue_id, m.question,
              v.snapshot->'strategy'->>'strategyId' AS strategy_id,
              v.snapshot->'strategy'->>'strategyVersion' AS strategy_version,
              COALESCE(led.amount, 0)::text AS amount,
              COALESCE(led.realized, 0)::text AS realized,
              COALESCE(led.fees, 0)::text AS fees,
              COALESCE(cor.corrections, 0)::text AS corrections,
              p.quantity::text, p.cost_basis::text, p.realized_pnl::text, p.fees_paid::text
         FROM trade_reports r
         JOIN markets m ON m.market_id = r.market_id
         LEFT JOIN trade_report_versions v ON v.report_id = r.id AND v.version = 1
         LEFT JOIN led ON led.report_id = r.id
         LEFT JOIN cor ON cor.report_id = r.id
         LEFT JOIN positions p ON p.report_id = r.id
        WHERE r.portfolio_id = $1 AND r.user_id = $2
        ORDER BY r.created_at DESC, r.id`,
      [portfolio.id, userId],
    );
    const { rows: openPositions } = await tx.query<OpenPositionDetail>(
      `SELECT p.id, p.report_id, p.market_id, p.outcome_id, p.quantity, p.cost_basis, p.realized_pnl, p.fees_paid, p.opened_at, m.question, r.engine, r.trade_type
         FROM positions p JOIN markets m ON m.market_id = p.market_id JOIN trade_reports r ON r.id = p.report_id
        WHERE p.portfolio_id = $1 AND p.quantity > 0 ORDER BY p.opened_at DESC, p.id`,
      [portfolio.id],
    );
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
        reports: reports.map(toFacts),
      },
      openPositions,
      recentLedger,
      riskPolicy,
      rights,
    };
  });
}

const toFacts = (r: ReportRow): ReportFacts => ({
  reportId: r.id,
  status: r.status,
  venueId: r.venue_id,
  marketId: r.market_id,
  marketLabel: r.question,
  strategyId: r.strategy_id,
  strategyVersion: r.strategy_version,
  ledgerAmount: dec(r.amount),
  ledgerRealized: dec(r.realized),
  ledgerFees: dec(r.fees),
  corrections: dec(r.corrections),
  position:
    r.quantity === null
      ? null
      : {
          quantity: dec(r.quantity),
          costBasis: dec(r.cost_basis!),
          realizedPnl: dec(r.realized_pnl!),
          feesPaid: dec(r.fees_paid!),
        },
});
