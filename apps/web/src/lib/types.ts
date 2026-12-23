// Response shapes of the SYNODOS API used by the UI. Money and prices are decimal strings.

export interface Level {
  price: string;
  quantity: string;
}

export interface MarketListItem {
  marketId: string;
  venue: string;
  question?: string;
  category?: string;
  status?: string;
  instrumentFamily?: string;
  closeTime?: string;
  dataClass?: string;
  dataNotice?: string;
  displayPermission: string;
  bookPermission?: string;
  reasonCodes?: string[];
  quote?: {
    outcomeId: string;
    bestBid: string | null;
    bestAsk: string | null;
    spread: string | null;
    asOf: string;
  } | null;
}

export interface BookView {
  snapshotId: string;
  bids: Level[];
  asks: Level[];
  provenance: { dataClass: string; receivedAt: string };
  metrics: {
    bestBid: string | null;
    bestAsk: string | null;
    spread: string | null;
    mid: string | null;
    imbalanceTop5: string | null;
  };
}

export interface MarketDetail {
  market: {
    marketId: string;
    question: string;
    category: string;
    status: string;
    instrumentFamily: string;
    closeTime: string;
    tickSize: string;
    collateralAsset: string;
    outcomes: { outcomeId: string; label: string; payoutIfTrue: string }[];
    resolution: { source: string; rulesText: string; rulesHash: string };
    provenance: { dataClass: string };
  };
  dataNotice: string;
  bookPermission: string;
  books: Record<string, BookView>;
  feeSchedule: {
    scheduleId: string;
    version: string;
    source: string;
    components: { type: string; model: Record<string, string> }[];
  };
  capabilityProfile: {
    profileId: string;
    version: string;
    timeInForce: string[];
    priceTick: string;
    quantityIncrement: string;
    minQuantity: string;
    notes: string[];
  };
}

export interface FeeLine {
  type: string;
  amount: string;
  basis: string;
}

export interface RiskCheck {
  code: string;
  passed: boolean;
  detail: string;
}

export interface RiskDecision {
  decision: 'ALLOW' | 'REJECT';
  checks: RiskCheck[];
  reasonCodes: string[];
  policyVersion: number;
}

export interface Preview {
  persisted: false;
  label: string;
  dataClass: string;
  evaluatedAt: string;
  book: {
    snapshotId: string;
    receivedAt: string;
    bestBid: string | null;
    bestAsk: string | null;
    spread: string | null;
    mid: string | null;
    imbalanceTop5: string | null;
    bids: Level[];
    asks: Level[];
    /** What earlier paper entries of all users took from this book. */
    takenAsks: Level[];
  };
  probability: null | {
    requestedQuantity: string;
    expectedFillQuantity: string;
    fillRatio: string;
    expectedAveragePrice: string | null;
    expectedNotional: string;
    expectedFees: FeeLine[];
    expectedFeesTotal: string;
    grossEv: string;
    netEv: string;
    netEvPerFilledUnit: string | null;
    grossEdgePerUnit: string | null;
    breakEvenProbability: string | null;
    maxLoss: string;
    maxGain: string;
    impactPerUnit: string | null;
    impliedProbabilityProxy: string | null;
  };
  scalp: null | {
    expectedFillQuantity: string;
    fillRatio: string;
    entryAveragePrice: string | null;
    entryNotional: string;
    entryFees: FeeLine[];
    entryCost: string;
    immediateExitNet: string | null;
    netAtTarget: string;
    netAtStop: string;
    breakEvenExitPrice: string | null;
    assumptionWeightedEv: string | null;
    assumptions: string[];
  };
  sizing: null | { maxQuantityWithinLimits: string; bindingConstraint: string; formula: string };
  feeSchedule: { scheduleId: string; version: string; source: string };
  account: { cash: string; marketExposure: string; realizedToday: string };
  risk: RiskDecision;
}

export interface TradeResult {
  replayed: boolean;
  /** COMPLETED (201) or QUEUED (202: durable, executed by the worker). */
  execution?: 'COMPLETED' | 'QUEUED';
  forecastId?: string | null;
  reportId: string;
  reportStatus: string;
  order: {
    status: string;
    filledQuantity: string;
    averageFillPrice: string | null;
    cancelReason: string | null;
  };
}

