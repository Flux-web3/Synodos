import { dec, toDecimalString } from '@synodos/domain/decimal';
import type { OutcomeInput } from '@synodos/domain/analysis';
import { isDecimalInput } from './format';

/**
 * Analyses of events the user submitted. There is no server storage for them: an analysis exists in page
 * memory until the user chooses to save it in this browser. Sign-out removes every saved analysis, and
 * signing in removes any that belong to a different account. Screenshots are never part of a draft.
 */
export interface DraftOutcome {
  /** Percent or cents of a $1 payout as typed, e.g. "62" or "62.5". Empty means unknown. */
  label: string;
  price: string;
  estimate: string;
  low: string;
  high: string;
}
export interface DraftEvidence {
  stance: 'FOR' | 'AGAINST';
  text: string;
  source: string;
}
export interface Draft {
  question: string;
  venue: string;
  exclusive: boolean;
  outcomes: DraftOutcome[];
  resolutionCriteria: string;
  resolutionSource: string;
  /** YYYY-MM-DD or empty. */
  deadline: string;
  /** datetime-local value or empty. */
  pricesObservedAt: string;
  priceBasis: string;
  evidence: DraftEvidence[];
  assumptions: string;
  wouldChange: string;
  /** Catalogue event the user confirmed as the same event. */
  linkedEvent: { id: string; title: string } | null;
  synthetic: boolean;
}
export interface SavedAnalysis {
  id: string;
  savedAt: string;
  draft: Draft;
}

export const EMPTY_OUTCOME: DraftOutcome = {
  label: '',
  price: '',
  estimate: '',
  low: '',
  high: '',
};
export const EMPTY_DRAFT: Draft = {
  question: '',
  venue: '',
  exclusive: true,
  outcomes: [
    { ...EMPTY_OUTCOME, label: 'Yes' },
    { ...EMPTY_OUTCOME, label: 'No' },
  ],
  resolutionCriteria: '',
  resolutionSource: '',
  deadline: '',
  pricesObservedAt: '',
  priceBasis: '',
  evidence: [],
  assumptions: '',
  wouldChange: '',
  linkedEvent: null,
  synthetic: false,
};

/** Typed percent → decimal fraction string; null when empty or not a number from 0 to 100. */
export function percentToFraction(v: string): string | null {
  if (!isDecimalInput(v)) return null;
  const d = dec(v.trim());
  return d.greaterThan(100) ? null : toDecimalString(d.div(100));
}
/** Decimal fraction → percent string for an input field. */
export const fractionToPercent = (v: string): string => toDecimalString(dec(v).times(100));

export const toOutcomeInputs = (d: Draft): OutcomeInput[] =>
  d.outcomes.map((o) => ({
    label: o.label.trim(),
    price: percentToFraction(o.price),
    estimate: percentToFraction(o.estimate),
    low: percentToFraction(o.low),
    high: percentToFraction(o.high),
  }));

const PREFIX = 'synodos.analyses.';
const MAX_SAVED = 50;
const keyOf = (userId: string) => `${PREFIX}${userId}`;

function isSaved(v: unknown): v is SavedAnalysis {
  const s = v as SavedAnalysis | null;
  return (
    !!s &&
    typeof s.id === 'string' &&
    typeof s.savedAt === 'string' &&
    typeof s.draft?.question === 'string' &&
    Array.isArray(s.draft.outcomes) &&
    Array.isArray(s.draft.evidence)
  );
}

export function listAnalyses(userId: string): SavedAnalysis[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(keyOf(userId)) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter(isSaved).map((s) => ({ ...s, draft: { ...EMPTY_DRAFT, ...s.draft } }))
      : [];
  } catch {
    return []; // storage disabled or unreadable
  }
}

/** Throws when the browser refuses storage, so the caller can say that nothing was saved. */
export function saveAnalysis(userId: string, draft: Draft, id?: string): SavedAnalysis {
  const entry = { id: id ?? crypto.randomUUID(), savedAt: new Date().toISOString(), draft };
  const rest = listAnalyses(userId).filter((s) => s.id !== entry.id);
  if (rest.length >= MAX_SAVED)
    throw new Error(`You can keep ${MAX_SAVED} analyses on a device. Delete one first.`);
  localStorage.setItem(keyOf(userId), JSON.stringify([entry, ...rest]));
  return entry;
}

export function deleteAnalysis(userId: string, id: string): void {
  const rest = listAnalyses(userId).filter((s) => s.id !== id);
  localStorage.setItem(keyOf(userId), JSON.stringify(rest));
}

function removeKeys(keep: string | null): void {
  try {
    for (const k of Object.keys(localStorage))
      if (k.startsWith(PREFIX) && k !== keep) localStorage.removeItem(k);
  } catch {
    // Storage is unavailable, so nothing was ever saved.
  }
}
export const clearAllAnalyses = () => removeKeys(null);
export const clearOtherAnalyses = (userId: string) => removeKeys(keyOf(userId));

/** Text typed on Home, handed to the Analyse page in memory so it never appears in a URL. */
let pending: string | null = null;
export const setPendingIntake = (text: string) => {
  pending = text;
};
export const takePendingIntake = (): string | null => {
  const t = pending;
  pending = null;
  return t;
};
