import {
  bookMetrics,
  combineRightsDecisions,
  dec,
  evaluateDataRights,
  evaluateProbabilityEntry,
  evaluateRisk,
  evaluateScalpRoundTrip,
  exitDepthRatio,
  maxQuantityWithinLimits,
  remainingLevels,
  serializeFeeLines,
  SUPPORTED_INSTRUMENT_FAMILIES,
  toDecimalString,
  UnknownFeeScheduleError,
  validateOrderAgainstProfile,
  type BookLevel,
  type CanonicalMarket,
  type Decimal,
  type FeeSchedule,
  type OrderBookSnapshot,
  type OrderCapabilityProfile,
  type OrderRequest,
  type Outcome,
  type PaperPreviewRequest,
  type ProbabilityEntryEvaluation,
  type RightsDecision,
  type RiskDecision,
  type RiskInput,
  type RiskPolicy,
  type ScalpRoundTripEvaluation,
  type SizingResult,
} from '@synodos/domain';
import {
  MarketNotFoundError,
  ProviderUnavailableError,
  withTimeout,
  type MarketDataProvider,
} from '@synodos/venues';
import type { Db, Queryable } from '../db/pool';
import { AppError } from '../errors';
import { loadDataRightsPolicy } from './referenceData';
import {
  accountMetrics,
  getPortfolio,
  loadRiskPolicy,
  quantityInOutcome,
  type PortfolioRow,
} from './repository';
import { loadTaken } from './sharedBook';

export const ser = (d: Decimal | null | undefined): string | null =>
  d == null ? null : toDecimalString(d);

export interface MarketContext {
  market: CanonicalMarket;
  outcome: Outcome;
  book: OrderBookSnapshot;
  feeSchedule: FeeSchedule;
  profile: OrderCapabilityProfile;
  /** The other outcome's book, only when asked for. Never rejects; null when it cannot be read. */
  otherBook: Promise<OrderBookSnapshot | null>;
}

/** Fetch everything a decision needs from the provider, with explicit timeouts. */
export async function loadMarketContext(
  provider: MarketDataProvider,
  timeoutMs: number,
  marketId: string,
  outcomeId: string,
  opts: { otherSide?: boolean } = {},
): Promise<MarketContext> {
  try {
    const market = await withTimeout(provider.venue, timeoutMs, () => provider.getMarket(marketId));
    if (!market) throw new AppError('NOT_FOUND', 404, 'Market not found');
    const outcome = market.outcomes.find((o) => o.outcomeId === outcomeId);
    if (!outcome) throw new AppError('NOT_FOUND', 404, 'Outcome not found');
    // Read at the same time as the rest, but a failure here must not fail the trade.
    const others = market.outcomes.filter((o) => o.outcomeId !== outcomeId);
    const otherBook =
      opts.otherSide && others.length === 1
        ? withTimeout(provider.venue, timeoutMs, async () =>
            provider.getOrderBook(marketId, others[0]!.outcomeId),
          ).catch(() => null)
        : Promise.resolve(null);
    const [book, feeSchedule, profile] = await Promise.all([
      withTimeout(provider.venue, timeoutMs, () => provider.getOrderBook(marketId, outcomeId)),
      withTimeout(provider.venue, timeoutMs, () => provider.getFeeSchedule(marketId)),
      withTimeout(provider.venue, timeoutMs, () => provider.getCapabilityProfile(marketId)),
    ]);
    return { market, outcome, book, feeSchedule, profile, otherBook };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err instanceof MarketNotFoundError)
      throw new AppError('NOT_FOUND', 404, 'Market not found');
    if (err instanceof ProviderUnavailableError)
      throw new AppError(
        'PROVIDER_UNAVAILABLE',
        503,
        'Market data provider unavailable; no trade evaluated',
        undefined,
        { cause: err },
      );
    throw new AppError(
      'PROVIDER_UNAVAILABLE',
      503,
      'Market data provider error; no trade evaluated',
      undefined,
      { cause: err },
    );
  }
}

/** Rights needed to use a book for a trade decision that is persisted and shown back to the user. */
export async function tradeDataRights(
  db: Db,
  market: CanonicalMarket,
  at: Date,
): Promise<RightsDecision> {
  const policy = await loadDataRightsPolicy(db, market.venue);
  const uses = [
    { category: 'ORDER_BOOKS', purpose: 'RESEARCH_MODEL_INPUT', form: 'NORMALIZED' },
    { category: 'ORDER_BOOKS', purpose: 'PERSISTENCE', form: 'NORMALIZED' },
    { category: 'ORDER_BOOKS', purpose: 'DERIVED_ANALYTICS', form: 'DERIVED' },
    { category: 'ORDER_BOOKS', purpose: 'CUSTOMER_DISPLAY', form: 'NORMALIZED' },
    { category: 'MARKET_METADATA', purpose: 'PERSISTENCE', form: 'NORMALIZED' },
  ] as const;
  return combineRightsDecisions(
    uses.map((u) => evaluateDataRights(policy, { venue: market.venue, ...u, at })),
  );
}

