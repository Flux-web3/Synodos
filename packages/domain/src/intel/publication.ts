import { z } from 'zod';
import { DataClass } from '../contracts/common';
import type { RightsDecision } from '../rights/dataRights';
import type { QualityAssessment } from './observations';

/**
 * Rights-aware publication (Notion 17 §9). Each capability is a SEPARATE gate with its own reasons; no
 * single "isAllowed" flag hides why something is permitted. Unknown rights are never permission.
 */

export const SourcePurpose = z.enum([
  'INGESTION',
  'STORAGE',
  'FEATURE_CALCULATION',
  'SIGNAL_GENERATION',
  'CUSTOMER_DISPLAY',
  'ALERT_DELIVERY',
  'EXPORT',
]);
export type SourcePurpose = z.infer<typeof SourcePurpose>;

/** Rights record for an underlying-market data source (not a venue). */
export const SourceRightsPolicy = z.object({
  sourceId: z.string().min(1),
  version: z.string().min(1),
  dataClass: DataClass,
  status: z.enum(['GRANTED', 'UNKNOWN', 'WRITTEN_AGREEMENT_REQUIRED', 'BLOCKED_BY_TERMS']),
  purposes: z.array(SourcePurpose),
  /** For SYNTHETIC sources: the internal fixture licence reference. */
  approvalReference: z.string().nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  notes: z.string(),
});
export type SourceRightsPolicy = z.infer<typeof SourceRightsPolicy>;

export function evaluateSourceRights(
  policy: SourceRightsPolicy | null | undefined,
  purpose: SourcePurpose,
  at: Date,
): RightsDecision {
  if (!policy)
    return {
      outcome: 'REVIEW_REQUIRED',
      reasonCodes: ['NO_SOURCE_POLICY'],
      policyId: null,
      policyVersion: null,
    };
  const base = { policyId: policy.sourceId, policyVersion: policy.version };
  if (policy.status === 'BLOCKED_BY_TERMS')
    return { outcome: 'DENY', reasonCodes: ['SOURCE_BLOCKED_BY_TERMS'], ...base };
  if (policy.status !== 'GRANTED')
    return { outcome: 'REVIEW_REQUIRED', reasonCodes: [`SOURCE_${policy.status}`], ...base };
  if (!policy.approvalReference)
    return { outcome: 'REVIEW_REQUIRED', reasonCodes: ['SOURCE_NO_APPROVAL_REFERENCE'], ...base };
  if (!policy.expiresAt)
    return { outcome: 'REVIEW_REQUIRED', reasonCodes: ['SOURCE_NO_EXPIRY'], ...base };
  if (at >= new Date(policy.expiresAt))
    return { outcome: 'DENY', reasonCodes: ['SOURCE_POLICY_EXPIRED'], ...base };
  if (!policy.purposes.includes(purpose))
    return { outcome: 'DENY', reasonCodes: [`SOURCE_PURPOSE_${purpose}_NOT_GRANTED`], ...base };
  return { outcome: 'ALLOW', reasonCodes: ['GRANTED'], ...base };
}

export type GateState = 'PASS' | 'FAIL' | 'NOT_APPLICABLE';

export interface PublicationGates {
  /** Underlying source rights for signal generation AND customer display. */
  sourceData: { state: GateState; reasonCodes: string[] };
  /** Data quality / freshness of every input series. */
  dataQuality: { state: GateState; reasonCodes: string[] };
  /** Kill switch (blocks new actionable signals and paper entries). */
  killSwitch: { state: GateState; reasonCodes: string[] };
  /** Strategy-level decision (edge, exit plan, …). */
  strategy: { state: GateState; reasonCodes: string[] };
  /** Never inferred from a public listing. */
  userEligibility: 'UNKNOWN';
  /** No venue order routing exists in the MVP. */
  orderRouting: 'NOT_PERMITTED_IN_MVP';
  /** Paid/actionable signal distribution needs counsel review before public use. */
  regulatory: 'NOT_ASSESSED';
}

export interface PublicationDecision {
  /** Visible to customers at all (requires display rights). */
  publishable: boolean;
  /** May carry an actionable paper entry. */
  actionable: boolean;
  gates: PublicationGates;
  reasonCodes: string[];
}

export function decidePublication(a: {
  sourceGeneration: RightsDecision;
  sourceDisplay: RightsDecision;
  quality: QualityAssessment[];
  killSwitchEngaged: boolean;
  strategyReasonCodes: string[];
}): PublicationDecision {
  const srcReasons = [
    ...(a.sourceGeneration.outcome === 'ALLOW'
      ? []
      : a.sourceGeneration.reasonCodes.map((c) => `GENERATION:${c}`)),
    ...(a.sourceDisplay.outcome === 'ALLOW'
      ? []
      : a.sourceDisplay.reasonCodes.map((c) => `DISPLAY:${c}`)),
  ];
  const qReasons = a.quality.flatMap((q) =>
    q.state === 'UNUSABLE' ? q.issues.map((i) => `DATA_${i.code}`) : [],
  );
  const gates: PublicationGates = {
    sourceData: { state: srcReasons.length ? 'FAIL' : 'PASS', reasonCodes: srcReasons },
    dataQuality: {
      state: qReasons.length || a.quality.length === 0 ? 'FAIL' : 'PASS',
      reasonCodes: a.quality.length ? [...new Set(qReasons)] : ['DATA_NO_SERIES'],
    },
    killSwitch: {
      state: a.killSwitchEngaged ? 'FAIL' : 'PASS',
      reasonCodes: a.killSwitchEngaged ? ['KILL_SWITCH_ENGAGED'] : [],
    },
    strategy: {
      state: a.strategyReasonCodes.length ? 'FAIL' : 'PASS',
      reasonCodes: a.strategyReasonCodes,
    },
    userEligibility: 'UNKNOWN',
    orderRouting: 'NOT_PERMITTED_IN_MVP',
    regulatory: 'NOT_ASSESSED',
  };
  const publishable = a.sourceDisplay.outcome === 'ALLOW';
  const actionable =
    publishable &&
    gates.sourceData.state === 'PASS' &&
    gates.dataQuality.state === 'PASS' &&
    gates.killSwitch.state === 'PASS' &&
    gates.strategy.state === 'PASS';
  return {
    publishable,
    actionable,
    gates,
    reasonCodes: [
      ...gates.sourceData.reasonCodes,
      ...gates.dataQuality.reasonCodes,
      ...gates.killSwitch.reasonCodes,
      ...gates.strategy.reasonCodes,
    ],
  };
}
