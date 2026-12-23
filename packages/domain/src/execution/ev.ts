import type { BookLevel } from '../contracts/market';
import { dec, floorToStep, ONE, sum, ZERO, type Decimal } from '../decimal';
import { walkBook, type FillSlice } from './book';
import { computeFees, totalFees, type FeeLine, type FeeSchedule } from './fees';
import { remainingLevels } from './sharedBook';

/** Fees for a sequence of fill slices, one fee computation per slice (matches the paper simulator). */
export function feesForSlices(schedule: FeeSchedule, slices: FillSlice[]): FeeLine[] {
  const lines = slices.flatMap((s) => computeFees(schedule, 'TAKER', s.price, s.quantity));
  return aggregateFeeLines(lines);
}

export function aggregateFeeLines(lines: FeeLine[]): FeeLine[] {
  const byType = new Map<string, FeeLine>();
  for (const line of lines) {
    const existing = byType.get(line.type);
    if (existing) existing.amount = existing.amount.plus(line.amount);
    else byType.set(line.type, { ...line });
  }
  return [...byType.values()];
}

export interface ProbabilityEntryInput {
  /** Estimated probability that the SELECTED outcome resolves true. */
  probability: Decimal;
  payoutIfTrue: Decimal;
  quantity: Decimal;
  limitPrice: Decimal;
  /** Asks of the selected outcome's own book (independent YES/NO books). */
  asks: readonly BookLevel[];
  /** Bids of the same book, for the spread diagnostic only. */
  bids: readonly BookLevel[];
  /** Asks that earlier paper entries on the same snapshot already have. Not available to this one. */
  takenAsks?: readonly BookLevel[];
  feeSchedule: FeeSchedule;
  depthHaircut?: Decimal;
}

export interface ProbabilityEntryEvaluation {
  requestedQuantity: Decimal;
  expectedFillQuantity: Decimal;
  unfilledQuantity: Decimal;
  fillRatio: Decimal;
  /** Depth-weighted expected fill price q (null if no fill possible). */
  expectedAveragePrice: Decimal | null;
  expectedNotional: Decimal;
  expectedFees: FeeLine[];
  expectedFeesTotal: Decimal;
  /** p × payout × Q_filled − notional. */
  grossEv: Decimal;
  /** grossEv − fees. Spread and impact are already inside q and are NOT subtracted again. */
  netEv: Decimal;
  netEvPerFilledUnit: Decimal | null;
  /** p × payout − q. */
  grossEdgePerUnit: Decimal | null;
  /** Probability at which net EV is zero. */
  breakEvenProbability: Decimal | null;
  maxLoss: Decimal;
  maxGain: Decimal;
  diagnostics: {
    bestAsk: Decimal | null;
    bestBid: Decimal | null;
    spread: Decimal | null;
    /** q − bestAsk: depth impact already embedded in q (diagnostic, not charged). */
    impactPerUnit: Decimal | null;
    /** bestAsk / payout: a price proxy, not a fair probability. */
    impliedProbabilityProxy: Decimal | null;
    costsChargedInNetEv: string[];
  };
}

