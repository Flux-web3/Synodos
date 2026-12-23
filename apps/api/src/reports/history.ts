import { z } from 'zod';
import {
  assertReportReconciles,
  dec,
  describeExecutionModels,
  PAPER_FILL_MODEL_VERSION,
  PortfolioInvariantError,
  sum,
  toDecimalString,
  TRADE_RESULTS,
  TradeType,
  ZERO,
  type ReportFacts,
  type ExecutionModels,
  type TradeResult,
  type VenueDataRightsPolicy,
  type VenueId,
} from '@synodos/domain';
import { withSnapshot, type Db, type Tx } from '../db/pool';
import { AppError } from '../errors';
import { decodeCursor, encodeCursor, filterHash } from '../intel/cursor';
import {
  REPORT_FACTS_COLUMNS,
  REPORT_FACTS_SQL,
  toReportFacts,
  type ReportFactsRow,
} from '../portfolio/reportFacts';
import { loadDataRightsPolicy } from '../trading/referenceData';
import { getPortfolio } from '../trading/repository';

export const REPORT_STATUSES = [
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

/** Selects reports whose key could not be read, shown as "Unattributed" in the portfolio breakdown. */
export const UNATTRIBUTED = '~unattributed';

const Text = z.string().min(1).max(200);
export const HistoryFilter = z.object({
  /** Always PAPER. Accepted so that a client can state it; anything else is refused. */
  mode: z.literal('PAPER').optional(),
  status: z.enum(REPORT_STATUSES).optional(),
  engine: z.enum(['PROBABILITY', 'SCALP']).optional(),
  tradeType: TradeType.optional(),
  marketId: Text.optional(),
  venue: Text.optional(),
  category: Text.optional(),
  strategy: Text.optional(),
  strategyVersion: Text.optional(),
  result: z.enum(TRADE_RESULTS).optional(),
  /** As in the portfolio breakdown: the version, or several joined by " + ". */
  executionModel: Text.optional(),
  /** Entry time: from (inclusive) up to `to` (exclusive). */
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type HistoryFilter = z.infer<typeof HistoryFilter>;

/** A version text means nothing without its strategy: two strategies may both have a "1.0". */
export const versionNeedsStrategy = (f: { strategy?: string; strategyVersion?: string }) =>
  !f.strategyVersion || !!f.strategy;
export const VERSION_NEEDS_STRATEGY = {
  path: ['strategyVersion'],
  message: 'strategyVersion needs strategy',
};

const COLUMN = {
  status: 'x.status',
  engine: 'x.engine',
  tradeType: 'x.trade_type',
  marketId: 'x.market_id',
  venue: 'x.venue_id',
  category: 'x.category',
  strategy: 'x.strategy_id',
  strategyVersion: 'x.strategy_version',
  result: 'x.result',
  executionModel: 'x.execution_model',
} as const satisfies Partial<Record<keyof HistoryFilter, string>>;

/** WHERE clause and parameters; $1 and $2 are the portfolio and the user (REPORT_FACTS_SQL). */
function matching(portfolioId: string, userId: string, f: HistoryFilter) {
  const params: unknown[] = [portfolioId, userId];
  const where: string[] = [];
  const add = (sql: (p: string) => string, value: unknown) => {
    params.push(value);
    where.push(sql(`$${params.length}`));
  };
  for (const [name, column] of Object.entries(COLUMN)) {
    const value = f[name as keyof typeof COLUMN];
    if (value === undefined) continue;
    if (value === UNATTRIBUTED) where.push(`${column} IS NULL`);
    else add((p) => `${column} = ${p}`, value);
  }
  if (f.from) add((p) => `x.created_at >= ${p}::timestamptz`, f.from);
  if (f.to) add((p) => `x.created_at < ${p}::timestamptz`, f.to);
  return { params, where, sql: () => (where.length ? `WHERE ${where.join(' AND ')}` : '') };
}

/** Full precision: a JavaScript date would cut the microseconds and make a cursor skip rows. */
const CREATED_AT_TEXT = `to_char(x.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const ORDER = 'ORDER BY x.created_at DESC, x.id DESC';
const ROW = `${REPORT_FACTS_COLUMNS}, ${CREATED_AT_TEXT} AS created_at_text, x.created_at, x.closed_at,
  x.engine, x.trade_type, x.outcome_id, x.forecast_id, x.category, x.source, x.data_class,
  x.entry_filled_quantity::text`;

interface HistoryRow extends ReportFactsRow {
  created_at_text: string;
  created_at: Date;
  closed_at: Date | null;
  engine: string;
  trade_type: string;
  outcome_id: string;
  forecast_id: string | null;
  category: string | null;
  source: string | null;
  data_class: string | null;
  entry_filled_quantity: string;
}

function toItem(r: HistoryRow) {
  const facts = toReportFacts(r);
  assertReportReconciles(facts);
  return {
    facts,
    item: {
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
      entryFilledQuantity: toDecimalString(dec(r.entry_filled_quantity)),
      openQuantity: r.quantity && toDecimalString(dec(r.quantity)),
      /** Includes settlement corrections and is net of fees. */
      realizedPnl: toDecimalString(facts.ledgerRealized),
      feesPaid: toDecimalString(facts.ledgerFees),
      forecastId: r.forecast_id,
      venue: r.venue_id,
      source: r.source,
      dataClass: r.data_class,
      category: r.category,
      strategyId: r.strategy_id,
      strategyVersion: r.strategy_version,
      executionModel: facts.executionModel,
      /** Filled by the rules that apply to new orders. If not, the result is not comparable with new ones. */
      executionModelIsCurrent: facts.executionModel === PAPER_FILL_MODEL_VERSION,
      result: r.result satisfies TradeResult,
      corrections: toDecimalString(facts.corrections),
      openCostBasis: toDecimalString(facts.position?.costBasis ?? ZERO),
    },
  };
}
export type HistoryItem = ReturnType<typeof toItem>['item'];

export interface HistoryTotals {
  reports: number;
  openPositions: number;
  realizedPnl: string;
  feesPaid: string;
  corrections: string;
  openCostBasis: string;
}

/** Totals over EVERY matching report, whatever the page. Reports that break I1–I3 are refused. */
async function readTotals(
  tx: Tx,
  m: ReturnType<typeof matching>,
): Promise<{ totals: HistoryTotals; executionModels: ExecutionModels }> {
  const { rows } = await tx.query<{
    reports: number;
    open_positions: number;
    realized: string;
    fees: string;
    corrections: string;
    cost: string;
    broken: number;
    models: (string | null)[] | null;
  }>(
    `SELECT COUNT(*)::int AS reports,
            COUNT(*) FILTER (WHERE x.quantity > 0)::int AS open_positions,
            COALESCE(SUM(x.realized), 0)::text AS realized,
            COALESCE(SUM(x.fees), 0)::text AS fees,
            COALESCE(SUM(x.corrections), 0)::text AS corrections,
            COALESCE(SUM(x.cost_basis), 0)::text AS cost,
            array_agg(DISTINCT x.execution_model) FILTER (WHERE x.quantity IS NOT NULL) AS models,
            COUNT(*) FILTER (WHERE x.realized <> COALESCE(x.realized_pnl, 0) + x.corrections
                                OR x.amount <> x.realized - COALESCE(x.cost_basis, 0)
                                OR x.fees <> COALESCE(x.fees_paid, 0))::int AS broken
       FROM ${REPORT_FACTS_SQL} x ${m.sql()}`,
    m.params,
  );
  const t = rows[0]!;
  if (t.broken > 0) throw new PortfolioInvariantError('I1', `${t.broken} matching reports`);
  return {
    totals: {
      reports: t.reports,
      openPositions: t.open_positions,
      realizedPnl: toDecimalString(dec(t.realized)),
      feesPaid: toDecimalString(dec(t.fees)),
      corrections: toDecimalString(dec(t.corrections)),
      openCostBasis: toDecimalString(dec(t.cost)),
    },
    executionModels: describeExecutionModels(t.models ?? []),
  };
}

const snapshotTime = async (tx: Tx) =>
  (await tx.query<{ at: Date }>('SELECT statement_timestamp() AS at')).rows[0]!.at.toISOString();

const CursorKey = z.tuple([z.iso.datetime(), z.uuid()]);

export interface HistoryPage {
  items: HistoryItem[];
  totals: HistoryTotals;
  /** Of all matching reports: whether the totals add up results that can be compared. */
  executionModels: ExecutionModels;
  nextCursor: string | null;
  snapshotAt: string;
}

/** Newest first. The page and its totals come from one database snapshot. */
export async function readHistoryPage(
  db: Db,
  userId: string,
  filter: HistoryFilter,
  page: { limit: number; offset: number; cursor?: string },
): Promise<HistoryPage> {
  const hash = filterHash('reports', filter);
  const key = decodeCursor(page.cursor, hash);
  const after = key && CursorKey.safeParse(key);
  if (after && !after.success) throw new AppError('VALIDATION_FAILED', 400, 'Invalid cursor');

  return withSnapshot(db, async (tx) => {
    const portfolio = await getPortfolio(tx, userId);
    const snapshotAt = await snapshotTime(tx);
    const { totals, executionModels } = await readTotals(
      tx,
      matching(portfolio.id, userId, filter),
    );

    // Ids first, then the details of these ids only: the entry snapshots are large.
    const m = matching(portfolio.id, userId, filter);
    if (after?.data) {
      m.params.push(...after.data);
      const n = m.params.length;
      m.where.push(`(x.created_at, x.id) < ($${n - 1}::timestamptz, $${n}::uuid)`);
    }
    m.params.push(page.limit + 1, page.offset);
    const { rows: ids } = await tx.query<{ id: string }>(
      `SELECT x.id FROM ${REPORT_FACTS_SQL} x ${m.sql()} ${ORDER}
        LIMIT $${m.params.length - 1} OFFSET $${m.params.length}`,
      m.params,
    );
    const shown = ids.slice(0, page.limit).map((r) => r.id);
    const { rows } = await tx.query<HistoryRow>(
      `SELECT ${ROW} FROM ${REPORT_FACTS_SQL} x WHERE x.id = ANY($3::uuid[]) ${ORDER}`,
      [portfolio.id, userId, shown],
    );
    const last = rows.at(-1);
    return {
      items: rows.map((r) => toItem(r).item),
      totals,
      executionModels,
      nextCursor:
        ids.length > page.limit && last
          ? encodeCursor([last.created_at_text, last.id], hash)
          : null,
      snapshotAt,
    };
  });
}

export interface HistoryExport {
  items: HistoryItem[];
  totals: HistoryTotals;
  snapshotAt: string;
  /** Rights policy of every venue in the export, read in the same snapshot. */
  rights: { venue: VenueId; policy: VenueDataRightsPolicy | null }[];
}

/**
 * Every matching report from ONE snapshot, without a limit. The rows are added up again and must equal
 * the totals of the same filter: an incomplete export is an error, never a shorter file.
 */
export async function readHistoryExport(
  db: Db,
  userId: string,
  filter: HistoryFilter,
): Promise<HistoryExport> {
  return withSnapshot(db, async (tx) => {
    const portfolio = await getPortfolio(tx, userId);
    const snapshotAt = await snapshotTime(tx);
    const m = matching(portfolio.id, userId, filter);
    const { totals } = await readTotals(tx, m);
    const { rows } = await tx.query<HistoryRow>(
      `SELECT ${ROW} FROM ${REPORT_FACTS_SQL} x ${m.sql()} ${ORDER}`,
      m.params,
    );
    const read = rows.map(toItem);
    assertComplete(
      read.map((r) => r.facts),
      totals,
    );
    const venues = [...new Set(rows.map((r) => r.venue_id as VenueId))];
    const rights = [];
    for (const venue of venues)
      rights.push({ venue, policy: await loadDataRightsPolicy(tx, venue) });
    return { items: read.map((r) => r.item), totals, snapshotAt, rights };
  });
}

/** I11: the exported rows are exactly the matching reports. */
function assertComplete(rows: readonly ReportFacts[], totals: HistoryTotals): void {
  const added = {
    realizedPnl: sum(rows.map((r) => r.ledgerRealized)),
    feesPaid: sum(rows.map((r) => r.ledgerFees)),
    corrections: sum(rows.map((r) => r.corrections)),
    openCostBasis: sum(rows.map((r) => r.position?.costBasis ?? ZERO)),
  };
  if (rows.length !== totals.reports)
    throw new PortfolioInvariantError('I11', `${rows.length} of ${totals.reports} rows`);
  for (const [name, value] of Object.entries(added))
    if (toDecimalString(value) !== totals[name as keyof typeof added])
      throw new PortfolioInvariantError('I11', name);
}

export interface HistoryFacets {
  venue: string[];
  category: string[];
  strategy: { id: string; versions: string[] }[];
  executionModel: string[];
}

/** The values a filter can take for this user, for the filter menus. */
export async function readHistoryFacets(db: Db, userId: string): Promise<HistoryFacets> {
  return withSnapshot(db, async (tx) => {
    const portfolio = await getPortfolio(tx, userId);
    const { rows } = await tx.query<
      Record<'venue' | 'category' | 'strategy' | 'version' | 'model', string>
    >(
      `SELECT DISTINCT COALESCE(x.venue_id, $3) AS venue, COALESCE(x.category, $3) AS category,
              COALESCE(x.strategy_id, $3) AS strategy, COALESCE(x.strategy_version, $3) AS version,
              COALESCE(x.execution_model, $3) AS model
         FROM ${REPORT_FACTS_SQL} x`,
      [portfolio.id, userId, UNATTRIBUTED],
    );
    const distinct = (values: string[]) => [...new Set(values)].sort();
    return {
      venue: distinct(rows.map((r) => r.venue)),
      category: distinct(rows.map((r) => r.category)),
      strategy: distinct(rows.map((r) => r.strategy)).map((id) => ({
        id,
        versions: distinct(rows.filter((r) => r.strategy === id).map((r) => r.version)),
      })),
      executionModel: distinct(rows.map((r) => r.model)),
    };
  });
}
