import { describe, expect, it } from 'vitest';
import {
  combineRightsDecisions,
  evaluateDataRights,
  type RightsRequest,
  type VenueDataRightsPolicy,
} from '../src';

const granted: VenueDataRightsPolicy = {
  policyId: 'mock-synthetic',
  version: '1',
  venue: 'mock',
  sourceChannel: 'in-repo fixtures',
  termsUrl: null,
  termsVersion: null,
  lastVerifiedAt: '2026-11-22T00:00:00Z',
  licenseeLegalEntity: null,
  customerClassification: 'INTERNAL_DEVELOPMENT',
  territories: ['*'],
  grants: [
    {
      category: 'ORDER_BOOKS',
      purposes: ['INGESTION', 'CUSTOMER_DISPLAY'],
      forms: ['RAW', 'NORMALIZED'],
    },
  ],
  status: 'GRANTED',
  writtenApprovalReference: 'synthetic',
  effectiveFrom: '2026-01-01T00:00:00Z',
  expiresAt: '2027-01-01T00:00:00Z',
  reviewer: 'eng',
  notes: '',
};
const req: RightsRequest = {
  venue: 'mock',
  category: 'ORDER_BOOKS',
  purpose: 'CUSTOMER_DISPLAY',
  form: 'NORMALIZED',
  at: new Date('2026-11-22T00:00:00Z'),
};

describe('data-rights policy', () => {
  it('allows only an explicit, current, written grant', () => {
    expect(evaluateDataRights(granted, req).outcome).toBe('ALLOW');
  });
  it('fails closed for missing, unknown, agreement-required and blocked policies', () => {
    expect(evaluateDataRights(null, req)).toMatchObject({
      outcome: 'REVIEW_REQUIRED',
      reasonCodes: ['NO_POLICY'],
    });
    expect(evaluateDataRights({ ...granted, status: 'UNKNOWN' }, req).outcome).toBe(
      'REVIEW_REQUIRED',
    );
    expect(
      evaluateDataRights({ ...granted, status: 'WRITTEN_AGREEMENT_REQUIRED' }, req).outcome,
    ).toBe('REVIEW_REQUIRED');
    expect(evaluateDataRights({ ...granted, status: 'BLOCKED_BY_TERMS' }, req).outcome).toBe(
      'DENY',
    );
    expect(
      evaluateDataRights({ ...granted, writtenApprovalReference: null }, req).reasonCodes,
    ).toEqual(['NO_WRITTEN_APPROVAL_REFERENCE']);
  });
  it('denies expired, not-yet-effective, wrong venue and ungranted uses', () => {
    expect(
      evaluateDataRights(granted, { ...req, at: new Date('2027-01-01T00:00:00Z') }).reasonCodes,
    ).toEqual(['POLICY_EXPIRED']);
    expect(
      evaluateDataRights(granted, { ...req, at: new Date('2025-12-31T00:00:00Z') }).reasonCodes,
    ).toEqual(['POLICY_NOT_YET_EFFECTIVE']);
    expect(evaluateDataRights(granted, { ...req, venue: 'polymarket' }).outcome).toBe('DENY');
    expect(evaluateDataRights(granted, { ...req, purpose: 'EXPORT' }).reasonCodes).toEqual([
      'PURPOSE_NOT_GRANTED',
    ]);
    expect(evaluateDataRights(granted, { ...req, form: 'DERIVED' }).reasonCodes).toEqual([
      'FORM_NOT_GRANTED',
    ]);
    expect(evaluateDataRights(granted, { ...req, category: 'TRADES' }).reasonCodes).toEqual([
      'CATEGORY_NOT_GRANTED',
    ]);
  });
  it('derived data inherits the most restrictive source decision', () => {
    const allow = evaluateDataRights(granted, req);
    const review = evaluateDataRights(null, req);
    const deny = evaluateDataRights({ ...granted, status: 'BLOCKED_BY_TERMS' }, req);
    expect(combineRightsDecisions([allow, review]).outcome).toBe('REVIEW_REQUIRED');
    expect(combineRightsDecisions([allow, review, deny]).outcome).toBe('DENY');
    expect(combineRightsDecisions([allow, allow]).outcome).toBe('ALLOW');
    // The same policy evaluated for several uses is reported once.
    expect(combineRightsDecisions([allow, allow, allow]).policyVersion).toBe('mock-synthetic@1');
    expect(combineRightsDecisions([]).outcome).toBe('REVIEW_REQUIRED');
  });
});