export function evaluateProbabilityEntry(input: ProbabilityEntryInput): ProbabilityEntryEvaluation {
  const { probability, payoutIfTrue, quantity, limitPrice, feeSchedule } = input;
  if (probability.lessThan(0) || probability.greaterThan(1))
    throw new RangeError('probability must be in [0,1]');
  if (payoutIfTrue.lessThanOrEqualTo(0)) throw new RangeError('payout must be positive');
  const left = remainingLevels(input.asks, input.takenAsks ?? [], input.depthHaircut);
  const walk = walkBook(left, 'BUY', quantity, limitPrice);
  const fees = walk.slices.length ? feesForSlices(feeSchedule, walk.slices) : [];
  const feesTotal = totalFees(fees);
  const filled = walk.filledQuantity;
  const grossEv = probability.times(payoutIfTrue).times(filled).minus(walk.notional);
  const netEv = grossEv.minus(feesTotal);
  const bestAsk = input.asks[0] ? dec(input.asks[0].price) : null;
  const bestBid = input.bids[0] ? dec(input.bids[0].price) : null;
  const q = walk.averagePrice;
  return {
    requestedQuantity: quantity,
    expectedFillQuantity: filled,
    unfilledQuantity: quantity.minus(filled),
    fillRatio: filled.dividedBy(quantity),
    expectedAveragePrice: q,
    expectedNotional: walk.notional,
    expectedFees: fees,
    expectedFeesTotal: feesTotal,
    grossEv,
    netEv,
    netEvPerFilledUnit: filled.isZero() ? null : netEv.dividedBy(filled),
    grossEdgePerUnit: q ? probability.times(payoutIfTrue).minus(q) : null,
    breakEvenProbability: filled.isZero()
      ? null
      : walk.notional.plus(feesTotal).dividedBy(filled.times(payoutIfTrue)),
    maxLoss: walk.notional.plus(feesTotal),
    maxGain: filled.times(payoutIfTrue).minus(walk.notional).minus(feesTotal),
    diagnostics: {
      bestAsk,
      bestBid,
      spread: bestAsk && bestBid ? bestAsk.minus(bestBid) : null,
      impactPerUnit: q && bestAsk ? q.minus(bestAsk) : null,
      impliedProbabilityProxy: bestAsk ? bestAsk.dividedBy(payoutIfTrue) : null,
      costsChargedInNetEv: fees.map((f) => f.type),
    },
  };
}

export interface ScalpRoundTripInput {
  quantity: Decimal;
  limitPrice: Decimal;
  asks: readonly BookLevel[];
  bids: readonly BookLevel[];
  /** What earlier paper orders on the same snapshot already have of each side. */
  takenAsks?: readonly BookLevel[];
  takenBids?: readonly BookLevel[];
  targetExitPrice: Decimal;
  stopExitPrice: Decimal;
  /** USER ASSUMPTION: probability the target is reached before the stop. Optional. */
  assumedTargetProbability: Decimal | null;
  tickSize: Decimal;
  feeSchedule: FeeSchedule;
  depthHaircut?: Decimal;
}

export interface ScalpRoundTripEvaluation {
  expectedFillQuantity: Decimal;
  fillRatio: Decimal;
  entryAveragePrice: Decimal | null;
  entryNotional: Decimal;
  entryFees: FeeLine[];
  entryCost: Decimal;
  /** Net result if exited immediately into current bids — the real cost of the round trip right now. */
  immediateExitNet: Decimal | null;
  immediateExitFilledQuantity: Decimal;
  netAtTarget: Decimal;
  netAtStop: Decimal;
  /** Lowest tick price at which a full exit breaks even after both legs' fees. */
  breakEvenExitPrice: Decimal | null;
  /** Only when assumedTargetProbability provided; depends entirely on that user assumption. */
  assumptionWeightedEv: Decimal | null;
  assumptions: string[];
}

function exitNet(schedule: FeeSchedule, price: Decimal, qty: Decimal, entryCost: Decimal): Decimal {
  const fees = totalFees(computeFees(schedule, 'TAKER', price, qty));
  return price.times(qty).minus(fees).minus(entryCost);
}

