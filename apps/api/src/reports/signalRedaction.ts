import {
  REPORT_SCHEMA_V1,
  type DecisionSnapshot,
  type SignalVersionContent,
} from '@synodos/domain';
import type { Queryable } from '../db/pool';
import {
  contentSources,
  RightsEvaluator,
  type RightsUse,
  type SourceRef,
} from '../intel/currentRights';

/**
 * Workstream I: a Trade Decision Report frozen from a signal embeds content derived from that signal's
 * data sources (model probability, EV/edge, conditions, the venue plan). The stored snapshot is
 * immutable and stays integrity-verifiable; what a user may SEE or EXPORT of it follows the rights in
 * force NOW (same evaluator as signal display, alerts and paper entry; R1). Fails closed: unknown,
 * malformed, expired, revoked or ambiguous policies withhold the derived content.
 */
export const WITHHELD =
  '[withheld: current data rights for this signal’s sources do not permit this use]';

/** Checks and limits that quote, or give away, a signal's own figures. */
export const SIGNAL_CHECKS: ReadonlySet<string> = new Set([
  'NET_EDGE_ABOVE_FLOOR',
  'STOP_BELOW_BID',
  'EXIT_DEPTH_SUFFICIENT',
  'STOP_LOSS_WITHIN_PLAN',
]);

export interface SignalRights {
  allowed: boolean;
  uses: RightsUse[];
  reasonCodes: string[];
}

export async function currentSignalRights(
  q: Queryable,
  at: Date,
  signal: Pick<NonNullable<DecisionSnapshot['signal']>, 'signalContent' | 'plan'>,
  uses: RightsUse[],
): Promise<SignalRights> {
  const content = signal.signalContent as Partial<
    Pick<SignalVersionContent, 'strategy' | 'provenance'>
  >;
  const venueId = (signal.plan as { listing?: { venueId?: unknown } }).listing?.venueId;
  const sources: SourceRef[] = [
    ...(content.strategy && content.provenance
      ? contentSources(content as Pick<SignalVersionContent, 'strategy' | 'provenance'>)
      : []),
    ...(typeof venueId === 'string' ? [{ kind: 'VENUE' as const, id: venueId }] : []),
  ];
  const ev = new RightsEvaluator(q, at);
  const reasonCodes: string[] = [];
  let allowed = sources.length > 0;
  if (!allowed) reasonCodes.push('NO_SOURCES');
  for (const use of uses) {
    const r = await ev.evaluate(sources, use);
    if (!r.allowed) {
      allowed = false;
      reasonCodes.push(...r.reasonCodes.map((c) => `${use}:${c}`));
    }
  }
  return { allowed, uses, reasonCodes: [...new Set(reasonCodes)] };
}

/** Withhold every snapshot field derived from the signal's sources; shapes are kept for clients. */
export function redactSignalDerived(s: DecisionSnapshot): DecisionSnapshot {
  if (!s.signal) return s;
  if (s.schemaVersion === REPORT_SCHEMA_V1) return redactCommon(s);
  const common = redactCommon(s);
  const fromSignal = s.estimatedProbability.source === 'SIGNAL_MODEL_EXPERIMENTAL';
  return {
    ...common,
    marketSignals: { momentum: null, volatility: null },
    // The other side's prices are the venue's own; its probability and EV come from the signal's model.
    alternativeSide:
      s.alternativeSide && fromSignal
        ? { ...s.alternativeSide, probability: null, netEv: null, netEvPerUnit: null }
        : s.alternativeSide,
    noTrade: {
      thresholds: s.noTrade.thresholds.filter((x) => !SIGNAL_CHECKS.has(x.code)),
    },
    unavailable: [
      ...s.unavailable.filter((u) => !u.field.startsWith('marketSignals.')),
      ...['marketSignals.momentum', 'marketSignals.volatility'].map((field) => ({
        field,
        reason: WITHHELD,
      })),
      ...(fromSignal
        ? ['alternativeSide.netEv', 'noTrade.NET_EDGE_ABOVE_FLOOR'].map((field) => ({
            field,
            reason: WITHHELD,
          }))
        : []),
      ...s.noTrade.thresholds
        .filter((x) => x.code !== 'NET_EDGE_ABOVE_FLOOR' && SIGNAL_CHECKS.has(x.code))
        .map((x) => ({ field: `noTrade.${x.code}`, reason: WITHHELD })),
    ],
  };
}

/** The note of an automated exit quotes the signal's target or stop. */
export function redactSignalEvents<T extends { event_type: string; payload: unknown }>(
  events: T[],
): T[] {
  return events.map((e) => {
    const p = e.payload as Record<string, unknown> | null;
    return e.event_type === 'TradeReportExitRequested' &&
      typeof p?.initiatedBy === 'string' &&
      p.initiatedBy.startsWith('system:')
      ? { ...e, payload: { ...p, note: WITHHELD } }
      : e;
  });
}

function redactCommon<T extends DecisionSnapshot>(s: T): T {
  if (!s.signal) return s;
  return {
    ...s,
    signal: { ...s.signal, signalContent: { withheld: true }, plan: { withheld: true } },
    estimatedProbability:
      s.estimatedProbability.source === 'SIGNAL_MODEL_EXPERIMENTAL'
        ? {
            ...s.estimatedProbability,
            value: null,
            uncertaintyLow: null,
            uncertaintyHigh: null,
            note: WITHHELD,
          }
        : s.estimatedProbability,
    expectedValue: {
      ...s.expectedValue,
      grossEv: null,
      netEv: null,
      netEvPerFilledUnit: null,
      grossEdgePerUnit: null,
      breakEvenProbability: null,
      scalp: null,
    },
    rationale: {
      ...s.rationale,
      summary: WITHHELD,
      reasonsFor: [WITHHELD],
      uncertainties: [WITHHELD],
    },
    conditions: {
      ...s.conditions,
      entry: WITHHELD,
      exit: WITHHELD,
      stop: WITHHELD,
      takeProfitPrice: null,
      stopLossPrice: null,
    },
    risk: {
      ...s.risk,
      checks: s.risk.checks.map((c) =>
        SIGNAL_CHECKS.has(c.code) ? { ...c, detail: WITHHELD } : c,
      ),
    },
  };
}
