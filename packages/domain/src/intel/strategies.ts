import { Decimal, ONE, ZERO, dec } from '../decimal';
import type { BookLevel, PricePoint } from '../contracts/market';
import type { FeeSchedule } from '../execution/fees';
import { evaluateProbabilityEntry, evaluateScalpRoundTrip } from '../execution/ev';
import { entryLossStop, exitDepthRatio, protectiveStop } from '../strategy/protectiveStop';
import type { Comparator } from './eventSemantics';

/**
 * Strategy engines (Notion 04, 17 §2). Probability/value and Price-scalp are DISTINCT: value asks whether
 * the model probability beats executable pricing after costs; scalp asks whether the contract PRICE may
 * move before resolution. A low contract price is never treated as evidence of value.
 */

export const PROBABILITY_MODEL_VERSION = 'threshold-lognormal-v1-experimental';
export const VALUE_STRATEGY_VERSION = 'probability-value-v2';
/** Loss per contract, before fees, at which a value position is sold; and its least distance to the bid. */
export const VALUE_STOP = { distance: '0.10', minTicksBelowBid: 1 } as const;
/** v2: the stop is measured from the bid (v1 measured it from the ask, see protectiveStop). */
export const SCALP_STRATEGY_VERSION = 'price-scalp-momentum-v2';

// ---------------------------------------------------------------------------------------------------
// Probability model (experimental, NOT calibrated)
// ---------------------------------------------------------------------------------------------------

/** erf via Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7), in Decimal arithmetic. */
function erf(x: Decimal): Decimal {
  const sign = x.isNegative() ? -1 : 1;
  const ax = x.abs();
  const t = ONE.dividedBy(ONE.plus(dec('0.3275911').times(ax)));
  const poly = [
    dec('0.254829592'),
    dec('-0.284496736'),
    dec('1.421413741'),
    dec('-1.453152027'),
    dec('1.061405429'),
  ];
  let acc = ZERO;
  for (let i = poly.length - 1; i >= 0; i -= 1) acc = acc.plus(poly[i]!).times(t);
  const y = ONE.minus(acc.times(ax.pow(2).negated().exp()));
  return sign < 0 ? y.negated() : y;
}
export const normalCdf = (x: Decimal) =>
  dec('0.5').times(ONE.plus(erf(x.dividedBy(new Decimal(2).sqrt()))));

export interface ThresholdModelInput {
  spot: Decimal;
  threshold: Decimal;
  comparator: Comparator;
  /** Realized volatility per sqrt(second) of the reference instrument. */
  volPerSqrtSecond: Decimal;
  secondsToObservation: number;
  /** Bars used to estimate volatility (drives the uncertainty band). */
  sampleSize: number;
}

export interface ProbabilityEstimate {
  pYes: Decimal;
  low: Decimal;
  high: Decimal;
  method: string;
  experimental: true;
}

/**
 * P(observed value beats the threshold at the observation instant) under a zero-drift lognormal walk.
 * Uncertainty combines the volatility estimate's standard error (σ/√(2(n−1))) with a fixed model-risk
 * widening of ±0.03. EXPERIMENTAL: not calibrated against outcomes; the UI must say so.
 */
export function thresholdProbability(i: ThresholdModelInput): ProbabilityEstimate {
  if (i.secondsToObservation <= 0) throw new RangeError('observation instant has passed');
  if (i.spot.lessThanOrEqualTo(0) || i.threshold.lessThanOrEqualTo(0))
    throw new RangeError('prices must be positive');
  const tau = new Decimal(i.secondsToObservation);
  const at = (sigma: Decimal) => {
    const s = sigma.times(tau.sqrt());
    if (s.isZero()) return i.spot.greaterThan(i.threshold) ? ONE : ZERO;
    const d = i.spot.dividedBy(i.threshold).ln().minus(s.pow(2).dividedBy(2)).dividedBy(s);
    const above = normalCdf(d);
    return i.comparator === 'GT' || i.comparator === 'GTE' ? above : ONE.minus(above);
  };
  const se = i.volPerSqrtSecond.dividedBy(new Decimal(2 * Math.max(1, i.sampleSize - 1)).sqrt());
  const p = at(i.volPerSqrtSecond);
  const pa = at(i.volPerSqrtSecond.minus(se).abs());
  const pb = at(i.volPerSqrtSecond.plus(se));
  const widen = dec('0.03');
  const clamp = (x: Decimal) => Decimal.max(ZERO, Decimal.min(ONE, x));
  return {
    pYes: p.toDecimalPlaces(6),
    low: clamp(Decimal.min(pa, pb, p).minus(widen)).toDecimalPlaces(6),
    high: clamp(Decimal.max(pa, pb, p).plus(widen)).toDecimalPlaces(6),
    method: `${PROBABILITY_MODEL_VERSION}: zero-drift lognormal, sigma±SE(n=${i.sampleSize}), ±0.03 model risk`,
    experimental: true,
  };
}

