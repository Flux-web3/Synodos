import { z } from 'zod';
import { DecimalString, IsoDateTime, Provenance, VenueId } from './common';
import { BookLevel, CanonicalMarket } from './market';
import { EvidenceInput } from './trade';
import { Engine, Initiation, TradeType } from '../strategy/tradeTypes';

export const REPORT_SCHEMA_V1 = 'tdr-snapshot-v1';
/** Written by new reports. v1 reports stay readable and are never rewritten, so their hashes stay valid. */
export const REPORT_SCHEMA_VERSION = 'tdr-snapshot-v2';

const FeeLineJson = z.object({ type: z.string(), amount: DecimalString, basis: z.string() });
const RiskCheckJson = z.object({ code: z.string(), passed: z.boolean(), detail: z.string() });
const Nullable = <T extends z.ZodTypeAny>(t: T) => t.nullable();

/**
 * Immutable pre-trade decision snapshot (Trade Decision Report version 1).
 * Covers required fields 1–26 of the brief. Fields 27–31 (execution outcome, fills, exit, realized P&L,
 * post-trade analysis) are appended later as events and derived from fills/ledger — never stored here.
 */
/** Link to the signal version and venue action a paper trade was opened against (frozen at entry). */
export const SignalSnapshotRef = z.object({
  signalId: z.uuid(),
  signalVersion: z.number().int().positive(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  strategy: z.enum(['PROBABILITY_VALUE', 'PRICE_SCALP']),
  strategyVersion: z.string(),
  modelVersion: z.string(),
  featureSetVersion: z.string(),
  propositionId: z.string(),
  actionId: z.uuid(),
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  listingId: z.string(),
  matchGrade: z.enum(['EXACT', 'EQUIVALENT', 'RELATED', 'UNVERIFIED']),
  plan: z.record(z.string(), z.unknown()),
  signalContent: z.record(z.string(), z.unknown()),
});
export type SignalSnapshotRef = z.infer<typeof SignalSnapshotRef>;

export const DecisionSnapshotV1 = z.object({
  schemaVersion: z.literal(REPORT_SCHEMA_V1),
  /** Present when the entry was made against a published signal version (absent for workspace trades). */
  signal: SignalSnapshotRef.optional(),
  // 1. identification
  identification: z.object({
    reportId: z.uuid(),
    decisionId: z.uuid(),
    userId: z.uuid(),
    mode: z.literal('PAPER'),
  }),
  // 2. engine & strategy
  strategy: z.object({
    engine: Engine,
    tradeType: TradeType,
    initiation: Initiation,
    strategyId: z.string(),
    strategyVersion: z.string(),
  }),
  // 3–4. market, platform, instrument & contract
  market: CanonicalMarket,
  instrument: z.object({
    outcomeId: z.string(),
    outcomeLabel: z.string(),
    venueOutcomeId: z.string(),
    payoutIfTrue: DecimalString,
    tickSize: DecimalString,
    venue: VenueId,
  }),
  // 5–7. direction, intended execution, size
  order: z.object({
    side: z.literal('BUY'),
    orderType: z.literal('LIMIT'),
    timeInForce: z.enum(['IOC', 'FOK']),
    limitPrice: DecimalString,
    requestedQuantity: DecimalString,
    expectedFillQuantity: DecimalString,
    expectedAveragePrice: Nullable(DecimalString),
  }),
  // 8. estimated probability
  estimatedProbability: z.object({
    value: Nullable(DecimalString),
    source: z.enum(['USER_ESTIMATE', 'SIGNAL_MODEL_EXPERIMENTAL', 'NOT_PROVIDED']),
    uncertaintyLow: Nullable(DecimalString),
    uncertaintyHigh: Nullable(DecimalString),
    note: z.string(),
  }),
  // 9. market-implied probability (price proxy)
  marketImplied: z.object({
    bestAskProxy: Nullable(DecimalString),
    midProxy: Nullable(DecimalString),
    note: z.string(),
  }),
  // 10. EV and edge
  expectedValue: z.object({
    method: z.string(),
    grossEv: Nullable(DecimalString),
    netEv: Nullable(DecimalString),
    netEvPerFilledUnit: Nullable(DecimalString),
    grossEdgePerUnit: Nullable(DecimalString),
    breakEvenProbability: Nullable(DecimalString),
    scalp: Nullable(
      z.object({
        targetExitPrice: DecimalString,
        stopExitPrice: DecimalString,
        netAtTarget: DecimalString,
        netAtStop: DecimalString,
        immediateExitNet: Nullable(DecimalString),
        breakEvenExitPrice: Nullable(DecimalString),
        assumedTargetProbability: Nullable(DecimalString),
        assumptionWeightedEv: Nullable(DecimalString),
        finalOutcomeProbability: Nullable(DecimalString),
        signalDescription: z.string(),
      }),
    ),
    costsChargedInNetEv: z.array(z.string()),
  }),
  // 11–12. research, evidence, sources & timestamps
  research: z.object({
    researchRunId: Nullable(z.string()),
    evidence: z.array(EvidenceInput.extend({ provenance: z.literal('USER_SUPPLIED_UNVERIFIED') })),
    note: z.string(),
  }),
  // 13–16. reasons, assumptions, uncertainties, confidence
  rationale: z.object({
    summary: z.string(),
    reasonsFor: z.array(z.string()),
    reasonsAgainst: z.array(z.string()),
    userAssumptions: z.array(z.string()),
    systemAssumptions: z.array(z.string()),
    uncertainties: z.array(z.string()),
    confidence: z.object({
      userStated: z.enum(['LOW', 'MEDIUM', 'HIGH']),
      dataQuality: z.string(),
    }),
  }),
  // 17. liquidity & slippage
  liquidity: z.object({
    bookSnapshotId: z.string(),
    bookProvenance: Provenance,
    bidsTop: z.array(BookLevel),
    asksTop: z.array(BookLevel),
    bestBid: Nullable(DecimalString),
    bestAsk: Nullable(DecimalString),
    spread: Nullable(DecimalString),
    expectedImpactPerUnit: Nullable(DecimalString),
    expectedFillRatio: DecimalString,
    imbalanceTop5: Nullable(DecimalString),
    /**
     * Since fill model v3. The book above is what the venue displayed; all paper entries share it. What
     * this order would have got of the whole book, what it was given, and what others already had.
     */
    sharedAsks: z
      .object({
        displayedQuantity: DecimalString,
        allocatedQuantity: DecimalString,
        taken: z.array(BookLevel),
      })
      .optional(),
  }),
  // 18. fees & estimated costs
  costs: z.object({
    feeScheduleId: z.string(),
    feeScheduleVersion: z.string(),
    expectedFees: z.array(FeeLineJson),
    expectedFeesTotal: DecimalString,
    expectedNotional: DecimalString,
    expectedTotalCost: DecimalString,
    maxLoss: DecimalString,
  }),
  // 19. risk assessment, 25. risk-policy version
  risk: z.object({
    decision: z.literal('ALLOW'),
    checks: z.array(RiskCheckJson),
    policyId: z.string(),
    policyVersion: z.number(),
    serviceVersion: z.string(),
    dataRights: z.object({
      outcome: z.string(),
      reasonCodes: z.array(z.string()),
      policyId: Nullable(z.string()),
      policyVersion: Nullable(z.string()),
    }),
    capabilityProfile: z.object({ profileId: z.string(), version: z.string() }),
  }),
  // 20. sizing
  sizing: z.object({
    method: z.string(),
    maxQuantityWithinLimits: DecimalString,
    bindingConstraint: z.string(),
    formula: z.string(),
  }),
  // 21–23. entry, exit, stop conditions
  conditions: z.object({
    entry: z.string(),
    exit: z.string(),
    stop: z.string(),
    takeProfitPrice: Nullable(DecimalString),
    stopLossPrice: Nullable(DecimalString),
    maxHoldSeconds: Nullable(z.number()),
  }),
  // 24. strategy & model versions
  versions: z.object({
    strategy: z.string(),
    fillModel: z.string(),
    riskService: z.string(),
    snapshotSchema: z.string(),
    probabilityModel: Nullable(z.string()),
  }),
  // paper simulation assumptions (Notion 13 §3C)
  simulation: z.object({
    fillModel: z.string(),
    simulatedLatencyMs: z.number(),
    depthHaircut: DecimalString,
    label: z.literal('PAPER / SIMULATED'),
  }),
  // 26. decision timestamp
  decidedAt: IsoDateTime,
  /** Required report fields with no data at decision time — flagged, never silently omitted. */
  unavailable: z.array(z.object({ field: z.string(), reason: z.string() })),
});

/** A market measure taken from the signal the trade was opened against. */
const SignalMeasure = z.object({ value: DecimalString, unit: z.string(), source: z.string() });

/**
 * v2 adds what SYN-53 asks for. A null field always has an entry in `unavailable` that says why.
 */
export const DecisionSnapshotV2 = DecisionSnapshotV1.extend({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  /** Scalps: how long before the market closes the position must be gone. */
  exitBuffer: Nullable(
    z.object({
      seconds: z.number().int().nonnegative(),
      policyId: z.string(),
      policyVersion: z.number().int(),
      marketClosesAt: IsoDateTime,
      latestAllowedExitAt: IsoDateTime,
      plannedLatestExitAt: IsoDateTime,
    }),
  ),
  marketSignals: z.object({
    momentum: Nullable(SignalMeasure),
    volatility: Nullable(SignalMeasure),
  }),
  /** What buying the other outcome instead would have cost, for the same quantity. Not a recommendation. */
  alternativeSide: Nullable(
    z.object({
      outcomeId: z.string(),
      outcomeLabel: z.string(),
      bookSnapshotId: z.string(),
      bookProvenance: Provenance,
      bestBid: Nullable(DecimalString),
      bestAsk: DecimalString,
      asksTop: z.array(BookLevel),
      requestedQuantity: DecimalString,
      executableQuantity: DecimalString,
      executableAveragePrice: DecimalString,
      expectedFees: DecimalString,
      probability: Nullable(z.object({ value: DecimalString, basis: z.string() })),
      netEv: Nullable(DecimalString),
      netEvPerUnit: Nullable(DecimalString),
    }),
  ),
  /** Not trading was the outcome unless every threshold was passed. `margin` is the room that was left. */
  noTrade: z.object({
    thresholds: z.array(
      z.object({
        code: z.string(),
        unit: z.enum(['MS', 'SECONDS', 'RATIO', 'PRICE', 'USD']),
        actual: DecimalString,
        comparison: z.enum(['AT_MOST', 'AT_LEAST', 'BELOW', 'ABOVE']),
        threshold: DecimalString,
        margin: DecimalString,
      }),
    ),
  }),
});
export type DecisionSnapshotV2 = z.infer<typeof DecisionSnapshotV2>;

export const DecisionSnapshot = z.discriminatedUnion('schemaVersion', [
  DecisionSnapshotV1,
  DecisionSnapshotV2,
]);
export type DecisionSnapshot = z.infer<typeof DecisionSnapshot>;
