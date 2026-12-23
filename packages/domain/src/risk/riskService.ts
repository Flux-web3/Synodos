import { z } from 'zod';
import { DecimalString } from '../contracts/common';
import {
  SUPPORTED_INSTRUMENT_FAMILIES,
  type InstrumentFamily,
  type MarketStatus,
} from '../contracts/market';
import { dec, type Decimal } from '../decimal';
import type { RightsDecision } from '../rights/dataRights';
import type { Engine } from '../strategy/tradeTypes';

export const RISK_SERVICE_VERSION = 'risk-service-v1';

export const RiskPolicy = z.object({
  policyId: z.string().min(1),
  version: z.number().int().positive(),
  maxQuoteAgeMs: z.number().int().positive(),
  maxSpread: DecimalString,
  minFillRatio: DecimalString,
  maxPositionNotional: DecimalString,
  maxLossPerTrade: DecimalString,
  maxMarketExposure: DecimalString,
  dailyLossLimit: DecimalString,
  minNetEdgePerUnit: DecimalString,
  scalpEntriesEnabled: z.boolean(),
  scalpMaxHoldSeconds: z.number().int().positive(),
  scalpResolutionBufferSeconds: z.number().int().nonnegative(),
});
export type RiskPolicy = z.infer<typeof RiskPolicy>;

export interface RiskInput {
  mode: string;
  engine: Engine;
  now: Date;
  market: { status: MarketStatus; instrumentFamily: InstrumentFamily; closeTime: Date } | null;
  bookReceivedAt: Date | null;
  dataRights: RightsDecision | null;
  capability: { ok: boolean; violations: string[] } | null;
  feeScheduleKnown: boolean;
  evaluation: {
    requestedQuantity: Decimal;
    expectedFillQuantity: Decimal;
    expectedCost: Decimal;
    maxLoss: Decimal;
    spread: Decimal | null;
    /** Required for PROBABILITY; null for SCALP. */
    netEvPerFilledUnit: Decimal | null;
  } | null;
  exitPlan: {
    thesisInvalidation: string | null;
    takeProfit: Decimal | null;
    stopLoss: Decimal | null;
    maxHoldSeconds: number | null;
    /**
     * Scalps, and Probability entries from a signal (their stop is monitored): the book the stop is
     * measured against, which is also the one the entry fills on. Absent: no stop price is planned.
     */
    protection?: {
      bestBid: Decimal | null;
      /** At least one tick; a signal keeps the distance of its strategy. */
      minStopDistance: Decimal;
      /**
       * Share the bids at or above the stop can absorb, of this order and everything already held in the
       * outcome together. Null: a manual stop, which nothing monitors.
       */
      exitDepthRatio: Decimal | null;
      /** A stop set from the entry price: what an entry at today's average price may lose down to it. */
      lossToStop?: { averageEntryPrice: Decimal | null; below: Decimal };
    };
  };
  account: { availableCash: Decimal; marketExposure: Decimal; realizedPnlToday: Decimal } | null;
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
  policyId: string;
  policyVersion: number;
  serviceVersion: typeof RISK_SERVICE_VERSION;
  evaluatedAt: string;
}

/**
 * Central pre-trade risk authority. Pure and deterministic. Every check fails closed when its inputs
 * are missing. No strategy or model can bypass it: the API only creates orders on ALLOW.
 */
