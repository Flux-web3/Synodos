import { dec } from '../decimal';
import type { ExitReason } from '../strategy/tradeTypes';
import type { SignalState, SignalStrategy } from './signals';

/**
 * Exit rule for a paper position opened against a signal venue action. Pure and deterministic: the exit
 * monitor feeds it the position's frozen plan, the CURRENT bid on the same venue/outcome and the signal's
 * current state. Priority: risk control > invalidation > stop > target > time > reversal.
 */
export interface ExitInputs {
  strategy: SignalStrategy;
  signalState: SignalState;
  /** The operator kill switch orders this position closed, whatever state its signal is in. */
  killSwitch: boolean;
  plan: {
    exit: { targetPrice: string | null };
    stop: { price: string | null };
    maxHoldSeconds: number;
  };
  /** Entry average price, for the value strategy's relative stop. */
  entryPrice: string | null;
  bestBid: string | null;
  openedAt: Date;
  now: Date;
}

export interface ExitDecision {
  exit: boolean;
  reason: ExitReason | null;
  detail: string;
}

const none = (detail: string): ExitDecision => ({ exit: false, reason: null, detail });

export function decidePaperExit(i: ExitInputs): ExitDecision {
  if (i.killSwitch)
    return { exit: true, reason: 'RISK_CONTROL', detail: 'operator kill switch activated' };
  if (i.signalState === 'CANCELLED')
    return {
      exit: true,
      reason: 'RISK_CONTROL',
      detail: 'signal cancelled (kill switch or operator)',
    };
  if (i.signalState === 'INVALIDATED')
    return { exit: true, reason: 'THESIS_INVALIDATION', detail: 'signal invalidated' };
  const heldSeconds = (i.now.getTime() - i.openedAt.getTime()) / 1000;
  if (i.bestBid !== null) {
    const bid = dec(i.bestBid);
    if (i.plan.stop.price !== null && bid.lessThanOrEqualTo(i.plan.stop.price))
      return {
        exit: true,
        reason: 'STOP_LOSS',
        detail: `bid ${i.bestBid} ≤ stop ${i.plan.stop.price}`,
      };
    if (i.plan.exit.targetPrice !== null && bid.greaterThanOrEqualTo(i.plan.exit.targetPrice))
      return {
        exit: true,
        reason: i.strategy === 'PROBABILITY_VALUE' ? 'EDGE_CONVERGENCE' : 'TAKE_PROFIT',
        detail: `bid ${i.bestBid} ≥ target ${i.plan.exit.targetPrice}`,
      };
  }
  if (heldSeconds >= i.plan.maxHoldSeconds)
    return {
      exit: true,
      reason: 'TIME_EXIT',
      detail: `held ${Math.floor(heldSeconds)} s ≥ ${i.plan.maxHoldSeconds} s`,
    };
  if (i.strategy === 'PRICE_SCALP' && i.signalState === 'EXIT_TRIGGERED')
    return {
      exit: true,
      reason: 'SIGNAL_REVERSAL',
      detail: 'scalp momentum no longer supports the position',
    };
  return none(i.bestBid === null ? 'no bid on the venue book' : 'no exit condition met');
}
