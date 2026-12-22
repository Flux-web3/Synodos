import type { BookLevel } from '../contracts/market';
import { ZERO, type Decimal } from '../decimal';
import type { FeeSchedule } from '../execution/fees';
import { markToExecutableBid, type PositionState } from './position';

/**
 * Portfolio P&L and its breakdowns (docs/next-build-plan.md §3).
 *
 * Realized P&L is already net of every fee and includes settlement corrections; an open position's cost
 * basis already contains its entry fees. So net = realized + unrealized, and fees are information only.
 */

export type UnpricedReason =
  'PRICE_UNAVAILABLE' | 'PRICE_STALE' | 'FEES_UNKNOWN' | 'DISPLAY_NOT_PERMITTED' | 'NO_BIDS';

export type PositionValuation =
  /** partial: bids could not absorb the whole position; the unsold part is worth zero. */
  | { kind: 'PRICED'; saleValue: Decimal; partial: boolean }
  | { kind: 'UNAVAILABLE'; reason: UnpricedReason };

/** What an open position would bring now. Anything unknown or stale is unavailable, never zero. */
export function valueOpenPosition(
  position: PositionState,
  quote: { bids: readonly BookLevel[]; receivedAt: string },
  fees: FeeSchedule,
  ctx: { now: Date; maxQuoteAgeMs: number },
): PositionValuation {
  const age = ctx.now.getTime() - Date.parse(quote.receivedAt);
  if (!(age >= 0 && age <= ctx.maxQuoteAgeMs))
    return { kind: 'UNAVAILABLE', reason: 'PRICE_STALE' };
  if (fees.status !== 'KNOWN') return { kind: 'UNAVAILABLE', reason: 'FEES_UNKNOWN' };
  if (quote.bids.length === 0) return { kind: 'UNAVAILABLE', reason: 'NO_BIDS' };
  const m = markToExecutableBid(position, quote.bids, fees);
  return { kind: 'PRICED', saleValue: m.liquidationValue, partial: !m.fullyLiquidatable };
}

export type TradeResult = 'WIN' | 'LOSS' | 'BREAK_EVEN' | 'OPEN' | 'NO_FILL' | 'PENDING';
const ENDED_WITHOUT_FILL = new Set(['UNFILLED', 'CANCELLED', 'FAILED']);

/** Exactly one result per report. `realized` includes corrections, at full stored precision. */
export function tradeResult(
  status: string,
  position: { quantity: Decimal } | null,
  realized: Decimal,
): TradeResult {
  if (!position) return ENDED_WITHOUT_FILL.has(status) ? 'NO_FILL' : 'PENDING';
  if (!position.quantity.isZero()) return 'OPEN';
  if (realized.isZero()) return 'BREAK_EVEN';
  return realized.greaterThan(0) ? 'WIN' : 'LOSS';
}

/** One report's accounting facts, aggregated from the ledger BEFORE any join. */
export interface ReportFacts {
  reportId: string;
  status: string;
  venueId: string | null;
  marketId: string;
  marketLabel: string;
  /** From the frozen entry snapshot; null only if it is unreadable. */
  strategyId: string | null;
  strategyVersion: string | null;
  ledgerAmount: Decimal;
  ledgerRealized: Decimal;
  ledgerFees: Decimal;
  corrections: Decimal;
  position: PositionState | null;
}

export interface PortfolioInput {
  startingCash: Decimal;
  /** Summed over the whole ledger, independently of `reports`, so a dropped report is noticed. */
  ledger: { cash: Decimal; realized: Decimal; fees: Decimal };
  /** Ledger rows without a report, except the simulated deposit. */
  unattributed: { rows: number; amount: Decimal; realized: Decimal; fees: Decimal };
  reports: readonly ReportFacts[];
  /** By report id. An open position that is absent here has no price. */
  valuations: ReadonlyMap<string, PositionValuation>;
}

export interface FigureSet {
  reports: number;
  openPositions: number;
  unpriced: number;
  partiallyPriced: number;
  realized: Decimal;
  fees: Decimal;
  corrections: Decimal;
  openCostBasis: Decimal;
  /** null as soon as one open position has no price: a partial sum is never returned. */
  saleValue: Decimal | null;
  unrealized: Decimal | null;
  net: Decimal | null;
}
export interface BreakdownGroup extends FigureSet {
  /** null = unattributed. */
  key: string | null;
  label: string;
}
export interface StrategyGroup extends BreakdownGroup {
  versions: BreakdownGroup[];
}
export interface PortfolioBreakdown {
  totals: FigureSet;
  venue: BreakdownGroup[];
  market: BreakdownGroup[];
  strategy: StrategyGroup[];
}

export class PortfolioInvariantError extends Error {
  constructor(
    readonly invariant: 'I1' | 'I2' | 'I3' | 'I4' | 'I6' | 'I8',
    detail: string,
  ) {
    super(`Portfolio invariant ${invariant} failed: ${detail}`);
    this.name = 'PortfolioInvariantError';
  }
}
function must(
  invariant: PortfolioInvariantError['invariant'],
  a: Decimal,
  b: Decimal,
  what: string,
): void {
  if (!a.equals(b))
    throw new PortfolioInvariantError(invariant, `${what}: ${a.toFixed()} != ${b.toFixed()}`);
}

