// Types for the signal intelligence API (apps/api/src/intel/routes.ts). Every value is SYNTHETIC/PAPER.

export interface Condition {
  kind: string;
  value: string;
  text: string;
}

export interface SignalContent {
  strategy: 'PROBABILITY_VALUE' | 'PRICE_SCALP';
  strategyVersion?: string;
  modelVersion?: string;
  propositionId: string;
  outcomeId: string;
  horizon?: string;
  modelProbability?: {
    pYes: string;
    low: string;
    high: string;
    experimental: true;
    method: string;
  } | null;
  entry?: Condition[];
  exit?: Condition[];
  invalidation?: Condition[];
  maxHoldSeconds?: number;
  expiresAt: string;
  evidence?: { kind: string; stance: string; text: string; ref: string }[];
  observationRefs?: { instrumentId: string; lastObservedAt: string; barCount: number }[];
  provenance: { dataClass: string; sources: string[] };
  dataQuality: { state: string; issueCodes: string[] };
  reasonCodes: string[];
  generatedAt?: string;
}

export interface Gate {
  state: 'PASS' | 'FAIL' | 'NOT_APPLICABLE';
  reasonCodes: string[];
}
export interface Publication {
  publishable: boolean;
  actionable: boolean;
  reasonCodes: string[];
  gates: {
    sourceData: Gate;
    dataQuality: Gate;
    killSwitch: Gate;
    strategy: Gate;
    userEligibility: string;
    orderRouting: string;
    regulatory: string;
  };
}

export interface Plan {
  withheld?: boolean;
  status: 'ACTIONABLE' | 'NO_TRADE';
  reasonCodes: string[];
  listing: { listingId: string; venueId: string; marketId: string; outcomeId: string };
  match: { grade: string; actionable: boolean; reasons: string[] };
  entry?: {
    maxPrice: string | null;
    limitPrice: string | null;
    bestAskAtGeneration: string | null;
  };
  exit?: { targetPrice: string | null; bestBidAtGeneration: string | null };
  stop?: { price: string | null };
  maxHoldSeconds?: number;
  costs?: {
    feeScheduleId: string;
    expectedFeesPerUnit: string | null;
    spread: string | null;
    expectedSlippagePerUnit: string | null;
  };
  liquidity?: { plannedQuantity: string; expectedFillRatio: string };
  economics?: Record<string, string | null>;
  source?: { snapshotId: string; receivedAt: string; dataClass: string };
  userEligibility?: string;
  orderExecutability?: string;
  simulation?: { approximate: boolean; notes: string[] };
}

export interface ActionItem {
  actionId: string;
  venueId: string;
  listingId: string;
  status: string;
  grade: string;
  version?: number;
  plan: Plan;
}

export interface SignalListItem {
  signalId: string;
  strategy: string;
  propositionId: string;
  title: string;
  outcomeId: string;
  state: string;
  version: number;
  stateChangedAt: string;
  watched: boolean;
  myReportIds: string[];
  withheld: boolean;
  content: SignalContent;
  publication: Publication;
  actions: ActionItem[];
}

export const STRATEGY_LABEL: Record<string, string> = {
  PROBABILITY_VALUE: 'Probability / value',
  PRICE_SCALP: 'Price scalp',
};

export const VENUE_LABEL: Record<string, string> = {
  mock: 'Mock venue (synthetic)',
  mock_alt: 'Mock Alt venue (synthetic)',
};

