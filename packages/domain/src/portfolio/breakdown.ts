import type { BookLevel } from '../contracts/market';
import { ACCOUNTING_SCALE, assertAccountingScale, dec, Decimal, sum, ZERO } from '../decimal';
import type { FeeSchedule } from '../execution/fees';
import {
  describeExecutionModels,
  executionModelKey,
  modelsOfKey,
  type ExecutionModels,
} from '../execution/fillModels';
import { EMPTY_POSITION, markToExecutableBid, type PositionState } from './position';

/**
 * Portfolio P&L and its breakdowns (docs/next-build-plan.md §3).
 *
 * Realized P&L is already net of every fee and includes settlement corrections; an open position's cost
 * basis already contains its entry fees. So net = realized + unrealized, and fees are information only.
 */

export type UnpricedReason =
  'PRICE_UNAVAILABLE' | 'PRICE_STALE' | 'FEES_UNKNOWN' | 'DISPLAY_NOT_PERMITTED' | 'NO_BIDS';

export type PositionValuation =
  /** partial: bids could not absorb everything held in the outcome; the unsold part is worth zero. */
  | { kind: 'PRICED'; saleValue: Decimal; partial: boolean }
  | { kind: 'UNAVAILABLE'; reason: UnpricedReason };

const UNIT = new Decimal(10).pow(ACCOUNTING_SCALE);
/** A value of at most ACCOUNTING_SCALE decimals as an exact whole number of its smallest units. */
const toUnits = (v: Decimal) => {
  assertAccountingScale(v);
  return BigInt(v.times(UNIT).toFixed(0));
};
const fromUnits = (u: bigint) => dec(u).dividedBy(UNIT);

/**
 * Splits `amount` in proportion to the quantities. Exact: the parts always add up to `amount`. Units
 * that cannot be divided go to the largest remainders, then to the smaller id, never by input order.
 */
function splitByQuantity(
  amount: Decimal,
  positions: readonly { id: string; quantity: Decimal }[],
): Map<string, Decimal> {
  const total = toUnits(amount);
  const shares = positions.map((p) => ({ id: p.id, q: toUnits(p.quantity) }));
  const all = shares.reduce((a, s) => a + s.q, 0n);
  const parts = shares.map(({ id, q }) => {
    // BigInt division truncates towards zero; make it a floor so that remainders are never negative.
    const remainder = (((total * q) % all) + all) % all;
    return { id, units: (total * q - remainder) / all, remainder };
  });
  let left = total - parts.reduce((a, p) => a + p.units, 0n);
  parts.sort((a, b) =>
    a.remainder !== b.remainder ? (a.remainder > b.remainder ? -1 : 1) : a.id < b.id ? -1 : 1,
  );
  for (const p of parts) {
    if (left === 0n) break;
    p.units += 1n;
    left -= 1n;
  }
  return new Map(parts.map((p) => [p.id, fromUnits(p.units)]));
}

/**
 * What the open positions of ONE market outcome would bring now. They compete for the same bids, so their
 * combined quantity is sold into the book once and the proceeds, after exit fees, are split by quantity:
 * every contract gets the same average price. Holding one position or several of the same total size is
 * therefore worth the same. If the bids cannot absorb the combined quantity, all of them are partial.
 * Anything unknown or stale makes all of them unavailable, never zero.
 */