export function evaluateRisk(input: RiskInput, policy: RiskPolicy): RiskDecision {
  const checks: RiskCheck[] = [];
  const add = (code: string, passed: boolean, detail: string) =>
    checks.push({ code, passed, detail });
  const missing = (code: string) => add(code, false, 'MISSING_INPUT — fails closed');

  add(
    'MODE_PAPER_ONLY',
    input.mode === 'PAPER',
    `mode=${input.mode}; only PAPER exists in this release`,
  );

  if (!input.market) missing('MARKET_TRADABLE');
  else {
    add('MARKET_TRADABLE', input.market.status === 'OPEN', `status=${input.market.status}`);
    add(
      'INSTRUMENT_SUPPORTED',
      SUPPORTED_INSTRUMENT_FAMILIES.includes(input.market.instrumentFamily),
      `family=${input.market.instrumentFamily}`,
    );
    add(
      'MARKET_NOT_PAST_CLOSE',
      input.now < input.market.closeTime,
      `closeTime=${input.market.closeTime.toISOString()}`,
    );
  }

  if (!input.bookReceivedAt) missing('QUOTE_FRESH');
  else {
    const age = input.now.getTime() - input.bookReceivedAt.getTime();
    add(
      'QUOTE_FRESH',
      age >= 0 && age <= policy.maxQuoteAgeMs,
      `ageMs=${age}; max=${policy.maxQuoteAgeMs}`,
    );
  }

  if (!input.dataRights) missing('DATA_RIGHTS');
  else {
    add(
      'DATA_RIGHTS',
      input.dataRights.outcome === 'ALLOW',
      `${input.dataRights.outcome} (${input.dataRights.reasonCodes.join(',')}) policy=${input.dataRights.policyId}@${input.dataRights.policyVersion}`,
    );
  }

  if (!input.capability) missing('ORDER_CAPABILITY');
  else
    add(
      'ORDER_CAPABILITY',
      input.capability.ok,
      input.capability.ok ? 'conforms' : input.capability.violations.join(','),
    );

  add(
    'FEE_SCHEDULE_KNOWN',
    input.feeScheduleKnown,
    input.feeScheduleKnown ? 'known' : 'unknown fees are never assumed zero',
  );

  const ev = input.evaluation;
  if (!ev) missing('EVALUATION');
  else {
    const fillRatio = ev.requestedQuantity.isZero()
      ? dec('0')
      : ev.expectedFillQuantity.dividedBy(ev.requestedQuantity);
    add(
      'DEPTH_SUFFICIENT',
      fillRatio.greaterThanOrEqualTo(dec(policy.minFillRatio)) &&
        ev.expectedFillQuantity.greaterThan(0),
      `expectedFillRatio=${fillRatio.toFixed(4)}; min=${policy.minFillRatio}`,
    );
    if (ev.spread === null) missing('SPREAD_WITHIN_LIMIT');
    else
      add(
        'SPREAD_WITHIN_LIMIT',
        ev.spread.lessThanOrEqualTo(dec(policy.maxSpread)),
        `spread=${ev.spread.toFixed()}; max=${policy.maxSpread}`,
      );
    add(
      'POSITION_NOTIONAL_LIMIT',
      ev.expectedCost.lessThanOrEqualTo(dec(policy.maxPositionNotional)),
      `cost=${ev.expectedCost.toFixed()}; max=${policy.maxPositionNotional}`,
    );
    add(
      'MAX_LOSS_LIMIT',
      ev.maxLoss.lessThanOrEqualTo(dec(policy.maxLossPerTrade)),
      `maxLoss=${ev.maxLoss.toFixed()}; max=${policy.maxLossPerTrade}`,
    );
    if (input.engine === 'PROBABILITY') {
      if (ev.netEvPerFilledUnit === null) missing('NET_EDGE_ABOVE_FLOOR');
      else
        add(
          'NET_EDGE_ABOVE_FLOOR',
          ev.netEvPerFilledUnit.greaterThanOrEqualTo(dec(policy.minNetEdgePerUnit)),
          `netEvPerUnit=${ev.netEvPerFilledUnit.toFixed(6)}; floor=${policy.minNetEdgePerUnit}`,
        );
    }
  }

  if (!input.account) missing('CAPITAL_AVAILABLE');
  else if (ev) {
    add(
      'CAPITAL_AVAILABLE',
      ev.expectedCost.lessThanOrEqualTo(input.account.availableCash),
      `cost=${ev.expectedCost.toFixed()}; cash=${input.account.availableCash.toFixed()}`,
    );
    const after = input.account.marketExposure.plus(ev.expectedCost);
    add(
      'MARKET_EXPOSURE_LIMIT',
      after.lessThanOrEqualTo(dec(policy.maxMarketExposure)),
      `exposureAfter=${after.toFixed()}; max=${policy.maxMarketExposure}`,
    );
    add(
      'DAILY_LOSS_LIMIT',
      input.account.realizedPnlToday.negated().lessThan(dec(policy.dailyLossLimit)),
      `realizedToday=${input.account.realizedPnlToday.toFixed()}; limit=${policy.dailyLossLimit}`,
    );
  }

  // The position is sold once the bid is at or below the stop: a stop already reached is not a plan.
  const checkStop = (stop: Decimal | null) => {
    const p = input.exitPlan.protection;
    if (!stop || !p?.bestBid) missing('STOP_BELOW_BID');
    else
      add(
        'STOP_BELOW_BID',
        p.minStopDistance.greaterThan(0) &&
          p.bestBid.minus(stop).greaterThanOrEqualTo(p.minStopDistance),
        `bid=${p.bestBid.toFixed()}; stop=${stop.toFixed()}; minDistance=${p.minStopDistance.toFixed()}`,
      );
    if (p?.exitDepthRatio)
      add(
        'EXIT_DEPTH_SUFFICIENT',
        p.exitDepthRatio.greaterThanOrEqualTo(dec(policy.minFillRatio)),
        `exitFillRatio=${p.exitDepthRatio.toFixed(4)}; min=${policy.minFillRatio}`,
      );
    if (p?.lossToStop) {
      const entry = p.lossToStop.averageEntryPrice;
      if (!stop || !entry) missing('STOP_LOSS_WITHIN_PLAN');
      else
        add(
          'STOP_LOSS_WITHIN_PLAN',
          entry.minus(stop).lessThan(p.lossToStop.below),
          `entry=${entry.toFixed(6)}; stop=${stop.toFixed()}; lossPerContract must be below ${p.lossToStop.below.toFixed()}`,
        );
    }
  };
  if (input.engine === 'PROBABILITY') {
    add(
      'EXIT_PLAN_DEFINED',
      !!input.exitPlan.thesisInvalidation?.trim(),
      'probability trades require a thesis-invalidation exit condition',
    );
    if (input.exitPlan.protection) checkStop(input.exitPlan.stopLoss);
  } else {
    add(
      'SCALP_ENTRIES_ENABLED',
      policy.scalpEntriesEnabled,
      'DEC-012 default: scalp entries OFF until enabled in settings',
    );
    const { takeProfit, stopLoss, maxHoldSeconds } = input.exitPlan;
    add(
      'EXIT_PLAN_DEFINED',
      !!takeProfit && !!stopLoss && !!maxHoldSeconds,
      'scalp requires take-profit, stop-loss and max hold',
    );
    if (stopLoss) checkStop(stopLoss);
    if (maxHoldSeconds) {
      add(
        'MAX_HOLD_WITHIN_LIMIT',
        maxHoldSeconds <= policy.scalpMaxHoldSeconds,
        `maxHold=${maxHoldSeconds}s; limit=${policy.scalpMaxHoldSeconds}s`,
      );
      if (input.market) {
        const latestExit =
          input.now.getTime() + (maxHoldSeconds + policy.scalpResolutionBufferSeconds) * 1000;
        add(
          'PRE_RESOLUTION_BUFFER',
          latestExit <= input.market.closeTime.getTime(),
          `maxHold + buffer(${policy.scalpResolutionBufferSeconds}s) must end before market close`,
        );
      }
    }
  }

  const failed = checks.filter((c) => !c.passed);
  return {
    decision: failed.length === 0 ? 'ALLOW' : 'REJECT',
    checks,
    reasonCodes: failed.map((c) => c.code),
    policyId: policy.policyId,
    policyVersion: policy.version,
    serviceVersion: RISK_SERVICE_VERSION,
    evaluatedAt: input.now.toISOString(),
  };
}