export function evaluateScalpRoundTrip(input: ScalpRoundTripInput): ScalpRoundTripEvaluation {
  const { feeSchedule, tickSize } = input;
  if (!input.stopExitPrice.lessThan(input.targetExitPrice)) {
    throw new RangeError('stop exit price must be below target exit price');
  }
  const asks = remainingLevels(input.asks, input.takenAsks ?? [], input.depthHaircut);
  const bids = remainingLevels(input.bids, input.takenBids ?? [], input.depthHaircut);
  const entry = walkBook(asks, 'BUY', input.quantity, input.limitPrice);
  const entryFees = entry.slices.length ? feesForSlices(feeSchedule, entry.slices) : [];
  const entryCost = entry.notional.plus(totalFees(entryFees));
  const qty = entry.filledQuantity;

  let immediateExitNet: Decimal | null = null;
  let immediateFilled = ZERO;
  if (qty.greaterThan(0) && bids.length) {
    const exit = walkBook(bids, 'SELL', qty, ZERO);
    immediateFilled = exit.filledQuantity;
    const exitFees = exit.slices.length ? totalFees(feesForSlices(feeSchedule, exit.slices)) : ZERO;
    // Unsold remainder is valued at zero: an unexitable position is not given hypothetical value.
    immediateExitNet = exit.notional.minus(exitFees).minus(entryCost);
  }

  const netAtTarget = qty.isZero()
    ? ZERO
    : exitNet(feeSchedule, input.targetExitPrice, qty, entryCost);
  const netAtStop = qty.isZero() ? ZERO : exitNet(feeSchedule, input.stopExitPrice, qty, entryCost);

  let breakEvenExitPrice: Decimal | null = null;
  if (qty.greaterThan(0)) {
    const maxTicks = ONE.dividedBy(tickSize).floor().toNumber();
    let lo = 0;
    let hi = maxTicks;
    if (exitNet(feeSchedule, tickSize.times(hi), qty, entryCost).greaterThanOrEqualTo(0)) {
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (exitNet(feeSchedule, tickSize.times(mid), qty, entryCost).greaterThanOrEqualTo(0))
          hi = mid;
        else lo = mid + 1;
      }
      breakEvenExitPrice = tickSize.times(lo);
    }
  }

  const p = input.assumedTargetProbability;
  const assumptions = [
    'Target and stop exits are assumed to fill completely at the stated prices; in thin markets a stop does not guarantee the stop price.',
    'Exit fees are computed with the current fee schedule version.',
  ];
  if (p)
    assumptions.push(
      `Target-before-stop probability ${p.toFixed()} is a USER ASSUMPTION, not a model output.`,
    );
  return {
    expectedFillQuantity: qty,
    fillRatio: qty.dividedBy(input.quantity),
    entryAveragePrice: entry.averagePrice,
    entryNotional: entry.notional,
    entryFees,
    entryCost,
    immediateExitNet,
    immediateExitFilledQuantity: immediateFilled,
    netAtTarget,
    netAtStop,
    breakEvenExitPrice,
    assumptionWeightedEv: p ? p.times(netAtTarget).plus(ONE.minus(p).times(netAtStop)) : null,
    assumptions,
  };
}

export interface SizingInput {
  unitCost: Decimal;
  quantityStep: Decimal;
  maxPositionNotional: Decimal;
  maxLossPerTrade: Decimal;
  availableCash: Decimal;
}

export interface SizingResult {
  maxQuantity: Decimal;
  bindingConstraint: 'MAX_POSITION_NOTIONAL' | 'MAX_LOSS_PER_TRADE' | 'AVAILABLE_CASH';
  formula: string;
}

/** Conservative capped sizing (Notion 04 §5): largest step-aligned quantity within every cap. */
export function maxQuantityWithinLimits(input: SizingInput): SizingResult {
  if (input.unitCost.lessThanOrEqualTo(0)) throw new RangeError('unit cost must be positive');
  const caps: [SizingResult['bindingConstraint'], Decimal][] = [
    ['MAX_POSITION_NOTIONAL', input.maxPositionNotional],
    ['MAX_LOSS_PER_TRADE', input.maxLossPerTrade],
    ['AVAILABLE_CASH', input.availableCash],
  ];
  caps.sort((a, b) => a[1].comparedTo(b[1]));
  const [binding, cap] = caps[0]!;
  const raw = cap.lessThan(0) ? ZERO : cap.dividedBy(input.unitCost);
  return {
    maxQuantity: floorToStep(raw, input.quantityStep),
    bindingConstraint: binding,
    formula: `floor(min(maxPositionNotional, maxLossPerTrade, availableCash) / unitCost, step) = floor(${cap.toFixed()} / ${input.unitCost.toFixed()}, ${input.quantityStep.toFixed()})`,
  };
}

export { sum };
