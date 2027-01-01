import { dec, type Decimal, isDecimalString, ONE, sum, toDecimalString } from '../decimal';

/**
 * User-submitted event analysis: conservative text extraction plus deterministic comparison arithmetic.
 *
 * Nothing here estimates a probability. Extraction only copies values that are literally present in the
 * text, reports what it could not read, and every value must be confirmed by the user before use. The
 * comparison uses the prices and estimates the user supplied; a missing value stays missing.
 */

export type PriceUnit = 'CENTS' | 'PERCENT' | 'DOLLARS';

export interface ExtractedOutcome {
  label: string;
  /** Displayed price as a decimal fraction of a $1 payout, e.g. "0.62". */
  price: string;
  unit: PriceUnit;
}

export interface ExtractedEvent {
  question: string | null;
  venue: string | null;
  outcomes: ExtractedOutcome[];
  resolutionCriteria: string | null;
  resolutionSource: string | null;
  /** Calendar date as YYYY-MM-DD; text rarely states a time zone, so none is invented. */
  deadline: string | null;
  /** Lines that were not used, so the user can see what was ignored. */
  unread: string[];
}

export const MAX_EVENT_TEXT = 8000;
const MAX_OUTCOMES = 20;

const VENUES: [RegExp, string][] = [
  [/\bkalshi\b/i, 'Kalshi'],
  [/\bpolymarket\b/i, 'Polymarket'],
  [/\bmanifold\b/i, 'Manifold'],
  [/\bpredictit\b/i, 'PredictIt'],
  [/\bmetaculus\b/i, 'Metaculus'],
  [/\brobinhood\b/i, 'Robinhood'],
];

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTH_RE =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** Only unambiguous dates: ISO, or a named month with a year. "03/04/2027" is never guessed. */
export function findDate(text: string): string | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return calendarDate(iso[1]!, Number(iso[2]), Number(iso[3]));
  const mdy = new RegExp(
    `\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`,
    'i',
  ).exec(text);
  if (mdy) return calendarDate(mdy[3]!, monthNumber(mdy[1]!), Number(mdy[2]));
  const dmy = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\.?,?\\s+(\\d{4})\\b`,
    'i',
  ).exec(text);
  if (dmy) return calendarDate(dmy[3]!, monthNumber(dmy[2]!), Number(dmy[1]));
  return null;
}
const monthNumber = (m: string) =>
  MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3))) + 1;
function calendarDate(year: string, month: number, day: number): string | null {
  const d = new Date(Date.UTC(Number(year), month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

/** "62¢", "62c", "62%", "$0.62" → a fraction. A bare number has no unit and is not a price. */
function readPrice(token: string): { price: string; unit: PriceUnit } | null {
  const m = /^(\$?)(\d{1,3}(?:\.\d{1,4})?|\.\d{1,4})\s*(¢|c|%)?$/i.exec(token.trim());
  if (!m) return null;
  const n = m[2]!.startsWith('.') ? `0${m[2]}` : m[2]!.replace(/^0+(?=\d)/, '');
  const suffix = m[3]?.toLowerCase();
  let value: Decimal;
  let unit: PriceUnit;
  if (m[1]) {
    if (suffix) return null;
    value = dec(n);
    unit = 'DOLLARS';
  } else if (suffix) {
    value = dec(n).div(100);
    unit = suffix === '%' ? 'PERCENT' : 'CENTS';
  } else return null;
  if (value.greaterThan(ONE)) return null;
  return { price: toDecimalString(value), unit };
}

const PRICE = String.raw`(?:\$\s?(?:\d{1,3}(?:\.\d{1,4})?|\.\d{1,4})|(?:\d{1,3}(?:\.\d{1,4})?)\s*(?:¢|c\b|%))`;
const YES_NO = new RegExp(String.raw`\b(yes|no)\b\s*[:@–—-]?\s*(${PRICE})`, 'gi');
const LABEL_PRICE = new RegExp(String.raw`^(.{1,120}?)[\s:|–—-]+(${PRICE})$`, 'i');
const RULES =
  /^(?:this market (?:will )?resolves?|resolves? (?:to|as|yes|no|if)|resolution (?:criteria|rules)\s*:|rules?\s*:|if )/i;
const SOURCE = /(?:resolution source|source)\s*:\s*(.+)$|\baccording to\s+([^.;]+)/i;
const DEADLINE =
  /\b(?:clos(?:es|ing)|expir(?:es|y|ation)|ends?|deadline|resolves?|resolution date|settles?|by|before|on)\b/i;
const NOISE = /\b(?:vol(?:ume)?|liquidity|traders?|comments?|open interest)\b/i;

export function extractEvent(input: string): ExtractedEvent {
  const lines = input
    .slice(0, MAX_EVENT_TEXT)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const out: ExtractedEvent = {
    question: null,
    venue: null,
    outcomes: [],
    resolutionCriteria: null,
    resolutionSource: null,
    deadline: null,
    unread: [],
  };
  const rules: string[] = [];
  const used = new Set<number>();
  const labels = new Set<string>();
  const addOutcome = (label: string, token: string): boolean => {
    const p = readPrice(token.replace(/\$\s/, '$'));
    const key = label.toLowerCase();
    if (!p || labels.has(key) || out.outcomes.length >= MAX_OUTCOMES) return false;
    labels.add(key);
    out.outcomes.push({ label, ...p });
    return true;
  };

  lines.forEach((line, i) => {
    out.venue ??= VENUES.find(([re]) => re.test(line))?.[1] ?? null;
    const isRule = RULES.test(line);
    const source = SOURCE.exec(line);
    if (source && !out.resolutionSource) {
      out.resolutionSource = (source[1] ?? source[2] ?? '').trim().replace(/\.$/, '') || null;
      used.add(i);
    }
    if (isRule) {
      const body = line.replace(/^(?:resolution (?:criteria|rules)|rules?)\s*:\s*/i, '');
      if (body) rules.push(body);
      used.add(i);
    } else if (!out.question && line.includes('?')) {
      out.question = line.slice(0, line.lastIndexOf('?') + 1);
      used.add(i);
    } else if (!NOISE.test(line)) {
      const pairs = [...line.matchAll(YES_NO)];
      if (pairs.length) {
        for (const p of pairs) {
          if (addOutcome(p[1]!.toLowerCase() === 'yes' ? 'Yes' : 'No', p[2]!)) used.add(i);
        }
      } else {
        const m = LABEL_PRICE.exec(line);
        if (m && addOutcome(m[1]!.replace(/^[\s•*·-]+/, '').trim(), m[2]!)) used.add(i);
      }
    }
    if (!out.deadline && DEADLINE.test(line)) {
      const d = findDate(line);
      if (d) {
        out.deadline = d;
        used.add(i);
      }
    }
  });

  // No question mark anywhere: the first unused line is offered as the question, for the user to check.
  if (!out.question) {
    const i = lines.findIndex((l, j) => !used.has(j) && l.length >= 12 && !NOISE.test(l));
    if (i >= 0) {
      out.question = lines[i]!;
      used.add(i);
    }
  }
  out.resolutionCriteria = rules.length ? rules.join(' ') : null;
  out.unread = lines.filter((_, i) => !used.has(i));
  return out;
}

export interface OutcomeInput {
  label: string;
  price: string | null;
  estimate: string | null;
  low: string | null;
  high: string | null;
}

export interface OutcomeComparison {
  label: string;
  price: string | null;
  /** Price divided by the sum of all prices; only when outcomes are exclusive and all are priced. */
  normalised: string | null;
  estimate: string | null;
  low: string | null;
  high: string | null;
  /** Estimate minus displayed price. Per $1 payout this is also expected value BEFORE fees. */
  difference: string | null;
  /** Whether the displayed price lies inside the user's own range. */
  priceInsideRange: boolean | null;
}

export interface EventComparison {
  outcomes: OutcomeComparison[];
  priceSum: string | null;
  /** priceSum − 1 for exclusive outcomes: the market's margin, or stale prices when negative. */
  overround: string | null;
  estimateSum: string | null;
}

const fraction = (v: string | null): Decimal | null => {
  if (v === null || !isDecimalString(v)) return null;
  const d = dec(v);
  return d.isNegative() || d.greaterThan(ONE) ? null : d;
};
const out = (d: Decimal | null) => (d === null ? null : toDecimalString(d.toDecimalPlaces(6)));

export function compareEvent(inputs: OutcomeInput[], exclusive: boolean): EventComparison {
  const rows = inputs.map((o) => ({
    label: o.label,
    price: fraction(o.price),
    estimate: fraction(o.estimate),
    low: fraction(o.low),
    high: fraction(o.high),
  }));
  const all = (k: 'price' | 'estimate') =>
    rows.length > 1 && rows.every((r) => r[k] !== null) ? sum(rows.map((r) => r[k]!)) : null;
  const priceSum = exclusive ? all('price') : null;
  return {
    outcomes: rows.map((r) => ({
      label: r.label,
      price: out(r.price),
      normalised: priceSum && !priceSum.isZero() && r.price ? out(r.price.div(priceSum)) : null,
      estimate: out(r.estimate),
      low: out(r.low),
      high: out(r.high),
      difference: r.price && r.estimate ? out(r.estimate.minus(r.price)) : null,
      priceInsideRange:
        r.price && r.low && r.high
          ? r.price.greaterThanOrEqualTo(r.low) && r.price.lessThanOrEqualTo(r.high)
          : null,
    })),
    priceSum: out(priceSum),
    overround: priceSum ? out(priceSum.minus(ONE)) : null,
    estimateSum: exclusive ? out(all('estimate')) : null,
  };
}

export type CheckState = 'OK' | 'CHECK' | 'MISSING';
export interface QualityCheck {
  code: string;
  state: CheckState;
  label: string;
  detail: string;
}

export interface QualityInput {
  outcomes: OutcomeInput[];
  exclusive: boolean;
  resolutionCriteria: string;
  resolutionSource: string;
  /** ISO instant, or null when unknown. */
  deadline: string | null;
  /** When the user says the prices were observed. */
  pricesObservedAt: string | null;
  supporting: number;
  contradicting: number;
}

const STALE_PRICE_MS = 60 * 60_000;

/** Completeness and consistency of what was submitted. These are facts about the input, not a forecast. */
export function eventQuality(i: QualityInput, now: Date): QualityCheck[] {
  const c = compareEvent(i.outcomes, i.exclusive);
  const checks: QualityCheck[] = [];
  const add = (code: string, state: CheckState, label: string, detail: string) =>
    checks.push({ code, state, label, detail });

  add(
    'CRITERIA',
    i.resolutionCriteria.trim() ? 'OK' : 'MISSING',
    'Resolution criteria',
    i.resolutionCriteria.trim()
      ? 'Recorded as you supplied them. SYNODOS has not verified them.'
      : 'Without the exact wording, an outcome can resolve differently from what you expect.',
  );
  add(
    'SOURCE',
    i.resolutionSource.trim() ? 'OK' : 'MISSING',
    'Resolution source',
    i.resolutionSource.trim()
      ? i.resolutionSource.trim()
      : 'Who or what decides the result is not recorded.',
  );
  const due = i.deadline ? Date.parse(i.deadline) : NaN;
  add(
    'DEADLINE',
    Number.isNaN(due) ? 'MISSING' : due <= now.getTime() ? 'CHECK' : 'OK',
    'Deadline',
    Number.isNaN(due)
      ? 'No deadline recorded.'
      : due <= now.getTime()
        ? 'The deadline has passed. The event may already be decided.'
        : 'In the future.',
  );
  const priced = c.outcomes.filter((o) => o.price !== null).length;
  add(
    'PRICES',
    priced === 0 ? 'MISSING' : priced < c.outcomes.length ? 'CHECK' : 'OK',
    'Displayed prices',
    priced === 0
      ? 'No prices, so there is nothing to compare an estimate with.'
      : `${priced} of ${c.outcomes.length} outcomes have a price.`,
  );
  if (priced > 0) {
    const seen = i.pricesObservedAt ? Date.parse(i.pricesObservedAt) : NaN;
    const age = now.getTime() - seen;
    add(
      'PRICE_AGE',
      Number.isNaN(seen) ? 'MISSING' : age > STALE_PRICE_MS || age < -60_000 ? 'CHECK' : 'OK',
      'Price time',
      Number.isNaN(seen)
        ? 'When the prices were seen is not recorded.'
        : age < -60_000
          ? 'The recorded time is in the future.'
          : age > STALE_PRICE_MS
            ? 'More than an hour old. The market may have moved.'
            : 'Seen within the last hour.',
    );
  }
  if (c.overround !== null) {
    const o = dec(c.overround);
    const odd = o.isNegative() || o.greaterThan(dec('0.1'));
    add(
      'PRICE_SUM',
      odd ? 'CHECK' : 'OK',
      'Price total',
      odd
        ? 'The prices do not add up to roughly 100%. An outcome may be missing, or a price misread.'
        : 'The prices add up to roughly 100%.',
    );
  }
  if (c.estimateSum !== null) {
    const off = dec(c.estimateSum).minus(ONE).abs().greaterThan(dec('0.005'));
    add(
      'ESTIMATE_SUM',
      off ? 'CHECK' : 'OK',
      'Your estimates',
      off ? 'Estimates for exclusive outcomes should total 100%.' : 'Total 100%.',
    );
  }
  const badRange = i.outcomes.some((o) => {
    const [l, e, h] = [fraction(o.low), fraction(o.estimate), fraction(o.high)];
    return (
      (l && h && l.greaterThan(h)) || (l && e && l.greaterThan(e)) || (h && e && h.lessThan(e))
    );
  });
  if (badRange)
    add('RANGE', 'CHECK', 'Your range', 'An estimate falls outside its own low to high range.');
  add(
    'EVIDENCE',
    i.supporting && i.contradicting ? 'OK' : i.supporting || i.contradicting ? 'CHECK' : 'MISSING',
    'Evidence on both sides',
    i.supporting && i.contradicting
      ? `${i.supporting} for, ${i.contradicting} against.`
      : i.supporting || i.contradicting
        ? 'Evidence points one way only. Look for the strongest opposing case.'
        : 'No evidence recorded.',
  );
  return checks;
}

const STOP = new Set(
  'will the and for with from that this than before after above below reach have has been its into over under any are was were not does did who what when which yes market event fictional'.split(
    ' ',
  ),
);

/** Distinct search words, longest first: used to look for the same event in the SYNODOS catalogue. */
export function searchTerms(question: string, max = 4): string[] {
  const words = tokens(question).filter((w) => !/^\d+$/.test(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, max);
}
const tokens = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2 && !STOP.has(w));

/** Meaningful words two questions share; bare numbers and years do not count. A lexical hint only, never proof of the same event. */
export function sharedWords(a: string, b: string): string[] {
  const other = new Set(tokens(b));
  return [...new Set(tokens(a))].filter((w) => !/^\d+$/.test(w) && other.has(w));
}