const EMPTY: FigureSet = {
  reports: 0,
  openPositions: 0,
  unpriced: 0,
  partiallyPriced: 0,
  realized: ZERO,
  fees: ZERO,
  corrections: ZERO,
  openCostBasis: ZERO,
  saleValue: ZERO,
  unrealized: ZERO,
  net: ZERO,
};
const plus = (a: Decimal | null, b: Decimal | null) => (a && b ? a.plus(b) : null);
function add(a: FigureSet, b: FigureSet): FigureSet {
  return {
    reports: a.reports + b.reports,
    openPositions: a.openPositions + b.openPositions,
    unpriced: a.unpriced + b.unpriced,
    partiallyPriced: a.partiallyPriced + b.partiallyPriced,
    realized: a.realized.plus(b.realized),
    fees: a.fees.plus(b.fees),
    corrections: a.corrections.plus(b.corrections),
    openCostBasis: a.openCostBasis.plus(b.openCostBasis),
    saleValue: plus(a.saleValue, b.saleValue),
    unrealized: plus(a.unrealized, b.unrealized),
    net: plus(a.net, b.net),
  };
}
const total = (sets: readonly FigureSet[]) => sets.reduce(add, EMPTY);

function reportFigures(r: ReportFacts, valuation: PositionValuation | undefined): FigureSet {
  const cost = r.position?.costBasis ?? ZERO;
  must(
    'I1',
    r.ledgerRealized,
    (r.position?.realizedPnl ?? ZERO).plus(r.corrections),
    `realized of report ${r.reportId}`,
  );
  must('I2', r.ledgerAmount, r.ledgerRealized.minus(cost), `cash of report ${r.reportId}`);
  must('I3', r.ledgerFees, r.position?.feesPaid ?? ZERO, `fees of report ${r.reportId}`);
  const open = !!r.position && !r.position.quantity.isZero();
  const saleValue = !open ? ZERO : valuation?.kind === 'PRICED' ? valuation.saleValue : null;
  const unrealized = saleValue && saleValue.minus(cost);
  return {
    reports: 1,
    openPositions: open ? 1 : 0,
    unpriced: saleValue ? 0 : 1,
    partiallyPriced: open && valuation?.kind === 'PRICED' && valuation.partial ? 1 : 0,
    realized: r.ledgerRealized,
    fees: r.ledgerFees,
    corrections: r.corrections,
    openCostBasis: cost,
    saleValue,
    unrealized,
    net: unrealized && r.ledgerRealized.plus(unrealized),
  };
}

interface Row {
  facts: ReportFacts | null;
  figures: FigureSet;
}

/** Groups sorted by key, unattributed last. Labels come from the first report of the group. */
function groupBy(
  rows: readonly Row[],
  key: (r: ReportFacts) => string | null,
  label: (r: ReportFacts) => string,
): { group: BreakdownGroup; rows: Row[] }[] {
  const byKey = new Map<string | null, Row[]>();
  for (const row of rows) {
    const k = row.facts ? key(row.facts) : null;
    const list = byKey.get(k);
    if (list) list.push(row);
    else byKey.set(k, [row]);
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : 1))
    .map(([k, members]) => ({
      group: {
        key: k,
        label: k === null ? 'Unattributed' : label(members[0]!.facts!),
        ...total(members.map((m) => m.figures)),
      },
      rows: members,
    }));
}

const SUMMED = ['realized', 'fees', 'corrections', 'openCostBasis'] as const;
function assertSame(
  invariant: 'I6' | 'I8',
  parts: readonly FigureSet[],
  whole: FigureSet,
  what: string,
): void {
  const sum = total(parts);
  for (const f of SUMMED) must(invariant, sum[f], whole[f], `${f} by ${what}`);
  if (sum.reports !== whole.reports || sum.openPositions !== whole.openPositions)
    throw new PortfolioInvariantError(invariant, `report count by ${what}`);
}

/** Totals and all breakdowns from one set of per-report figures. Throws if any invariant fails. */
export function computePortfolio(input: PortfolioInput): PortfolioBreakdown {
  const rows: Row[] = input.reports.map((facts) => ({
    facts,
    figures: reportFigures(facts, input.valuations.get(facts.reportId)),
  }));
  const u = input.unattributed;
  if (u.rows > 0)
    rows.push({
      facts: null,
      figures: { ...EMPTY, realized: u.realized, fees: u.fees, net: u.realized },
    });

  const totals = total(rows.map((r) => r.figures));
  must('I6', totals.realized, input.ledger.realized, 'realized against the whole ledger');
  must('I6', totals.fees, input.ledger.fees, 'fees against the whole ledger');
  must(
    'I4',
    input.ledger.cash,
    input.startingCash.plus(totals.realized).minus(totals.openCostBasis),
    'cash',
  );

  const venue = groupBy(
    rows,
    (r) => r.venueId,
    (r) => r.venueId!,
  ).map((g) => g.group);
  const market = groupBy(
    rows,
    (r) => r.marketId,
    (r) => r.marketLabel,
  ).map((g) => g.group);
  const strategy = groupBy(
    rows,
    (r) => r.strategyId,
    (r) => r.strategyId!,
  ).map(({ group, rows: members }) => {
    const versions = groupBy(
      members,
      (r) => r.strategyVersion,
      (r) => r.strategyVersion!,
    ).map((g) => g.group);
    assertSame('I8', versions, group, `version of ${group.label}`);
    return { ...group, versions };
  });
  assertSame('I6', venue, totals, 'venue');
  assertSame('I6', market, totals, 'market');
  assertSame('I6', strategy, totals, 'strategy');
  return { totals, venue, market, strategy };
}