// ---------------------------------------------------------------------------------------------------
// Probability/value evaluation on ONE venue's book
// ---------------------------------------------------------------------------------------------------

export interface ValueParams {
  minEdgePerUnit: Decimal;
  maxSpread: Decimal;
  plannedQuantity: Decimal;
  minFillRatio: Decimal;
  /** Do not open value positions this close to the observation instant. */
  minSecondsToResolution: number;
  /** Below this many bars the volatility estimate is not trusted. */
  minSampleSize: number;
  tickSize: Decimal;
}

export interface ValueEvaluation {
  outcomeId: 'yes' | 'no';
  ok: boolean;
  reasonCodes: string[];
  /** Probability for THIS outcome: central and conservative (lower) bound. */
  pCentral: Decimal;
  pConservative: Decimal;
  bestAsk: Decimal | null;
  bestBid: Decimal | null;
  spread: Decimal | null;
  expectedAveragePrice: Decimal | null;
  expectedFillRatio: Decimal;
  feesPerUnit: Decimal | null;
  /** Net EV per unit at the conservative probability. */
  conservativeEdgePerUnit: Decimal | null;
  centralEdgePerUnit: Decimal | null;
  maxEntryPrice: Decimal | null;
  targetExitPrice: Decimal | null;
  stopExitPrice: Decimal | null;
}

const floorTick = (p: Decimal, tick: Decimal) => p.dividedBy(tick).floor().times(tick);

export function evaluateValueOnBook(args: {
  estimate: ProbabilityEstimate;
  outcomeId: 'yes' | 'no';
  asks: readonly BookLevel[];
  bids: readonly BookLevel[];
  feeSchedule: FeeSchedule;
  secondsToResolution: number;
  sampleSize: number;
  params: ValueParams;
}): ValueEvaluation {
  const { estimate: e, outcomeId, params: P } = args;
  const pCentral = outcomeId === 'yes' ? e.pYes : ONE.minus(e.pYes);
  const pConservative = outcomeId === 'yes' ? e.low : ONE.minus(e.high);
  const reasons: string[] = [];
  const bestAsk = args.asks[0] ? dec(args.asks[0].price) : null;
  const bestBid = args.bids[0] ? dec(args.bids[0].price) : null;
  const spread = bestAsk && bestBid ? bestAsk.minus(bestBid) : null;
  const base = {
    outcomeId,
    pCentral,
    pConservative,
    bestAsk,
    bestBid,
    spread,
  };
  if (args.sampleSize < P.minSampleSize) reasons.push('INSUFFICIENT_SAMPLE');
  if (args.secondsToResolution < P.minSecondsToResolution) reasons.push('TOO_CLOSE_TO_RESOLUTION');
  if (pConservative.lessThan('0.02') || pCentral.greaterThan('0.98'))
    reasons.push('PROBABILITY_OUT_OF_RANGE');
  if (!bestAsk) reasons.push('NO_ASK_DEPTH');
  if (spread === null || spread.greaterThan(P.maxSpread)) reasons.push('SPREAD_TOO_WIDE');
  if (!bestAsk) {
    return {
      ...base,
      ok: false,
      reasonCodes: reasons,
      expectedAveragePrice: null,
      expectedFillRatio: ZERO,
      feesPerUnit: null,
      conservativeEdgePerUnit: null,
      centralEdgePerUnit: null,
      maxEntryPrice: null,
      targetExitPrice: null,
      stopExitPrice: null,
    };
  }
  // Walk the real asks up to 2 ticks above best ask (the simulator applies the same book later).
  const limit = bestAsk.plus(P.tickSize.times(2));
  const cons = evaluateProbabilityEntry({
    probability: pConservative,
    payoutIfTrue: ONE,
    quantity: P.plannedQuantity,
    limitPrice: limit,
    asks: args.asks,
    bids: args.bids,
    feeSchedule: args.feeSchedule,
  });
  const central = evaluateProbabilityEntry({
    probability: pCentral,
    payoutIfTrue: ONE,
    quantity: P.plannedQuantity,
    limitPrice: limit,
    asks: args.asks,
    bids: args.bids,
    feeSchedule: args.feeSchedule,
  });
  if (cons.fillRatio.lessThan(P.minFillRatio)) reasons.push('INSUFFICIENT_DEPTH');
  const feesPerUnit = cons.expectedFillQuantity.isZero()
    ? null
    : cons.expectedFeesTotal.dividedBy(cons.expectedFillQuantity);
  const consEdge = cons.netEvPerFilledUnit;
  const centralEdge = central.netEvPerFilledUnit;
  if (consEdge === null || consEdge.lessThan(P.minEdgePerUnit)) {
    reasons.push(
      centralEdge !== null && centralEdge.greaterThanOrEqualTo(P.minEdgePerUnit)
        ? 'EDGE_WITHIN_UNCERTAINTY'
        : 'EDGE_BELOW_MINIMUM',
    );
  }
  const maxEntry =
    feesPerUnit !== null
      ? floorTick(pConservative.minus(P.minEdgePerUnit).minus(feesPerUnit), P.tickSize)
      : null;
  const target = floorTick(pCentral, P.tickSize);
  const entryRef = cons.expectedAveragePrice ?? bestAsk;
  const stop = entryLossStop({
    averageEntryPrice: entryRef,
    distance: dec(VALUE_STOP.distance),
    tickSize: P.tickSize,
  });
  if (!stop.price) reasons.push(stop.reason);
  else if (!bestBid) reasons.push('NO_BID_DEPTH');
  else if (bestBid.minus(stop.price).lessThan(P.tickSize.times(VALUE_STOP.minTicksBelowBid)))
    reasons.push('STOP_BELOW_BID');
  else if (exitDepthRatio(args.bids, P.plannedQuantity, stop.price).lessThan(P.minFillRatio))
    reasons.push('INSUFFICIENT_EXIT_DEPTH');
  if (
    maxEntry !== null &&
    maxEntry.lessThan(bestAsk) &&
    !reasons.includes('EDGE_BELOW_MINIMUM') &&
    !reasons.includes('EDGE_WITHIN_UNCERTAINTY')
  )
    reasons.push('ASK_ABOVE_MAX_ENTRY');
  if (!target.greaterThan(entryRef)) reasons.push('NO_EXIT_TARGET_ABOVE_ENTRY');
  return {
    ...base,
    ok: reasons.length === 0,
    reasonCodes: reasons,
    expectedAveragePrice: cons.expectedAveragePrice,
    expectedFillRatio: cons.fillRatio,
    feesPerUnit,
    conservativeEdgePerUnit: consEdge,
    centralEdgePerUnit: centralEdge,
    maxEntryPrice: maxEntry,
    targetExitPrice: target,
    stopExitPrice: stop.price,
  };
}

