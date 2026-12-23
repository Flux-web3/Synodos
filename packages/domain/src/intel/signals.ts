import { canonicalJson, sha256Hex } from '../reports/integrity';
import type { MatchGrade } from './eventSemantics';

/**
 * Signal Registry domain model (SYN-78; Notion 17 §5). Signals have a durable id and immutable versions.
 * A material change creates a new version; paper positions keep the exact version they were opened on.
 */

export const SIGNAL_STATES = [
  'WATCH',
  'ENTRY_TRIGGERED',
  'ACTIVE_PAPER',
  'EXIT_TRIGGERED',
  'CLOSED_PAPER',
  'INVALIDATED',
  'EXPIRED',
  'CANCELLED',
  'NO_TRADE',
] as const;
export type SignalState = (typeof SIGNAL_STATES)[number];

/**
 * Two scopes share the canonical state names:
 * - SIGNAL scope (shared by all users): WATCH, ENTRY_TRIGGERED, EXIT_TRIGGERED, INVALIDATED, EXPIRED,
 *   CANCELLED, NO_TRADE.
 * - USER scope (one user's paper engagement with one version): ACTIVE_PAPER → CLOSED_PAPER.
 * A shared signal never becomes ACTIVE_PAPER because one user paper-traded it.
 */
export const SIGNAL_SCOPE_STATES: readonly SignalState[] = [
  'WATCH',
  'ENTRY_TRIGGERED',
  'EXIT_TRIGGERED',
  'INVALIDATED',
  'EXPIRED',
  'CANCELLED',
  'NO_TRADE',
];
export const INITIAL_SIGNAL_STATES: readonly SignalState[] = ['WATCH', 'NO_TRADE'];
export const TERMINAL_SIGNAL_STATES: readonly SignalState[] = [
  'INVALIDATED',
  'EXPIRED',
  'CANCELLED',
  'NO_TRADE',
];

const SIGNAL_TRANSITIONS: Record<SignalState, readonly SignalState[]> = {
  WATCH: ['ENTRY_TRIGGERED', 'INVALIDATED', 'EXPIRED', 'CANCELLED'],
  // An entry trigger is NOT a fill: the simulator still decides whether and how much fills.
  ENTRY_TRIGGERED: ['EXIT_TRIGGERED', 'INVALIDATED', 'EXPIRED', 'CANCELLED'],
  EXIT_TRIGGERED: ['EXPIRED', 'CANCELLED'],
  INVALIDATED: [],
  EXPIRED: [],
  CANCELLED: [],
  NO_TRADE: [],
  ACTIVE_PAPER: [],
  CLOSED_PAPER: [],
};
const USER_TRANSITIONS: Partial<Record<SignalState, readonly SignalState[]>> = {
  ACTIVE_PAPER: ['CLOSED_PAPER'],
};

export class InvalidSignalTransitionError extends Error {
  constructor(
    readonly from: SignalState | null,
    readonly to: SignalState,
  ) {
    super(`invalid signal transition ${from ?? '(new)'} → ${to}`);
    this.name = 'InvalidSignalTransitionError';
  }
}

export function canTransitionSignal(from: SignalState | null, to: SignalState): boolean {
  if (from === null) return INITIAL_SIGNAL_STATES.includes(to);
  return SIGNAL_TRANSITIONS[from].includes(to);
}
export function assertSignalTransition(from: SignalState | null, to: SignalState): void {
  if (!canTransitionSignal(from, to)) throw new InvalidSignalTransitionError(from, to);
}
export function assertUserPaperTransition(from: SignalState | null, to: SignalState): void {
  const ok = from === null ? to === 'ACTIVE_PAPER' : (USER_TRANSITIONS[from] ?? []).includes(to);
  if (!ok) throw new InvalidSignalTransitionError(from, to);
}

export type SignalStrategy = 'PROBABILITY_VALUE' | 'PRICE_SCALP';

/** Machine-checkable condition plus the human wording shown on the signal card. */
export interface SignalCondition {
  kind:
    | 'ASK_AT_OR_BELOW'
    | 'BID_AT_OR_ABOVE'
    | 'BID_AT_OR_BELOW'
    | 'MODEL_EDGE_BELOW'
    | 'DATA_UNUSABLE'
    | 'MOMENTUM_REVERSAL'
    | 'TIME_ELAPSED';
  /** Price or edge threshold (decimal string), or seconds for TIME_ELAPSED. */
  value: string;
  text: string;
}

/** Immutable content of one signal version. Everything material is inside the hash. */
export interface SignalVersionContent {
  schema: 'signal-version-v1';
  strategy: SignalStrategy;
  strategyVersion: string;
  modelVersion: string;
  featureSetVersion: string;
  propositionId: string;
  propositionHash: string;
  /** Outcome side the signal is about (contract outcome id, e.g. "yes"/"no"). */
  outcomeId: string;
  direction: 'BUY';
  horizon: 'TO_RESOLUTION_WINDOW' | 'SHORT_HORIZON';
  /** Experimental, uncalibrated model output; null for scalp signals. */
  modelProbability: {
    pYes: string;
    low: string;
    high: string;
    experimental: true;
    method: string;
  } | null;
  entry: SignalCondition[];
  exit: SignalCondition[];
  invalidation: SignalCondition[];
  maxHoldSeconds: number;
  expiresAt: string;
  evidence: {
    kind: 'UNDERLYING_FEATURES' | 'MARKET_PRICE' | 'NOTE';
    stance: 'SUPPORTS' | 'CONTRADICTS' | 'CONTEXT';
    text: string;
    ref: string;
  }[];
  marketSnapshotRefs: string[];
  observationRefs: { instrumentId: string; lastObservedAt: string; barCount: number }[];
  provenance: { dataClass: 'SYNTHETIC' | 'VENUE_API'; sources: string[] };
  rightsDecisionRef: string;
  dataQuality: { state: 'OK' | 'DEGRADED' | 'UNUSABLE'; issueCodes: string[] };
  reasonCodes: string[];
  generatedAt: string;
}

