import { z } from 'zod';
import { IsoDateTime, VenueId } from '../contracts/common';

export const DataCategory = z.enum([
  'MARKET_METADATA',
  'PRICES',
  'ORDER_BOOKS',
  'TRADES',
  'HISTORICAL',
  'ACCOUNT_POSITIONS',
  'RESOLUTION',
]);
export type DataCategory = z.infer<typeof DataCategory>;

export const DataPurpose = z.enum([
  'INGESTION',
  'PERSISTENCE',
  'CACHE',
  'RESEARCH_MODEL_INPUT',
  'DERIVED_ANALYTICS',
  'CUSTOMER_DISPLAY',
  'EXPORT',
  'REDISTRIBUTION',
]);
export type DataPurpose = z.infer<typeof DataPurpose>;

export const DataForm = z.enum(['RAW', 'NORMALIZED', 'DERIVED', 'AGGREGATED', 'ANONYMIZED']);
export type DataForm = z.infer<typeof DataForm>;

export const CustomerClassification = z.enum([
  'RETAIL',
  'PROFESSIONAL',
  'CAPITAL_MARKET_CLIENT',
  'MARKET_DATA_DISTRIBUTOR',
  'INTERNAL_DEVELOPMENT',
  'UNRESOLVED',
]);

/** VenueDataRightsPolicy — separate from capability, router permission and authorization (Notion 07). */
export const VenueDataRightsPolicy = z.object({
  policyId: z.string().min(1),
  version: z.string().min(1),
  venue: VenueId,
  sourceChannel: z.string().min(1),
  termsUrl: z.string().nullable(),
  termsVersion: z.string().nullable(),
  lastVerifiedAt: IsoDateTime,
  licenseeLegalEntity: z.string().nullable(),
  customerClassification: CustomerClassification,
  territories: z.array(z.string()),
  /** Per category, the purposes and forms permitted. Anything absent is not permitted. */
  grants: z.array(
    z.object({
      category: DataCategory,
      purposes: z.array(DataPurpose),
      forms: z.array(DataForm),
    }),
  ),
  /** Policy-level status: anything other than GRANTED means no grant is usable. */
  status: z.enum(['GRANTED', 'WRITTEN_AGREEMENT_REQUIRED', 'BLOCKED_BY_TERMS', 'UNKNOWN']),
  writtenApprovalReference: z.string().nullable(),
  effectiveFrom: IsoDateTime.nullable(),
  expiresAt: IsoDateTime.nullable(),
  reviewer: z.string().nullable(),
  notes: z.string(),
});
export type VenueDataRightsPolicy = z.infer<typeof VenueDataRightsPolicy>;

export type RightsOutcome = 'ALLOW' | 'DENY' | 'REVIEW_REQUIRED';

export interface RightsDecision {
  outcome: RightsOutcome;
  reasonCodes: string[];
  policyId: string | null;
  policyVersion: string | null;
}

export interface RightsRequest {
  venue: z.infer<typeof VenueId>;
  category: DataCategory;
  purpose: DataPurpose;
  form: DataForm;
  at: Date;
}

/** Fail closed: missing, unknown, expired, not-yet-effective or ungranted → not ALLOW. */
export function evaluateDataRights(
  policy: VenueDataRightsPolicy | null | undefined,
  req: RightsRequest,
): RightsDecision {
  if (!policy)
    return {
      outcome: 'REVIEW_REQUIRED',
      reasonCodes: ['NO_POLICY'],
      policyId: null,
      policyVersion: null,
    };
  const base = { policyId: policy.policyId, policyVersion: policy.version };
  if (policy.venue !== req.venue)
    return { outcome: 'DENY', reasonCodes: ['POLICY_VENUE_MISMATCH'], ...base };
  switch (policy.status) {
    case 'BLOCKED_BY_TERMS':
      return { outcome: 'DENY', reasonCodes: ['BLOCKED_BY_PUBLISHED_TERMS'], ...base };
    case 'WRITTEN_AGREEMENT_REQUIRED':
      return { outcome: 'REVIEW_REQUIRED', reasonCodes: ['WRITTEN_AGREEMENT_REQUIRED'], ...base };
    case 'UNKNOWN':
      return { outcome: 'REVIEW_REQUIRED', reasonCodes: ['RIGHTS_UNKNOWN'], ...base };
    case 'GRANTED':
      break;
  }
  if (!policy.writtenApprovalReference) {
    return { outcome: 'REVIEW_REQUIRED', reasonCodes: ['NO_WRITTEN_APPROVAL_REFERENCE'], ...base };
  }
  if (policy.effectiveFrom && req.at < new Date(policy.effectiveFrom)) {
    return { outcome: 'DENY', reasonCodes: ['POLICY_NOT_YET_EFFECTIVE'], ...base };
  }
  if (!policy.expiresAt)
    return { outcome: 'REVIEW_REQUIRED', reasonCodes: ['NO_EXPIRY_OR_REVIEW_DATE'], ...base };
  if (req.at >= new Date(policy.expiresAt))
    return { outcome: 'DENY', reasonCodes: ['POLICY_EXPIRED'], ...base };
  const grant = policy.grants.find((g) => g.category === req.category);
  if (!grant) return { outcome: 'DENY', reasonCodes: ['CATEGORY_NOT_GRANTED'], ...base };
  const codes: string[] = [];
  if (!grant.purposes.includes(req.purpose)) codes.push('PURPOSE_NOT_GRANTED');
  if (!grant.forms.includes(req.form)) codes.push('FORM_NOT_GRANTED');
  if (codes.length) return { outcome: 'DENY', reasonCodes: codes, ...base };
  return { outcome: 'ALLOW', reasonCodes: ['GRANTED'], ...base };
}

/**
 * Derived data inherits every source's restriction: the most restrictive outcome wins
 * (DENY > REVIEW_REQUIRED > ALLOW). An empty source list is not ALLOW.
 */
export function combineRightsDecisions(decisions: RightsDecision[]): RightsDecision {
  if (decisions.length === 0) {
    return {
      outcome: 'REVIEW_REQUIRED',
      reasonCodes: ['NO_SOURCES'],
      policyId: null,
      policyVersion: null,
    };
  }
  const rank: Record<RightsOutcome, number> = { ALLOW: 0, REVIEW_REQUIRED: 1, DENY: 2 };
  const worst = decisions.reduce((a, b) => (rank[b.outcome] > rank[a.outcome] ? b : a));
  const policyIds = new Set(decisions.map((d) => d.policyId));
  return {
    outcome: worst.outcome,
    reasonCodes: [
      ...new Set(
        decisions.filter((d) => d.outcome === worst.outcome).flatMap((d) => d.reasonCodes),
      ),
    ],
    policyId: policyIds.size === 1 ? worst.policyId : 'COMBINED',
    // Each distinct policy version is reported once (several uses often share one policy).
    policyVersion: [
      ...new Set(decisions.map((d) => `${d.policyId ?? 'none'}@${d.policyVersion ?? 'none'}`)),
    ].join(','),
  };
}