/** Plain-language explanations for signal / action reason codes (raw code is shown alongside). */
export const SIGNAL_REASON_TEXT: Record<string, string> = {
  DATA_STALE: 'The reference data series is stale, so no signal is produced.',
  DATA_EMPTY_SERIES: 'There is no usable data for the reference series.',
  'GENERATION:SOURCE_UNKNOWN':
    'Rights to compute on this data source are unknown, so nothing is computed.',
  'DISPLAY:SOURCE_UNKNOWN':
    'Rights to display this data source are unknown, so details are withheld.',
  KILL_SWITCH_ENGAGED: 'The operator kill switch is engaged: no new signals or paper entries.',
  INSUFFICIENT_SAMPLE: 'Too few observations to trust the volatility estimate.',
  TOO_CLOSE_TO_RESOLUTION: 'Too close to the resolution time.',
  EDGE_BELOW_MINIMUM: 'Edge after this venue’s fees is below the minimum.',
  EDGE_WITHIN_UNCERTAINTY: 'Edge is within the model’s uncertainty band.',
  ASK_ABOVE_MAX_ENTRY: 'The ask is above the maximum entry price.',
  NO_EXIT_TARGET_ABOVE_ENTRY: 'No exit target above the entry price.',
  SPREAD_TOO_WIDE: 'This venue’s spread is too wide.',
  INSUFFICIENT_DEPTH: 'Not enough depth on this venue’s book.',
  NO_ASK_DEPTH: 'No asks on this venue’s book.',
  NO_MOMENTUM: 'No price momentum on this contract.',
  SIGNAL_REVERSAL: 'The last move reversed the direction.',
  VENUE_PATH_DISAGREES: 'This venue’s own price path points the other way.',
  MATCH_RELATED_NOT_ACTIONABLE:
    'This listing is only RELATED (different terms), so it is never actionable.',
  MATCH_UNVERIFIED_NOT_ACTIONABLE:
    'This listing’s terms could not be verified, so it is never actionable.',
  STALE_VENUE_QUOTE: 'This venue’s quote is stale.',
  SIGNAL_NOT_ACTIONABLE: 'The signal itself is not actionable.',
  ACTION_NOT_ACTIONABLE: 'This venue action is not actionable.',
  NO_ROOM_FOR_STOP: 'The price is too low to place a protective stop below it.',
  NO_BID_DEPTH: 'There are no buyers to sell to.',
  STOP_BELOW_BID: 'The stop would already be reached at the current bid.',
  INSUFFICIENT_EXIT_DEPTH: 'Too few buyers at or above the stop price.',
  SUPERSEDED_STRATEGY:
    'This plan was made by an earlier strategy version; wait for the next update.',
  SUPERSEDED_VERSION: 'A newer signal version exists; use the latest one.',
  SIGNAL_WINDOW_ELAPSED: 'The signal window has ended.',
  SIGNAL_EXPIRED: 'The signal has expired.',
  SIGNAL_INVALIDATED: 'The signal has been invalidated.',
  SIGNAL_CANCELLED: 'The signal was cancelled.',
  SIGNAL_WATCH: 'Entry conditions are not met yet.',
  SIGNAL_EXIT_TRIGGERED: 'Exit conditions are met; new entries are closed.',
  SIGNAL_NO_TRADE: 'This is a no-trade signal.',
};

export const reasonText = (code: string) =>
  SIGNAL_REASON_TEXT[code] ?? code.replaceAll('_', ' ').toLowerCase();

export function timeLeft(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'ended';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'under 1 min left';
  if (m < 60) return `${m} min left`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min left` : `${Math.floor(h / 24)} days left`;
}

// ---------------------------------------------------------------- discovery (Build 3)
export interface CatalogListing {
  listingId: string;
  venueId: string;
  marketId: string;
  wording: string;
  status: string;
  version: number;
  grade: string | null;
  actionable: boolean | null;
}
export interface CatalogItem {
  propositionId: string;
  kind: 'THRESHOLD' | 'BINARY_EVENT';
  title: string;
  category: string;
  assetId: string | null;
  observeAt: string;
  status: string;
  watched: boolean;
  resolution: string | null;
  liveSignals: number;
  entryTriggered: number;
  listings: CatalogListing[];
}
export const CATEGORIES = ['Crypto', 'Economics', 'Technology', 'Sports', 'Politics', 'Culture'];
export const GRADES = ['EXACT', 'EQUIVALENT', 'RELATED', 'UNVERIFIED'];
export const HORIZONS = ['<7d', '7-30d', '30-90d', '>90d'];
export const PROPOSITION_STATUSES = ['ACTIVE', 'EXPIRED', 'RESOLVED', 'DISPUTED', 'STALE', 'ALL'];

/** Build a query string from non-empty filter values (stable order, so equal filters give equal URLs). */
export function qs(filters: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const k of Object.keys(filters).sort()) {
    const v = filters[k];
    if (v) p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Only same-origin app paths of the expected shape are followed from an alert (never external URLs). */
export const safeAlertLink = (p: string) =>
  /^\/signals\/[0-9a-f-]{36}\?v=\d{1,6}$/.test(p) ? p : '/alerts';