export interface ReportListItem {
  reportId: string;
  label: string;
  status: string;
  engine: string;
  tradeType: string;
  marketId: string;
  outcomeId: string;
  question: string;
  createdAt: string;
  closedAt: string | null;
  entryFilledQuantity: string;
  openQuantity: string | null;
  /** Net of fees, including settlement corrections. */
  realizedPnl: string;
  feesPaid: string;
  venue: string;
  category: string | null;
  strategyId: string | null;
  strategyVersion: string | null;
  executionModel: string | null;
  executionModelIsCurrent: boolean;
  result: string;
  corrections: string;
  openCostBasis: string;
}

/** Every matching trade, not only the page shown. */
export interface HistoryTotals {
  reports: number;
  openPositions: number;
  realizedPnl: string;
  feesPaid: string;
  corrections: string;
  openCostBasis: string;
}

export interface HistoryFacets {
  venue: string[];
  category: string[];
  strategy: { id: string; versions: string[] }[];
  executionModel: string[];
}

export interface DecisionItem {
  decisionId: string;
  purpose: string;
  engine: string;
  tradeType: string;
  marketId: string;
  outcomeId: string;
  decision: string;
  reasonCodes: string[];
  riskPolicyVersion: number;
  createdAt: string;
  reportId: string | null;
  classification: string;
}

/** One stored decision. Parts the current data rights do not permit showing are null. */
export interface DecisionDetail extends DecisionItem {
  question: string;
  venue: string;
  orderId: string | null;
  riskServiceVersion: string | null;
  checks: RiskCheck[];
  inputs: {
    quantity?: string | null;
    limitPrice?: string;
    timeInForce?: string;
    probability?: null | {
      value: string;
      source: string;
      uncertaintyLow: string | null;
      uncertaintyHigh: string | null;
    };
    scalp?: null | {
      targetExitPrice: string;
      stopExitPrice: string;
      maxHoldSeconds: number;
      finalOutcomeProbability: string | null;
      signalDescription: string;
    };
    rationale?: null | {
      summary: string;
      reasonsFor: string[];
      reasonsAgainst: string[];
      entryConditions: string;
      exitConditions: string;
      stopConditions: string;
    };
    reason?: string;
    note?: string | null;
  };
  evaluation: {
    evaluatedAt?: string;
    outcome?: { label: string };
    book?: null | {
      snapshotId: string;
      receivedAt: string;
      bestBid: string | null;
      bestAsk: string | null;
      spread: string | null;
      bids: Level[];
      asks: Level[];
      takenAsks?: Level[];
    };
    probability?: null | {
      expectedFillQuantity: string;
      expectedAveragePrice: string | null;
      expectedNotional: string;
      expectedFeesTotal: string;
      netEv: string;
      netEvPerFilledUnit: string | null;
      maxLoss: string;
    };
    scalp?: null | {
      expectedFillQuantity: string;
      entryAveragePrice: string | null;
      entryCost: string;
      netAtTarget: string | null;
      netAtStop: string | null;
      breakEvenExitPrice: string | null;
    };
    sizing?: null | { maxQuantityWithinLimits: string | null; bindingConstraint: string };
    account?: null | { cash: string; marketExposure: string; realizedToday: string };
    feeSchedule?: { scheduleId: string; version: string; status: string };
    capability?: { profileId: string; version: string };
    dataRights?: { outcome: string };
    bookSnapshotId?: string;
    expectedExitQuantity?: string | null;
    expectedAveragePrice?: string | null;
  };
  priceDisplay: { allowed: boolean };
  signalRights: { allowed: boolean } | null;
}

/** Which versions of the paper simulator produced the results shown, and whether they can be compared. */
export interface ExecutionModels {
  current: string;
  models: string[];
  comparable: boolean;
  note: string | null;
}

/** One row of a portfolio breakdown. `null` P&L = at least one open position has no usable price. */
export interface PortfolioGroup {
  key: string | null;
  label: string;
  executionModels: string[];
  reports: number;
  openPositions: number;
  unpricedPositions: number;
  partiallyPricedPositions: number;
  realizedPnl: string;
  unrealizedPnl: string | null;
  netPnl: string | null;
  feesPaid: string;
  corrections: string;
  openCostBasis: string;
}