export function valueSharedPositions(
  positions: readonly { id: string; quantity: Decimal }[],
  quote: { bids: readonly BookLevel[]; receivedAt: string },
  fees: FeeSchedule,
  ctx: { now: Date; maxQuoteAgeMs: number },
): Map<string, PositionValuation> {
  if (new Set(positions.map((p) => p.id)).size !== positions.length)
    throw new RangeError('duplicate position id');
  if (positions.some((p) => p.quantity.lessThanOrEqualTo(0)))
    throw new RangeError('open positions must have a quantity');
  if (positions.length === 0) return new Map();
  const unavailable = (reason: UnpricedReason) =>
    new Map(positions.map((p) => [p.id, { kind: 'UNAVAILABLE' as const, reason }]));

  const age = ctx.now.getTime() - Date.parse(quote.receivedAt);
  if (!(age >= 0 && age <= ctx.maxQuoteAgeMs)) return unavailable('PRICE_STALE');
  if (fees.status !== 'KNOWN') return unavailable('FEES_UNKNOWN');
  if (quote.bids.length === 0) return unavailable('NO_BIDS');
  const sale = markToExecutableBid(
    { ...EMPTY_POSITION, quantity: sum(positions.map((p) => p.quantity)) },
    quote.bids,
    fees,
  );
  const partial = !sale.fullyLiquidatable;
  return new Map(
    [...splitByQuantity(sale.liquidationValue, positions)].map(([id, saleValue]) => [
      id,
      { kind: 'PRICED' as const, saleValue, partial },
    ]),
  );
}

export const TRADE_RESULTS = ['WIN', 'LOSS', 'BREAK_EVEN', 'OPEN', 'NO_FILL', 'PENDING'] as const;
export type TradeResult = (typeof TRADE_RESULTS)[number];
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
  /**
   * `executionModelKey` of the fills. Without fills, the model the entry was authorized under. It is a
   * group of its own if entry and exits were executed by different versions.
   */
  executionModel: string | null;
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
  /** Versions of the execution model behind this group's results; more than one: not comparable. */
  executionModels: string[];
}
export interface StrategyGroup extends BreakdownGroup {
  versions: BreakdownGroup[];
}
export interface PortfolioBreakdown {
  totals: FigureSet;
  venue: BreakdownGroup[];
  market: BreakdownGroup[];
  strategy: StrategyGroup[];
  executionModel: BreakdownGroup[];
  /** Whether all of the results above can be compared, and why not. */
  executionModels: ExecutionModels;
}

export class PortfolioInvariantError extends Error {
  constructor(
    readonly invariant: 'I1' | 'I2' | 'I3' | 'I4' | 'I6' | 'I8' | 'I11' | 'RESULT',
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

/** I1–I3: a report's ledger rows, position and corrections tell the same story. Throws otherwise. */
export function assertReportReconciles(r: ReportFacts): void {
  const cost = r.position?.costBasis ?? ZERO;
  must(
    'I1',
    r.ledgerRealized,
    (r.position?.realizedPnl ?? ZERO).plus(r.corrections),
    `realized of report ${r.reportId}`,
  );
  must('I2', r.ledgerAmount, r.ledgerRealized.minus(cost), `cash of report ${r.reportId}`);
  must('I3', r.ledgerFees, r.position?.feesPaid ?? ZERO, `fees of report ${r.reportId}`);
}

function reportFigures(r: ReportFacts, valuation: PositionValuation | undefined): FigureSet {
  assertReportReconciles(r);
  const cost = r.position?.costBasis ?? ZERO;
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
/** Of the trades that were filled: the others have no result that a model could have changed. */
const modelKeys = (rows: readonly Row[]) =>
  rows.flatMap((r) => (r.facts?.position ? [r.facts.executionModel] : []));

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
        executionModels: modelsOfKey(executionModelKey(modelKeys(members).flatMap(modelsOfKey))),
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
  const added = total(parts);
  for (const f of SUMMED) must(invariant, added[f], whole[f], `${f} by ${what}`);
  if (added.reports !== whole.reports || added.openPositions !== whole.openPositions)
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
  const executionModel = groupBy(
    rows,
    (r) => r.executionModel,
    (r) => r.executionModel!,
  ).map((g) => g.group);
  assertSame('I6', venue, totals, 'venue');
  assertSame('I6', market, totals, 'market');
  assertSame('I6', strategy, totals, 'strategy');
  assertSame('I6', executionModel, totals, 'execution model');
  return {
    totals,
    venue,
    market,
    strategy,
    executionModel,
    executionModels: describeExecutionModels(modelKeys(rows)),
  };
}
