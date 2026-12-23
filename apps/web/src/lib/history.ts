export const RESULT_TEXT: Record<string, string> = {
  WIN: 'Win',
  LOSS: 'Loss',
  BREAK_EVEN: 'Break-even',
  OPEN: 'Open',
  NO_FILL: 'Not filled',
  PENDING: 'Pending',
};

export const NO_FILTERS = {
  result: '',
  venue: '',
  category: '',
  strategy: '',
  strategyVersion: '',
  executionModel: '',
  status: '',
  engine: '',
  tradeType: '',
  from: '',
  to: '',
};

/** Filters with fixed values; the others offer what the user's own trades contain. */
export const HISTORY_FILTERS = [
  [
    'status',
    'Status',
    [
      'RESOLUTION_REVIEW',
      'OPEN',
      'CLOSING',
      'CLOSED',
      'SETTLED',
      'UNFILLED',
      'CANCELLED',
      'FAILED',
      'RECONCILIATION_REQUIRED',
      'PENDING_EXECUTION',
    ],
  ],
  ['engine', 'Engine', ['PROBABILITY', 'SCALP']],
  [
    'tradeType',
    'Trade type',
    [
      'PROBABILITY_VALUE',
      'SCALP_MOMENTUM',
      'ORDER_BOOK_IMBALANCE',
      'VOLATILITY_BREAKOUT',
      'LOW_PRICE_MOMENTUM_SCALP',
      'LOW_PRICE_MEAN_REVERSION_SCALP',
    ],
  ],
] as const;

/** Local midnight at the start of a `YYYY-MM-DD` day, or of a day after it. */
function midnight(day: string, daysLater = 0): string {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + daysLater);
  return d.toISOString();
}

/** The same query string serves the list and the export, so both always hold the same trades. */
export function historyQuery(f: typeof NO_FILTERS): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v && k !== 'from' && k !== 'to') q.set(k, v);
  if (f.from) q.set('from', midnight(f.from));
  // The last day counts in full: up to, but not including, the next midnight.
  if (f.to) q.set('to', midnight(f.to, 1));
  return q.toString();
}
