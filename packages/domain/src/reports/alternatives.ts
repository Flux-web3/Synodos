import { OrderBookSnapshot, type BookLevel, type CanonicalMarket } from '../contracts/market';
import type { DecisionSnapshotV2 } from '../contracts/report';
import { ACCOUNTING_SCALE, dec, roundTo, toDecimalString, type Decimal } from '../decimal';
import { walkBook } from '../execution/book';
import { evaluateProbabilityEntry, feesForSlices } from '../execution/ev';
import { totalFees, type FeeSchedule } from '../execution/fees';
import { remainingLevels } from '../execution/sharedBook';
import type { RiskInput, RiskPolicy } from '../risk/riskService';

type Threshold = DecisionSnapshotV2['noTrade']['thresholds'][number];
type AlternativeSide = NonNullable<DecisionSnapshotV2['alternativeSide']>;

const seconds = (ms: number) => dec(String(ms)).dividedBy(1000);
const text = (d: Decimal) => toDecimalString(roundTo(d, ACCOUNTING_SCALE, 'HALF_EVEN'));

/**
 * The limits an entry was measured against, and by how much it passed each: the reason why it was not a
 * "no trade". Uses the same inputs and limits as evaluateRisk, which alone decides; this only reports.
 */
export function noTradeThresholds(input: RiskInput, policy: RiskPolicy): Threshold[] {
  const out: Threshold[] = [];
  const add = (
    code: string,
    unit: Threshold['unit'],
    actual: Decimal,
    comparison: Threshold['comparison'],
    threshold: Decimal,
  ) =>
    out.push({
      code,
      unit,
      actual: text(actual),
      comparison,
      threshold: text(threshold),
      margin: text(
        comparison === 'AT_MOST' || comparison === 'BELOW'
          ? threshold.minus(actual)
          : actual.minus(threshold),
      ),
    });

  const { evaluation: ev, account, market } = input;
  if (market)
    add(
      'MARKET_NOT_PAST_CLOSE',
      'SECONDS',
      seconds(market.closeTime.getTime() - input.now.getTime()),
      'ABOVE',
      dec('0'),
    );
  if (input.bookReceivedAt)
    add(
      'QUOTE_FRESH',
      'MS',
      dec(String(input.now.getTime() - input.bookReceivedAt.getTime())),
      'AT_MOST',
      dec(String(policy.maxQuoteAgeMs)),
    );
  if (ev) {
    if (!ev.requestedQuantity.isZero())
      add(
        'DEPTH_SUFFICIENT',
        'RATIO',
        ev.expectedFillQuantity.dividedBy(ev.requestedQuantity),
        'AT_LEAST',
        dec(policy.minFillRatio),
      );
    if (ev.spread) add('SPREAD_WITHIN_LIMIT', 'PRICE', ev.spread, 'AT_MOST', dec(policy.maxSpread));
    add(
      'POSITION_NOTIONAL_LIMIT',
      'USD',
      ev.expectedCost,
      'AT_MOST',
      dec(policy.maxPositionNotional),
    );
    add('MAX_LOSS_LIMIT', 'USD', ev.maxLoss, 'AT_MOST', dec(policy.maxLossPerTrade));
    if (input.engine === 'PROBABILITY' && ev.netEvPerFilledUnit)
      add(
        'NET_EDGE_ABOVE_FLOOR',
        'PRICE',
        ev.netEvPerFilledUnit,
        'AT_LEAST',
        dec(policy.minNetEdgePerUnit),
      );
    if (account) {
      add('CAPITAL_AVAILABLE', 'USD', ev.expectedCost, 'AT_MOST', account.availableCash);
      add(
        'MARKET_EXPOSURE_LIMIT',
        'USD',
        account.marketExposure.plus(ev.expectedCost),
        'AT_MOST',
        dec(policy.maxMarketExposure),
      );
      add(
        'DAILY_LOSS_LIMIT',
        'USD',
        account.realizedPnlToday.negated(),
        'BELOW',
        dec(policy.dailyLossLimit),
      );
    }
  }
  const { stopLoss, protection } = input.exitPlan;
  if (stopLoss && protection?.bestBid) {
    add(
      'STOP_BELOW_BID',
      'PRICE',
      protection.bestBid.minus(stopLoss),
      'AT_LEAST',
      protection.minStopDistance,
    );
    if (protection.exitDepthRatio)
      add(
        'EXIT_DEPTH_SUFFICIENT',
        'RATIO',
        protection.exitDepthRatio,
        'AT_LEAST',
        dec(policy.minFillRatio),
      );
    const loss = protection.lossToStop;
    if (loss?.averageEntryPrice)
      add(
        'STOP_LOSS_WITHIN_PLAN',
        'PRICE',
        loss.averageEntryPrice.minus(stopLoss),
        'BELOW',
        loss.below,
      );
  }
  const hold = input.exitPlan.maxHoldSeconds;
  if (input.engine === 'SCALP' && hold) {
    add(
      'MAX_HOLD_WITHIN_LIMIT',
      'SECONDS',
      dec(String(hold)),
      'AT_MOST',
      dec(String(policy.scalpMaxHoldSeconds)),
    );
    if (market)
      add(
        'PRE_RESOLUTION_BUFFER',
        'SECONDS',
        seconds(market.closeTime.getTime() - input.now.getTime()).minus(String(hold)),
        'AT_LEAST',
        dec(String(policy.scalpResolutionBufferSeconds)),
      );
  }
  return out;
}