// ---------------------------------------------------------------------------------------------------
// Price-scalp evaluation on ONE venue's book and price history
// ---------------------------------------------------------------------------------------------------

/**
 * Conservative defaults, with rationale:
 * - lookback 10 points: short horizon (≈10 min on 1-minute buckets); longer windows mix regimes.
 * - trigger ≥ 2 ticks of mid move: 1 tick is within quote noise of a 1–2 tick spread.
 * - target 3 ticks above the ask: it must clear BOTH legs' fees and the spread; the round-trip check
 *   below rejects the setup if it does not.
 * - stop 2 ticks below the bid (protectiveStop): the bid is what an exit gets and what the monitor watches.
 * - max hold 30 min and signal expiry 15 min: a scalp must never drift into hold-to-resolution.
 */
export interface ScalpParams {
  lookbackPoints: number;
  triggerTicks: number;
  targetTicks: number;
  stopTicks: number;
  maxHoldSeconds: number;
  expirySeconds: number;
  maxSpreadTicks: number;
  minFillRatio: Decimal;
  plannedQuantity: Decimal;
  resolutionBufferSeconds: number;
  tickSize: Decimal;
}

export const DEFAULT_SCALP_PARAMS: Omit<ScalpParams, 'plannedQuantity' | 'tickSize'> = {
  lookbackPoints: 10,
  triggerTicks: 2,
  targetTicks: 3,
  stopTicks: 2,
  maxHoldSeconds: 1800,
  expirySeconds: 900,
  maxSpreadTicks: 2,
  minFillRatio: dec('0.5'),
  resolutionBufferSeconds: 3600,
};

export interface ScalpEvaluation {
  outcomeId: 'yes' | 'no';
  ok: boolean;
  reasonCodes: string[];
  momentumTicks: Decimal | null;
  entryLimit: Decimal | null;
  targetExitPrice: Decimal | null;
  stopExitPrice: Decimal | null;
  netAtTarget: Decimal | null;
  netAtStop: Decimal | null;
  breakEvenExitPrice: Decimal | null;
  expectedFillRatio: Decimal;
  spread: Decimal | null;
}

const mid = (p: PricePoint): Decimal | null =>
  p.bestBid !== null && p.bestAsk !== null
    ? dec(p.bestBid).plus(dec(p.bestAsk)).dividedBy(2)
    : null;

/**
 * Momentum scalp on the contract's OWN price path. Buying YES on upward momentum or NO on downward YES
 * momentum (the NO book is independent and evaluated on its own asks/bids).
 */