export interface EntryEvaluation {
  now: Date;
  /** Asks of the book that earlier entries already have, and what that leaves for this one. */
  takenAsks: BookLevel[];
  asksLeft: BookLevel[];
  ctx: MarketContext;
  order: OrderRequest;
  rights: RightsDecision;
  capability: { ok: boolean; violations: string[] };
  feeScheduleKnown: boolean;
  probability: ProbabilityEntryEvaluation | null;
  scalp: ScalpRoundTripEvaluation | null;
  expectedCost: Decimal | null;
  sizing: SizingResult | null;
  account: { cash: string; marketExposure: string; realizedToday: string };
  portfolio: PortfolioRow;
  policy: RiskPolicy;
  /** Exactly what the risk service was given. */
  riskInput: RiskInput;
  risk: RiskDecision;
}

export interface MonitoredStop {
  /** The plan's stop. */
  price: string | null;
  minTicksBelowBid: number;
  /** For a stop set from the entry price: the planned loss per contract. */
  lossDistance: string | null;
}

export type EntryInput = Pick<
  PaperPreviewRequest,
  'engine' | 'marketId' | 'outcomeId' | 'quantity' | 'limitPrice' | 'timeInForce'
> & {
  probability: { value: string } | null;
  scalp: {
    targetExitPrice: string;
    stopExitPrice: string;
    maxHoldSeconds: number;
    assumedTargetProbability: string | null;
  } | null;
  /** The user's thesis-invalidation / exit conditions text; required by risk for probability trades. */
  exitConditions: string | null;
};

interface EvaluationDeps {
  db: Db;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
  depthHaircut: string;
}

/**
 * The single evaluation path shared by preview and submission: identical inputs produce identical
 * numbers in the preview and in the frozen report snapshot.
 */
export async function evaluateEntry(
  deps: EvaluationDeps,
  userId: string,
  input: EntryInput,
  opts: {
    otherSide?: boolean;
    /** Set for a stop the exit monitor will act on: checked against this book, never moved. */
    monitoredStop?: MonitoredStop;
  } = {},
): Promise<EntryEvaluation> {
  const quantity = dec(input.quantity);
  const limitPrice = dec(input.limitPrice);
  if (quantity.lessThanOrEqualTo(0) || limitPrice.lessThanOrEqualTo(0)) {
    throw new AppError('VALIDATION_FAILED', 400, 'quantity and limitPrice must be positive');
  }
  if (input.engine === 'PROBABILITY' && !input.probability)
    throw new AppError('VALIDATION_FAILED', 400, 'Probability estimate required');
  if (input.engine === 'SCALP' && !input.scalp)
    throw new AppError('VALIDATION_FAILED', 400, 'Scalp exit plan required');

  const ctx = await loadMarketContext(
    deps.provider,
    deps.providerTimeoutMs,
    input.marketId,
    input.outcomeId,
    opts,
  );
  const [rights, portfolio, policy] = await Promise.all([
    tradeDataRights(deps.db, ctx.market, deps.now()),
    getPortfolio(deps.db, userId),
    loadRiskPolicy(deps.db, userId),
  ]);
  return evaluateOnBook(deps, deps.db, input, { ctx, rights, portfolio, policy }, opts);
}

/**
 * The part of the evaluation that depends on what other orders have done: the asks that are left, the
 * account and what is already held. `enter` repeats it inside its transaction when the asks have changed.
 */
