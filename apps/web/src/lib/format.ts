import Decimal from 'decimal.js';

/** Format a decimal string without ever converting it to a binary float. */
export function fmt(value: string | null | undefined, dp = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  try {
    return new Decimal(value).toFixed(dp);
  } catch {
    return '—';
  }
}

function group(int: string): string {
  let out = '';
  for (let i = 0; i < int.length; i += 1) {
    if (i > 0 && (int.length - i) % 3 === 0) out += ',';
    out += int[i];
  }
  return out;
}

export function money(value: string | null | undefined, dp = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  let d: Decimal;
  try {
    d = new Decimal(value);
  } catch {
    return '—';
  }
  const [int, frac] = d.abs().toFixed(dp).split('.');
  const sign = d.isNegative() && !d.isZero() ? '−' : '';
  return `${sign}$${group(int ?? '0')}${frac ? `.${frac}` : ''}`;
}

export function pct(value: string | null | undefined, dp = 1): string {
  if (value === null || value === undefined || value === '') return '—';
  try {
    return `${new Decimal(value).times(100).toFixed(dp)}%`;
  } catch {
    return '—';
  }
}

/** Seconds as the largest unit that keeps the figure readable. */
export function duration(seconds: string): string {
  const s = new Decimal(seconds);
  const [size, unit] = s.abs().gte(172_800)
    ? [86_400, 'days']
    : s.abs().gte(7_200)
      ? [3_600, 'h']
      : s.abs().gte(120)
        ? [60, 'min']
        : [1, 's'];
  return `${s.div(size!).toDecimalPlaces(1).toFixed()} ${unit}`;
}

/** A difference between two probabilities, in signed percentage points. */
export function points(value: string | null | undefined, dp = 1): string {
  if (value === null || value === undefined || value === '') return '—';
  try {
    const s = new Decimal(value).times(100).toFixed(dp);
    if (new Decimal(s).isZero()) return `${s.replace('-', '')} pts`;
    return `${s.startsWith('-') ? `−${s.slice(1)}` : `+${s}`} pts`;
  } catch {
    return '—';
  }
}

export function signClass(value: string | null | undefined): string {
  if (!value) return '';
  try {
    const d = new Decimal(value);
    return d.isZero() ? '' : d.isNegative() ? 'neg' : 'pos';
  } catch {
    return '';
  }
}

let displayTimeZone: string | undefined;

/**
 * Set by the app shell from the user's saved time-zone preference. Browser-only: on the server a
 * module variable would be shared between concurrent users' requests.
 */
export function setDisplayTimeZone(tz: string | undefined): void {
  if (typeof window !== 'undefined') displayTimeZone = tz;
}

export function dateTime(value: string | null | undefined): string {
  if (!value) return '—';
  // Explicit fields: `timeZoneName` cannot be combined with dateStyle/timeStyle (throws RangeError).
  return new Date(value).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: displayTimeZone,
    timeZoneName: 'short',
  });
}

/** Date without a time, for values whose time of day is not known. */
export function dateOnly(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

const DECIMAL_INPUT = /^(0|[1-9]\d*)(\.\d+)?$/;
export function isDecimalInput(v: string): boolean {
  return DECIMAL_INPUT.test(v.trim());
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
