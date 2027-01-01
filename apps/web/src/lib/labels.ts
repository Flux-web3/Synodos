import Decimal from 'decimal.js';

/**
 * Plain words for the codes the API records. Audit screens show the label with its code beside it, so a
 * reader understands the row and can still match it to an export. An unknown code falls back to its own
 * words, never to a guess at what it means.
 */
const LABELS: Record<string, string> = {
  PROBABILITY: 'Probability',
  SCALP: 'Scalp',
  PROBABILITY_VALUE: 'Probability / value',
  SCALP_MOMENTUM: 'Momentum scalp',
  ORDER_BOOK_IMBALANCE: 'Order-book imbalance',
  VOLATILITY_BREAKOUT: 'Volatility breakout',
  LOW_PRICE_MOMENTUM_SCALP: 'Low-price momentum',
  LOW_PRICE_MEAN_REVERSION_SCALP: 'Low-price mean reversion',
  USER_ESTIMATE: 'Your estimate',
  BINARY_OUTCOME: 'Yes / no contract',
  ATOMIC_COMBO: 'Combination contract',
  SETTLEMENT: 'Settlement',
  TRADE_BUY: 'Buy',
  TRADE_SELL: 'Sell',
  FEE: 'Fee',
  VENUE_TAKER: 'Venue taker fee',
  SIMULATED_DEPOSIT: 'Simulated deposit',
  MAX_LOSS_PER_TRADE: 'maximum loss per trade',
  MAX_POSITION_NOTIONAL: 'maximum position cost',
  AVAILABLE_CASH: 'available paper cash',
  PROBABILITY_WORKSPACE: 'Probability workspace',
  PAPER_ENTRY: 'Paper entry',
  SIGNAL_ENTRY: 'Signal entry',
  // Fundamental events
  CEX_LISTING: 'Centralized exchange listing',
  CEX_DELISTING: 'Centralized exchange delisting',
  CEX_RESTRICTION: 'Centralized exchange restriction',
  ONCHAIN_FLOW: 'On-chain flow',
  // Report timeline
  TradeReportCreated: 'Report created',
  TradeReportEntrySnapshotFrozen: 'Decision snapshot frozen',
  TradeReportFirstFill: 'First fill',
  TradeReportPartialFill: 'Partial fill',
  TradeReportOrderUpdated: 'Order updated',
  TradeReportExitRequested: 'Exit requested',
  TradeReportPartialExit: 'Partial exit',
  TradeReportClosed: 'Position closed',
  TradeReportSettled: 'Position settled',
  TradeReportSettlementCorrected: 'Settlement corrected',
  TradeReportResolutionReview: 'Resolution under review',
  TradeReportReconciled: 'Records reconciled',
  TradeReportRiskEvent: 'Risk event',
  TradeReportUnfilled: 'Order not filled',
  // Risk checks
  MODE_PAPER_ONLY: 'Paper mode',
  MARKET_TRADABLE: 'Market open',
  INSTRUMENT_SUPPORTED: 'Instrument supported',
  MARKET_NOT_PAST_CLOSE: 'Before market close',
  QUOTE_FRESH: 'Quote fresh',
  DATA_RIGHTS: 'Data permission',
  ORDER_CAPABILITY: 'Venue order rules',
  FEE_SCHEDULE_KNOWN: 'Fees known',
  DEPTH_SUFFICIENT: 'Enough depth',
  SPREAD_WITHIN_LIMIT: 'Spread',
  POSITION_NOTIONAL_LIMIT: 'Position cost',
  MAX_LOSS_LIMIT: 'Maximum loss',
  NET_EDGE_ABOVE_FLOOR: 'Net edge',
  CAPITAL_AVAILABLE: 'Paper cash',
  MARKET_EXPOSURE_LIMIT: 'Market exposure',
  DAILY_LOSS_LIMIT: 'Daily loss',
  EXIT_PLAN_DEFINED: 'Exit plan',
  SCALP_ENTRIES_ENABLED: 'Scalp entries enabled',
  MAX_HOLD_WITHIN_LIMIT: 'Hold time',
  PRE_RESOLUTION_BUFFER: 'Time before close',
  POSITION_SUFFICIENT: 'Position size',
  SIGNAL_MODEL_EXPERIMENTAL: 'Experimental model',
  CAPITAL_AVAILABLE_AFTER_RESERVATIONS: 'Paper cash after pending orders',
  MARKET_EXPOSURE_AFTER_RESERVATIONS: 'Exposure after pending orders',
};

export function label(code: string | null | undefined): string {
  if (!code) return '—';
  const known = LABELS[code];
  if (known) return known;
  // Only codes are reworded; text that already reads as words is left alone.
  if (!/^[A-Z][A-Z0-9_]+$/.test(code)) return code;
  const words = code.replaceAll('_', ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "1 signal", "3 signals". */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A hold time in the units a person would use. */
export function duration(seconds: number | null | undefined): string {
  if (!seconds) return '—';
  const min = Math.round(seconds / 60);
  if (min < 120) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} days ${h % 24} h` : `${h / 24} days`;
}

const LONG_DECIMAL = /(?<![\w.])\d+\.\d{5,}(?![\w.])/g;

/** Shorten long decimals inside prose for reading. Exports keep the recorded text. */
export const readable = (text: string) =>
  text.replace(LONG_DECIMAL, (n) => new Decimal(n).toDecimalPlaces(4).toFixed());

/** Drop trailing zeros only: a recorded risk value must never look as if it sits on the other side of a limit. */
export const trimZeros = (text: string) =>
  text.replace(LONG_DECIMAL, (n) => new Decimal(n).toFixed());
