import { describe, expect, it } from 'vitest';
import { assertPath, assertTransition, canTransition, InvalidOrderTransitionError } from '../src';

describe('order state machine', () => {
  it('accepts documented paths', () => {
    expect(() =>
      assertPath([
        'CREATED',
        'RISK_PENDING',
        'AUTHORIZED',
        'SUBMITTING',
        'PARTIALLY_FILLED',
        'FILLED',
      ]),
    ).not.toThrow();
    expect(() => assertPath(['CREATED', 'RISK_PENDING', 'REJECTED'])).not.toThrow();
    expect(() => assertPath(['AUTHORIZED', 'SUBMITTING', 'UNKNOWN', 'FILLED'])).not.toThrow();
  });
  it('rejects skipping risk and leaving terminal states', () => {
    expect(canTransition('CREATED', 'SUBMITTING')).toBe(false);
    expect(canTransition('RISK_PENDING', 'SUBMITTING')).toBe(false);
    expect(() => assertTransition('FILLED', 'CANCELLED')).toThrow(InvalidOrderTransitionError);
    expect(() => assertTransition('REJECTED', 'AUTHORIZED')).toThrow(InvalidOrderTransitionError);
  });
  it('never maps an unknown submit to FAILED without reconciliation', () => {
    expect(canTransition('SUBMITTING', 'UNKNOWN')).toBe(true);
    expect(canTransition('UNKNOWN', 'SUBMITTING')).toBe(false); // no blind resubmission
  });
});
