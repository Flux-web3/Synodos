import {
  dec,
  PortfolioInvariantError,
  tradeResult,
  type ReportFacts,
  type TradeResult,
} from '@synodos/domain';

/**
 * `executionModelKey` in SQL: the model or models that filled this report; if nothing was filled, the one it
 * was authorized under, from the frozen snapshot.
 */
export const executionModelSql = (reportId: string, snapshot: string) =>
  `COALESCE((SELECT string_agg(DISTINCT f.fill_model_version COLLATE "C", ' + '
                               ORDER BY f.fill_model_version COLLATE "C")
               FROM fills f WHERE f.report_id = ${reportId}), ${snapshot}->'simulation'->>'fillModel')`;

/**
 * One row per report of ONE portfolio, with its accounting figures and the keys fixed at entry. The
 * portfolio page, the trade history and the history export all read this, so they cannot disagree.
 *
 * Parameters: $1 portfolio id, $2 user id. Reports, ledger rows and corrections are grouped by report in
 * ONE pass before any join, so no join can multiply an amount. The single pass also keeps the time linear:
 * joining separate totals let PostgreSQL, when its statistics were out of date, read all of them again for
 * every report. Everything joined afterwards is found by its own unique key.
 */
export const REPORT_FACTS_SQL = `(
  SELECT s.report_id AS id, r.created_at, r.closed_at, r.status, r.engine, r.trade_type, r.market_id, r.outcome_id,
         r.forecast_id, m.venue_id, m.question,
         v.snapshot->'strategy'->>'strategyId' AS strategy_id,
         v.snapshot->'strategy'->>'strategyVersion' AS strategy_version,
         v.snapshot->'market'->>'category' AS category,
         v.snapshot->'market'->'provenance'->>'source' AS source,
         v.snapshot->'market'->'provenance'->>'dataClass' AS data_class,
         s.amount,
         s.realized,
         s.fees,
         s.corrections,
         p.quantity, p.cost_basis, p.realized_pnl, p.fees_paid,
         CASE WHEN p.report_id IS NULL THEN
                CASE WHEN r.status IN ('UNFILLED', 'CANCELLED', 'FAILED') THEN 'NO_FILL' ELSE 'PENDING' END
              WHEN p.quantity > 0 THEN 'OPEN'
              WHEN s.realized > 0 THEN 'WIN'
              WHEN s.realized < 0 THEN 'LOSS'
              ELSE 'BREAK_EVEN' END AS result,
         (SELECT COALESCE(SUM(f.quantity), 0) FROM fills f WHERE f.report_id = s.report_id AND f.side = 'BUY')
           AS entry_filled_quantity,
         ${executionModelSql('s.report_id', 'v.snapshot')} AS execution_model
    FROM (
      SELECT report_id, SUM(amount) AS amount, SUM(realized) AS realized, SUM(fees) AS fees,
             SUM(corrections) AS corrections
        FROM (
          SELECT id AS report_id, 0::numeric AS amount, 0::numeric AS realized, 0::numeric AS fees,
                 0::numeric AS corrections, 1 AS own
            FROM trade_reports WHERE portfolio_id = $1 AND user_id = $2
          UNION ALL
          SELECT report_id, amount, realized_pnl,
                 CASE WHEN entry_type = 'FEE' THEN -amount ELSE 0 END, 0, 0
            FROM ledger_entries WHERE portfolio_id = $1 AND report_id IS NOT NULL
          UNION ALL
          SELECT report_id, 0, 0, 0, realized_pnl_delta, 0
            FROM market_settlements WHERE portfolio_id = $1 AND kind = 'CORRECTION'
        ) entries
       GROUP BY report_id
      HAVING SUM(own) = 1 -- only this user's reports, whatever the other tables hold
    ) s
    JOIN trade_reports r ON r.id = s.report_id
    JOIN markets m ON m.market_id = r.market_id
    LEFT JOIN trade_report_versions v ON v.report_id = s.report_id AND v.version = 1
    LEFT JOIN positions p ON p.report_id = s.report_id
)`;

export interface ReportFactsRow {
  id: string;
  status: string;
  market_id: string;
  venue_id: string | null;
  question: string;
  strategy_id: string | null;
  strategy_version: string | null;
  execution_model: string | null;
  amount: string;
  realized: string;
  fees: string;
  corrections: string;
  quantity: string | null;
  cost_basis: string | null;
  realized_pnl: string | null;
  fees_paid: string | null;
  result: TradeResult;
}

/** Columns of ReportFactsRow; amounts as text, so no driver setting can turn them into numbers. */
export const REPORT_FACTS_COLUMNS = `x.id, x.status, x.market_id, x.venue_id, x.question, x.strategy_id,
  x.strategy_version, x.execution_model, x.amount::text, x.realized::text, x.fees::text, x.corrections::text, x.quantity::text,
  x.cost_basis::text, x.realized_pnl::text, x.fees_paid::text, x.result`;

export function toReportFacts(r: ReportFactsRow): ReportFacts {
  const facts: ReportFacts = {
    reportId: r.id,
    status: r.status,
    venueId: r.venue_id,
    marketId: r.market_id,
    marketLabel: `${r.question} · ${r.venue_id}`,
    strategyId: r.strategy_id,
    strategyVersion: r.strategy_version,
    executionModel: r.execution_model,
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
  };
  // SQL decides the result so that it can be filtered; the domain rule must agree on every row read.
  const rule = tradeResult(facts.status, facts.position, facts.ledgerRealized);
  if (rule !== r.result)
    throw new PortfolioInvariantError('RESULT', `report ${r.id}: ${r.result} != ${rule}`);
  return facts;
}