/** The pre-resolution buffer of a scalp as separate fields; null for trades without a maximum hold. */
export function exitBufferOf(
  input: RiskInput,
  policy: RiskPolicy,
): DecisionSnapshotV2['exitBuffer'] {
  const hold = input.exitPlan.maxHoldSeconds;
  if (input.engine !== 'SCALP' || !hold || !input.market) return null;
  const close = input.market.closeTime.getTime();
  return {
    seconds: policy.scalpResolutionBufferSeconds,
    policyId: policy.policyId,
    policyVersion: policy.version,
    marketClosesAt: new Date(close).toISOString(),
    latestAllowedExitAt: new Date(close - policy.scalpResolutionBufferSeconds * 1000).toISOString(),
    plannedLatestExitAt: new Date(input.now.getTime() + hold * 1000).toISOString(),
  };
}

export type AlternativeSideResult =
  { side: AlternativeSide; reason: null } | { side: null; reason: string };

/**
 * The other outcome of a two-outcome market, bought for the same quantity from its OWN book at decision
 * time (never inferred from the selected side). Anything unusable gives a reason, not a guess.
 */
export function evaluateAlternativeSide(a: {
  market: CanonicalMarket;
  selectedOutcomeId: string;
  book: OrderBookSnapshot | null;
  /** Asks of this book that earlier paper entries already have. */
  takenAsks: readonly BookLevel[];
  quantity: Decimal;
  /** Probability of the OTHER outcome, with how it was derived; null when none was recorded. */
  probability: { value: Decimal; basis: string } | null;
  feeSchedule: FeeSchedule;
  depthHaircut: Decimal;
  now: Date;
  maxQuoteAgeMs: number;
}): AlternativeSideResult {
  const none = (reason: string): AlternativeSideResult => ({ side: null, reason });
  const other = a.market.outcomes.filter((o) => o.outcomeId !== a.selectedOutcomeId);
  if (a.market.instrumentFamily !== 'BINARY_OUTCOME' || other.length !== 1)
    return none('Only recorded for markets with exactly two outcomes.');
  const outcome = other[0]!;
  const book = a.book;
  if (!book) return none('The order book of the other outcome could not be read in time.');
  // Checked here in full: the report must never fail to save because of the side that was not traded.
  if (!OrderBookSnapshot.safeParse(book).success)
    return none('The order book of the other outcome was not valid.');
  if (book.marketId !== a.market.marketId || book.outcomeId !== outcome.outcomeId)
    return none('The provider returned an order book of a different outcome.');
  const age = a.now.getTime() - Date.parse(book.provenance.receivedAt);
  if (!(age >= 0 && age <= a.maxQuoteAgeMs))
    return none('The order book of the other outcome was too old.');
  if (book.asks.length === 0) return none('Nobody was offering the other outcome.');
  try {
    const payout = dec(outcome.payoutIfTrue);
    const left = remainingLevels(book.asks, a.takenAsks, a.depthHaircut);
    if (left.length === 0)
      return none('Earlier simulated entries had already taken every offer of the other outcome.');
    const walk = walkBook(left, 'BUY', a.quantity, payout);
    if (!walk.averagePrice) return none('The other outcome had no executable offers.');
    const ev = a.probability
      ? evaluateProbabilityEntry({
          probability: a.probability.value,
          payoutIfTrue: payout,
          quantity: a.quantity,
          limitPrice: payout,
          asks: book.asks,
          bids: book.bids,
          takenAsks: a.takenAsks,
          feeSchedule: a.feeSchedule,
          depthHaircut: a.depthHaircut,
        })
      : null;
    return {
      reason: null,
      side: {
        outcomeId: outcome.outcomeId,
        outcomeLabel: outcome.label,
        bookSnapshotId: book.snapshotId,
        bookProvenance: book.provenance,
        bestBid: book.bids[0]?.price ?? null,
        bestAsk: book.asks[0]!.price,
        asksTop: book.asks.slice(0, 5),
        requestedQuantity: toDecimalString(a.quantity),
        executableQuantity: toDecimalString(walk.filledQuantity),
        executableAveragePrice: text(walk.averagePrice),
        expectedFees: text(totalFees(feesForSlices(a.feeSchedule, walk.slices))),
        probability: a.probability && {
          value: toDecimalString(a.probability.value),
          basis: a.probability.basis,
        },
        netEv: ev && text(ev.netEv),
        netEvPerUnit: ev?.netEvPerFilledUnit ? text(ev.netEvPerFilledUnit) : null,
      },
    };
  } catch {
    return none('The order book or fees of the other outcome could not be evaluated.');
  }
}