export interface Portfolio {
  label: string;
  currency: string;
  startingCash: string;
  cash: string;
  realizedPnl: string;
  feesPaid: string;
  corrections: string;
  netPnl: string | null;
  executionModels: ExecutionModels;
  snapshotAt: string;
  unrealizedPnl: {
    value: string | null;
    complete: boolean;
    openPositions: number;
    unpricedPositions: number;
    partiallyPricedPositions: number;
    method: string;
  };
  breakdown?: {
    venue: PortfolioGroup[];
    market: PortfolioGroup[];
    strategy: (PortfolioGroup & { versions: PortfolioGroup[] })[];
    executionModel: PortfolioGroup[];
  };
  positions: {
    id: string;
    report_id: string;
    market_id: string;
    outcome_id: string;
    question: string;
    engine: string;
    trade_type: string;
    quantity: string;
    cost_basis: string;
    realized_pnl: string;
    opened_at: string;
    mark: {
      kind: string;
      reason?: string;
      liquidationValue?: string;
      unrealizedPnl?: string;
      fullyLiquidatable?: boolean;
      asOf?: string;
    };
  }[];
  recentLedger: {
    id: string;
    entry_type: string;
    fee_type: string | null;
    amount: string;
    realized_pnl: string;
    memo: string;
    created_at: string;
    report_id: string | null;
  }[];
}

export interface RiskPolicy {
  policyId: string;
  version: number;
  maxQuoteAgeMs: number;
  maxSpread: string;
  minFillRatio: string;
  maxPositionNotional: string;
  maxLossPerTrade: string;
  maxMarketExposure: string;
  dailyLossLimit: string;
  minNetEdgePerUnit: string;
  scalpEntriesEnabled: boolean;
  scalpMaxHoldSeconds: number;
  scalpResolutionBufferSeconds: number;
}

/** Immutable user forecast (SYN-22). Probabilities are decimal strings. */
export interface Forecast {
  id: string;
  marketId: string;
  outcomeId: string;
  probabilityYes: string;
  probabilityNo: string;
  uncertaintyLow: string | null;
  uncertaintyHigh: string | null;
  marketProbability: string | null;
  forecastType: 'USER_ESTIMATE' | 'SIGNAL_MODEL_EXPERIMENTAL';
  source: 'PROBABILITY_WORKSPACE' | 'PAPER_ENTRY' | 'SIGNAL_ENTRY';
  modelId: string;
  modelVersion: string;
  category: string;
  horizonSeconds: number;
  dataClass: 'SYNTHETIC' | 'VENUE_API';
  createdAt: string;
  expiresAt: string;
  active: boolean;
}

export interface ScoreSummary {
  segment?: string;
  scored: number;
  excludedVoid: number;
  brier: string | null;
  logLoss: string | null;
  baseRate: string | null;
  climatologyBrier: string | null;
  brierSkillScore: string | null;
  smallSample: boolean;
  reliability: {
    lowerBound: string;
    upperBound: string;
    count: number;
    meanForecast: string | null;
    observedFrequency: string | null;
    smallSample: boolean;
  }[];
}

export interface ForecastAnalytics {
  label: 'SIMULATED OUTCOMES';
  outcomesDataClass: 'SYNTHETIC';
  marketDataClasses: string[];
  methodology: Record<string, string>;
  counts: {
    total: number;
    scored: number;
    void: number;
    disputed: number;
    unresolved: number;
    traded: number;
  };
  summary: ScoreSummary;
  baseline: {
    marketImplied: {
      description: string;
      scored: number;
      yourBrier: string | null;
      marketBrier: string | null;
      skillVsMarket: string | null;
      smallSample: boolean;
    };
  };
  segments: Record<
    'category' | 'horizon' | 'model' | 'modelVersion' | 'source' | 'forecastType',
    (ScoreSummary & { segment: string })[]
  >;
  warnings: { code: string; message: string }[];
  items: {
    id: string;
    marketId: string;
    outcomeId: string;
    probabilityYes: string;
    marketProbability: string | null;
    modelId: string;
    modelVersion: string;
    source: string;
    forecastType: string;
    category: string;
    horizon: string;
    createdAt: string;
    expiresAt: string;
    traded: boolean;
    resolution: 'YES' | 'NO' | 'VOID' | 'DISPUTED' | 'UNRESOLVED';
    brier: string | null;
  }[];
  nextCursor: string | null;
}