export const signalVersionHash = (c: SignalVersionContent) => sha256Hex(canonicalJson(c));

/** Fields whose change makes a NEW version (an unchanged decision does not churn versions). */
const MATERIAL_KEYS: readonly (keyof SignalVersionContent)[] = [
  'strategy',
  'strategyVersion',
  'modelVersion',
  'featureSetVersion',
  'propositionHash',
  'outcomeId',
  'direction',
  'entry',
  'exit',
  'invalidation',
  'maxHoldSeconds',
  'expiresAt',
  'rightsDecisionRef',
];

export function isMaterialChange(prev: SignalVersionContent, next: SignalVersionContent): boolean {
  if (MATERIAL_KEYS.some((k) => canonicalJson(prev[k]) !== canonicalJson(next[k]))) return true;
  // A probability move is material only if it crosses a whole percentage point.
  const pp = (c: SignalVersionContent) =>
    c.modelProbability ? c.modelProbability.pYes.slice(0, 4) : '';
  return pp(prev) !== pp(next);
}

/** Deterministic de-duplication key: one live signal per (strategy, proposition, outcome, window). */
/**
 * Entry, exit and stop of a price scalp in words, for ONE venue's own levels. The signal uses its anchor
 * venue; a position must use the plan it was opened on, never the levels of another venue.
 */
export function scalpConditions(a: {
  venueId: string;
  outcomeId: string;
  entryLimit: string | null;
  targetPrice: string | null;
  stopPrice: string | null;
  momentumTicks: string | null;
  maxHoldSeconds: number;
  reversalTicks: number;
}): Pick<SignalVersionContent, 'entry' | 'exit' | 'invalidation'> {
  return {
    entry: a.entryLimit
      ? [
          {
            kind: 'ASK_AT_OR_BELOW',
            value: a.entryLimit,
            text: `Buy ${a.outcomeId.toUpperCase()} on ${a.venueId} at or below ${a.entryLimit} (momentum ${a.momentumTicks ?? '?'} ticks on that venue's own contract path)`,
          },
        ]
      : [],
    exit: a.targetPrice
      ? [
          {
            kind: 'BID_AT_OR_ABOVE',
            value: a.targetPrice,
            text: `Take profit when the ${a.venueId} bid reaches ${a.targetPrice}`,
          },
          {
            kind: 'TIME_ELAPSED',
            value: String(a.maxHoldSeconds),
            text: `Exit after ${a.maxHoldSeconds / 60} minutes whatever the price`,
          },
        ]
      : [],
    invalidation: a.stopPrice
      ? [
          {
            kind: 'BID_AT_OR_BELOW',
            value: a.stopPrice,
            text: `Stop when the ${a.venueId} bid falls to ${a.stopPrice}`,
          },
          {
            kind: 'MOMENTUM_REVERSAL',
            value: String(a.reversalTicks),
            text: 'Invalidated if the contract price path reverses',
          },
        ]
      : [],
  };
}

export function signalDedupeKey(
  c: Pick<SignalVersionContent, 'strategy' | 'propositionId' | 'outcomeId' | 'expiresAt'>,
): string {
  return sha256Hex(`${c.strategy}|${c.propositionId}|${c.outcomeId}|${c.expiresAt}`);
}

export interface Actionability {
  actionable: boolean;
  reasonCodes: string[];
}

/**
 * A signal is actionable only with explicit entry, exit, invalidation, max-hold and expiry conditions and
 * usable data (Notion 17 §6). Otherwise it stays WATCH or NO_TRADE.
 */
export function signalActionability(c: SignalVersionContent, now: Date): Actionability {
  const reasons: string[] = [];
  if (c.entry.length === 0) reasons.push('NO_ENTRY_CONDITION');
  if (c.exit.length === 0) reasons.push('NO_EXIT_CONDITION');
  if (c.invalidation.length === 0) reasons.push('NO_INVALIDATION_CONDITION');
  if (!(c.maxHoldSeconds > 0)) reasons.push('NO_MAX_HOLD');
  if (Number.isNaN(Date.parse(c.expiresAt))) reasons.push('NO_EXPIRY');
  else if (Date.parse(c.expiresAt) <= now.getTime()) reasons.push('EXPIRED');
  if (c.dataQuality.state === 'UNUSABLE') reasons.push('DATA_UNUSABLE');
  return {
    actionable: reasons.length === 0 && c.reasonCodes.length === 0,
    reasonCodes: [...reasons, ...c.reasonCodes],
  };
}

/** Grades that may carry an actionable SignalVenueAction (EQUIVALENT only with a review, see the matcher). */
export const ACTIONABLE_GRADES: readonly MatchGrade[] = ['EXACT', 'EQUIVALENT'];