export interface ExitRiskInput {
  mode: string;
  now: Date;
  marketStatus: MarketStatus | null;
  bookReceivedAt: Date | null;
  dataRights: RightsDecision | null;
  capability: { ok: boolean; violations: string[] } | null;
  feeScheduleKnown: boolean;
  positionQuantity: Decimal;
  exitQuantity: Decimal;
}

/**
 * Exit gate. Exits reduce exposure, so entry-only limits (edge floor, exposure caps, daily loss) do not
 * apply; freshness, permissions, venue capability and position size still fail closed.
 */
export function evaluateExitRisk(input: ExitRiskInput, policy: RiskPolicy): RiskDecision {
  const checks: RiskCheck[] = [];
  const add = (code: string, passed: boolean, detail: string) =>
    checks.push({ code, passed, detail });
  add('MODE_PAPER_ONLY', input.mode === 'PAPER', `mode=${input.mode}`);
  add(
    'MARKET_TRADABLE',
    input.marketStatus === 'OPEN',
    `status=${input.marketStatus ?? 'MISSING'}`,
  );
  if (!input.bookReceivedAt) add('QUOTE_FRESH', false, 'MISSING_INPUT — fails closed');
  else {
    const age = input.now.getTime() - input.bookReceivedAt.getTime();
    add(
      'QUOTE_FRESH',
      age >= 0 && age <= policy.maxQuoteAgeMs,
      `ageMs=${age}; max=${policy.maxQuoteAgeMs}`,
    );
  }
  add(
    'DATA_RIGHTS',
    input.dataRights?.outcome === 'ALLOW',
    `${input.dataRights?.outcome ?? 'MISSING'}`,
  );
  add(
    'ORDER_CAPABILITY',
    !!input.capability?.ok,
    input.capability?.violations.join(',') || (input.capability ? 'conforms' : 'MISSING'),
  );
  add('FEE_SCHEDULE_KNOWN', input.feeScheduleKnown, input.feeScheduleKnown ? 'known' : 'unknown');
  add(
    'POSITION_SUFFICIENT',
    input.exitQuantity.greaterThan(0) &&
      input.exitQuantity.lessThanOrEqualTo(input.positionQuantity),
    `exit=${input.exitQuantity.toFixed()}; held=${input.positionQuantity.toFixed()}`,
  );
  const failed = checks.filter((c) => !c.passed);
  return {
    decision: failed.length ? 'REJECT' : 'ALLOW',
    checks,
    reasonCodes: failed.map((c) => c.code),
    policyId: policy.policyId,
    policyVersion: policy.version,
    serviceVersion: RISK_SERVICE_VERSION,
    evaluatedAt: input.now.toISOString(),
  };
}