export function evaluateScalpOnBook(args: {
  yesHistory: readonly PricePoint[];
  outcomeBooks: {
    yes: { asks: readonly BookLevel[]; bids: readonly BookLevel[] };
    no: { asks: readonly BookLevel[]; bids: readonly BookLevel[] };
  };
  feeSchedule: FeeSchedule;
  secondsToResolution: number;
  params: ScalpParams;
}): ScalpEvaluation {
  const P = args.params;
  const reasons: string[] = [];
  const mids = args.yesHistory.map(mid).filter((m): m is Decimal => m !== null);
  const empty = (outcomeId: 'yes' | 'no'): ScalpEvaluation => ({
    outcomeId,
    ok: false,
    reasonCodes: reasons,
    momentumTicks: null,
    entryLimit: null,
    targetExitPrice: null,
    stopExitPrice: null,
    netAtTarget: null,
    netAtStop: null,
    breakEvenExitPrice: null,
    expectedFillRatio: ZERO,
    spread: null,
  });
  if (mids.length < P.lookbackPoints + 1) {
    reasons.push('INSUFFICIENT_HISTORY');
    return empty('yes');
  }
  const last = mids[mids.length - 1]!;
  const prior = mids[mids.length - 1 - P.lookbackPoints]!;
  const momentumTicks = last.minus(prior).dividedBy(P.tickSize);
  const outcomeId: 'yes' | 'no' = momentumTicks.isNegative() ? 'no' : 'yes';
  if (momentumTicks.abs().lessThan(P.triggerTicks)) reasons.push('NO_MOMENTUM');
  // Reversal check: the most recent step must not oppose the window's direction.
  const step = last.minus(mids[mids.length - 2]!);
  if (!step.isZero() && step.isNegative() !== momentumTicks.isNegative())
    reasons.push('SIGNAL_REVERSAL');
  if (args.secondsToResolution < P.resolutionBufferSeconds + P.maxHoldSeconds)
    reasons.push('TOO_CLOSE_TO_RESOLUTION');
  const book = args.outcomeBooks[outcomeId];
  const bestAsk = book.asks[0] ? dec(book.asks[0].price) : null;
  const bestBid = book.bids[0] ? dec(book.bids[0].price) : null;
  const spread = bestAsk && bestBid ? bestAsk.minus(bestBid) : null;
  if (spread === null || spread.greaterThan(P.tickSize.times(P.maxSpreadTicks)))
    reasons.push('SPREAD_TOO_WIDE');
  if (!bestAsk) {
    reasons.push('NO_ASK_DEPTH');
    return { ...empty(outcomeId), momentumTicks, spread };
  }
  const entryLimit = bestAsk.plus(P.tickSize);
  const target = bestAsk.plus(P.tickSize.times(P.targetTicks));
  const protective = protectiveStop({
    bestBid,
    bestAsk,
    tickSize: P.tickSize,
    distanceTicks: P.stopTicks,
  });
  if (!protective.price) {
    reasons.push(protective.reason);
    return { ...empty(outcomeId), momentumTicks, spread };
  }
  const stop = protective.price;
  const rt = evaluateScalpRoundTrip({
    quantity: P.plannedQuantity,
    limitPrice: entryLimit,
    asks: book.asks,
    bids: book.bids,
    targetExitPrice: target,
    stopExitPrice: stop,
    assumedTargetProbability: null,
    tickSize: P.tickSize,
    feeSchedule: args.feeSchedule,
  });
  if (rt.fillRatio.lessThan(P.minFillRatio)) reasons.push('INSUFFICIENT_DEPTH');
  // Without buyers at or above the stop it protects nothing.
  if (exitDepthRatio(book.bids, P.plannedQuantity, stop).lessThan(P.minFillRatio))
    reasons.push('INSUFFICIENT_EXIT_DEPTH');
  if (!rt.netAtTarget.greaterThan(0)) reasons.push('TARGET_NOT_PROFITABLE_AFTER_COSTS');
  if (rt.breakEvenExitPrice === null || !rt.breakEvenExitPrice.lessThan(target))
    reasons.push('NO_DEFENSIBLE_EXIT_PLAN');
  if (target.greaterThanOrEqualTo(1)) reasons.push('TARGET_AT_PAYOUT_CAP');
  return {
    outcomeId,
    ok: reasons.length === 0,
    reasonCodes: reasons,
    momentumTicks,
    entryLimit,
    targetExitPrice: target,
    stopExitPrice: stop,
    netAtTarget: rt.netAtTarget,
    netAtStop: rt.netAtStop,
    breakEvenExitPrice: rt.breakEvenExitPrice,
    expectedFillRatio: rt.fillRatio,
    spread,
  };
}