export async function evaluateOnBook(
  deps: Pick<EvaluationDeps, 'now' | 'depthHaircut'>,
  q: Queryable,
  input: EntryInput,
  base: Pick<EntryEvaluation, 'ctx' | 'rights' | 'portfolio' | 'policy'>,
  opts: { monitoredStop?: MonitoredStop } = {},
): Promise<EntryEvaluation> {
  const { ctx, rights, portfolio, policy } = base;
  const { snapshotId } = ctx.book;
  const { monitoredStop } = opts;
  const quantity = dec(input.quantity);
  const limitPrice = dec(input.limitPrice);
  const now = deps.now();
  const order: OrderRequest = {
    side: 'BUY',
    orderType: 'LIMIT',
    timeInForce: input.timeInForce,
    limitPrice,
    quantity,
    instrumentFamily: ctx.market.instrumentFamily,
  };
  // One after the other: `q` may be a single connection.
  const account = await accountMetrics(q, portfolio.id, ctx.market.marketId);
  const alreadyHeld = monitoredStop
    ? await quantityInOutcome(q, portfolio.id, ctx.market.marketId, ctx.outcome.outcomeId)
    : dec('0');
  const takenAsks = await loadTaken(q, 'BUY', snapshotId);
  const takenBids = input.scalp ? await loadTaken(q, 'SELL', snapshotId) : [];
  const capability = validateOrderAgainstProfile(order, ctx.profile);

  let feeScheduleKnown = ctx.feeSchedule.status === 'KNOWN';
  let probability: ProbabilityEntryEvaluation | null = null;
  let scalp: ScalpRoundTripEvaluation | null = null;
  const familySupported = SUPPORTED_INSTRUMENT_FAMILIES.includes(ctx.market.instrumentFamily);
  if (familySupported && feeScheduleKnown) {
    try {
      if (input.engine === 'PROBABILITY') {
        probability = evaluateProbabilityEntry({
          probability: dec(input.probability!.value),
          payoutIfTrue: dec(ctx.outcome.payoutIfTrue),
          quantity,
          limitPrice,
          asks: ctx.book.asks,
          bids: ctx.book.bids,
          takenAsks,
          feeSchedule: ctx.feeSchedule,
          depthHaircut: dec(deps.depthHaircut),
        });
      } else {
        const s = input.scalp!;
        scalp = evaluateScalpRoundTrip({
          quantity,
          limitPrice,
          asks: ctx.book.asks,
          bids: ctx.book.bids,
          takenAsks,
          takenBids,
          targetExitPrice: dec(s.targetExitPrice),
          stopExitPrice: dec(s.stopExitPrice),
          assumedTargetProbability: s.assumedTargetProbability
            ? dec(s.assumedTargetProbability)
            : null,
          tickSize: dec(ctx.market.tickSize),
          feeSchedule: ctx.feeSchedule,
          depthHaircut: dec(deps.depthHaircut),
        });
      }
    } catch (err) {
      if (err instanceof UnknownFeeScheduleError) feeScheduleKnown = false;
      else if (err instanceof RangeError) throw new AppError('VALIDATION_FAILED', 400, err.message);
      else throw err;
    }
  }

  const metrics = bookMetrics(ctx.book.bids, ctx.book.asks);
  const filled = probability?.expectedFillQuantity ?? scalp?.expectedFillQuantity ?? null;
  const expectedCost = probability
    ? probability.expectedNotional.plus(probability.expectedFeesTotal)
    : scalp
      ? scalp.entryCost
      : null;
  const sizing =
    expectedCost && filled && filled.greaterThan(0)
      ? maxQuantityWithinLimits({
          unitCost: expectedCost.dividedBy(filled),
          quantityStep: dec(ctx.profile.quantityIncrement),
          maxPositionNotional: dec(policy.maxPositionNotional),
          maxLossPerTrade: dec(policy.maxLossPerTrade),
          availableCash: dec(account.cash),
        })
      : null;

  const tick = dec(ctx.market.tickSize);
  const stopPrice = input.scalp?.stopExitPrice ?? monitoredStop?.price ?? null;
  const stopLoss = stopPrice === null ? null : dec(stopPrice);
  const riskInput: RiskInput = {
    mode: 'PAPER',
    engine: input.engine,
    now,
    market: {
      status: ctx.market.status,
      instrumentFamily: ctx.market.instrumentFamily,
      closeTime: new Date(ctx.market.closeTime),
    },
    bookReceivedAt: new Date(ctx.book.provenance.receivedAt),
    dataRights: rights,
    capability,
    feeScheduleKnown,
    evaluation:
      filled && expectedCost
        ? {
            requestedQuantity: quantity,
            expectedFillQuantity: filled,
            expectedCost,
            // Long binary exposure: worst case is the full entry cost (contract settles at zero).
            maxLoss: probability ? probability.maxLoss : expectedCost,
            spread: metrics.spread,
            netEvPerFilledUnit: probability ? probability.netEvPerFilledUnit : null,
          }
        : null,
    exitPlan: {
      thesisInvalidation: input.engine === 'PROBABILITY' ? input.exitConditions : null,
      takeProfit: input.scalp ? dec(input.scalp.targetExitPrice) : null,
      stopLoss,
      maxHoldSeconds: input.scalp?.maxHoldSeconds ?? null,
      ...((input.scalp || monitoredStop) && {
        protection: {
          bestBid: metrics.bestBid,
          minStopDistance: tick.times(monitoredStop?.minTicksBelowBid ?? 1),
          exitDepthRatio:
            monitoredStop && stopLoss
              ? exitDepthRatio(ctx.book.bids, quantity.plus(alreadyHeld), stopLoss)
              : null,
          ...(monitoredStop?.lossDistance && {
            lossToStop: {
              averageEntryPrice: probability?.expectedAveragePrice ?? null,
              // The plan rounds its stop down to a tick, so it loses the distance plus less than one tick.
              below: dec(monitoredStop.lossDistance).plus(tick),
            },
          }),
        },
      }),
    },
    account: {
      availableCash: dec(account.cash),
      marketExposure: dec(account.marketExposure),
      realizedPnlToday: dec(account.realizedToday),
    },
  };
  const risk = evaluateRisk(riskInput, policy);

  return {
    now,
    takenAsks,
    asksLeft: remainingLevels(ctx.book.asks, takenAsks, dec(deps.depthHaircut)),
    ctx,
    order,
    rights,
    capability,
    feeScheduleKnown,
    probability,
    scalp,
    expectedCost,
    sizing,
    account,
    portfolio,
    policy,
    riskInput,
    risk,
  };
}

