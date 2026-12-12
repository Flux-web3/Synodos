import { describe, expect, it } from 'vitest';
import {
  assertMarketStudyPolicy,
  EventStudyExecutionError,
} from '../src/intel/eventStudyExecution';

const NOW = new Date('2026-12-12T12:00:00.000Z');

function policy(overrides: Record<string, unknown> = {}) {
  return {
    sourceId: 'synthetic-fix',
    version: '2026-11-24.1',
    dataClass: 'SYNTHETIC',
    status: 'GRANTED',
    purposes: ['STORAGE', 'FEATURE_CALCULATION', 'CUSTOMER_DISPLAY'],
    approvalReference: 'SYNTHETIC-IN-REPO',
    expiresAt: '2027-12-31T00:00:00.000Z',
    ...overrides,
  };
}

describe('event-study market-data rights', () => {
  it('allows only a current policy for the exact source and data class', () => {
    expect(assertMarketStudyPolicy(policy(), 'synthetic-fix', 'SYNTHETIC', NOW).version).toBe(
      '2026-11-24.1',
    );
  });

  it('fails closed for missing, unknown, expired, wrong-class or purpose-incomplete policies', () => {
    const denied = [
      null,
      policy({ status: 'UNKNOWN' }),
      policy({ expiresAt: '2026-01-01T00:00:00.000Z' }),
      policy({ dataClass: 'VENUE_API' }),
      policy({ purposes: ['STORAGE'] }),
    ];

    for (const candidate of denied) {
      expect(() => assertMarketStudyPolicy(candidate, 'synthetic-fix', 'SYNTHETIC', NOW)).toThrow(
        EventStudyExecutionError,
      );
    }
  });
});
