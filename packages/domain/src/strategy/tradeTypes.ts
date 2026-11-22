import { z } from 'zod';

export const Engine = z.enum(['PROBABILITY', 'SCALP']);
export type Engine = z.infer<typeof Engine>;

/** Controlled trade types (Notion 13 §3A). Reports never invent a type outside this list. */
export const TradeType = z.enum([
  'PROBABILITY_VALUE',
  'SCALP_MOMENTUM',
  'ORDER_BOOK_IMBALANCE',
  'VOLATILITY_BREAKOUT',
  'LOW_PRICE_MOMENTUM_SCALP',
  'LOW_PRICE_MEAN_REVERSION_SCALP',
]);
export type TradeType = z.infer<typeof TradeType>;

export const TRADE_TYPES_BY_ENGINE: Record<Engine, readonly TradeType[]> = {
  PROBABILITY: ['PROBABILITY_VALUE'],
  SCALP: [
    'SCALP_MOMENTUM',
    'ORDER_BOOK_IMBALANCE',
    'VOLATILITY_BREAKOUT',
    'LOW_PRICE_MOMENTUM_SCALP',
    'LOW_PRICE_MEAN_REVERSION_SCALP',
  ],
};

/** Who initiated the decision. Sprint 0 has no automated strategy runner. */
export const Initiation = z.enum(['USER_MANUAL', 'STRATEGY_AUTOMATED']);

/** Strategy versions used when a user enters a paper trade manually through a workspace. */
export const MANUAL_STRATEGIES = {
  PROBABILITY: { strategyId: 'manual-probability', version: '0.1.0' },
  SCALP: { strategyId: 'manual-scalp', version: '0.1.0' },
} as const;

export const ExitReason = z.enum([
  'TAKE_PROFIT',
  'STOP_LOSS',
  'THESIS_INVALIDATION',
  'EDGE_CONVERGENCE',
  'TIME_EXIT',
  'SIGNAL_REVERSAL',
  'RISK_CONTROL',
  'USER_ACTION',
  'FORCED_PRE_RESOLUTION_EXIT',
]);
export type ExitReason = z.infer<typeof ExitReason>;