/** JSON-safe view of an evaluation (decimal strings only). Used for previews and the decision log. */
export function serializeEvaluation(e: EntryEvaluation) {
  const m = bookMetrics(e.ctx.book.bids, e.ctx.book.asks);
  const p = e.probability;
  const s = e.scalp;
  return {
    label: 'PAPER / SIMULATED',
    dataClass: e.ctx.book.provenance.dataClass,
    evaluatedAt: e.now.toISOString(),
    market: {
      marketId: e.ctx.market.marketId,
      question: e.ctx.market.question,
      status: e.ctx.market.status,
      instrumentFamily: e.ctx.market.instrumentFamily,
    },
    outcome: { outcomeId: e.ctx.outcome.outcomeId, label: e.ctx.outcome.label },
    book: {
      snapshotId: e.ctx.book.snapshotId,
      receivedAt: e.ctx.book.provenance.receivedAt,
      bestBid: ser(m.bestBid),
      bestAsk: ser(m.bestAsk),
      spread: ser(m.spread),
      mid: ser(m.mid),
      imbalanceTop5: m.imbalance ? m.imbalance.toFixed(4) : null,
      bids: e.ctx.book.bids,
      asks: e.ctx.book.asks,
      takenAsks: e.takenAsks,
    },
    probability: p && {
      requestedQuantity: ser(p.requestedQuantity),
      expectedFillQuantity: ser(p.expectedFillQuantity),
      fillRatio: p.fillRatio.toFixed(4),
      expectedAveragePrice: ser(p.expectedAveragePrice),
      expectedNotional: ser(p.expectedNotional),
      expectedFees: serializeFeeLines(p.expectedFees),
      expectedFeesTotal: ser(p.expectedFeesTotal),
      grossEv: ser(p.grossEv),
      netEv: ser(p.netEv),
      netEvPerFilledUnit: ser(p.netEvPerFilledUnit),
      grossEdgePerUnit: ser(p.grossEdgePerUnit),
      breakEvenProbability: p.breakEvenProbability ? p.breakEvenProbability.toFixed(6) : null,
      maxLoss: ser(p.maxLoss),
      maxGain: ser(p.maxGain),
      impactPerUnit: ser(p.diagnostics.impactPerUnit),
      impliedProbabilityProxy: ser(p.diagnostics.impliedProbabilityProxy),
      costsChargedInNetEv: p.diagnostics.costsChargedInNetEv,
    },
    scalp: s && {
      expectedFillQuantity: ser(s.expectedFillQuantity),
      fillRatio: s.fillRatio.toFixed(4),
      entryAveragePrice: ser(s.entryAveragePrice),
      entryNotional: ser(s.entryNotional),
      entryFees: serializeFeeLines(s.entryFees),
      entryCost: ser(s.entryCost),
      immediateExitNet: ser(s.immediateExitNet),
      netAtTarget: ser(s.netAtTarget),
      netAtStop: ser(s.netAtStop),
      breakEvenExitPrice: ser(s.breakEvenExitPrice),
      assumptionWeightedEv: ser(s.assumptionWeightedEv),
      assumptions: s.assumptions,
    },
    capability: {
      profileId: e.ctx.profile.profileId,
      version: e.ctx.profile.version,
      ...e.capability,
    },
    dataRights: e.rights,
    feeSchedule: {
      scheduleId: e.ctx.feeSchedule.scheduleId,
      version: e.ctx.feeSchedule.version,
      status: e.ctx.feeSchedule.status,
      source: e.ctx.feeSchedule.source,
    },
    sizing: e.sizing && {
      maxQuantityWithinLimits: ser(e.sizing.maxQuantity),
      bindingConstraint: e.sizing.bindingConstraint,
      formula: e.sizing.formula,
    },
    account: e.account,
    risk: e.risk,
  };
}
