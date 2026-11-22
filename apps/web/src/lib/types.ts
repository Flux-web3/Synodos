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
  realizedPnl: string | null;
  feesPaid: string | null;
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

export interface Portfolio {
  label: string;
  currency: string;
  startingCash: string;
  cash: string;
  realizedPnl: string;
  feesPaid: string;
  unrealizedPnl: { value: string; complete: boolean; method: string };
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
