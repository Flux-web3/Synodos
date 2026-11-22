import { describe, expect, it } from 'vitest';
import { dec, validateOrderAgainstProfile, type OrderRequest } from '../src';
import { paperProfile } from './fixtures';

const base: OrderRequest = {
  side: 'BUY',
  orderType: 'LIMIT',
  timeInForce: 'IOC',
  limitPrice: dec('0.42'),
  quantity: dec('10'),
  instrumentFamily: 'BINARY_OUTCOME',
};

describe('capability profile validation', () => {
  it('accepts a conforming order', () => {
    expect(validateOrderAgainstProfile(base, paperProfile)).toEqual({ ok: true, violations: [] });
  });
  it('rejects instead of rounding or emulating', () => {
    const r = validateOrderAgainstProfile(
      {
        ...base,
        limitPrice: dec('0.425'),
        quantity: dec('10.5'),
        timeInForce: 'GTC',
        orderType: 'MARKET',
      },
      paperProfile,
    );
    expect(r.violations).toEqual(
      expect.arrayContaining([
        'PRICE_OFF_TICK',
        'FRACTIONAL_QUANTITY_UNSUPPORTED',
        'QUANTITY_OFF_INCREMENT',
        'TIME_IN_FORCE_UNSUPPORTED',
        'ORDER_TYPE_UNSUPPORTED',
      ]),
    );
  });
  it('rejects FOK when the venue only supports IOC (no silent downgrade)', () => {
    const iocOnly = { ...paperProfile, timeInForce: ['IOC' as const] };
    expect(
      validateOrderAgainstProfile({ ...base, timeInForce: 'FOK' }, iocOnly).violations,
    ).toEqual(['TIME_IN_FORCE_UNSUPPORTED']);
  });
  it('enforces bounds, notional, family and leg-close constraints', () => {
    expect(
      validateOrderAgainstProfile({ ...base, limitPrice: dec('1.00') }, paperProfile).violations,
    ).toContain('PRICE_OUT_OF_BOUNDS');
    expect(
      validateOrderAgainstProfile({ ...base, quantity: dec('1') }, paperProfile).violations,
    ).toContain('NOTIONAL_BELOW_MIN');
    expect(
      validateOrderAgainstProfile({ ...base, instrumentFamily: 'ATOMIC_COMBO' }, paperProfile)
        .violations,
    ).toContain('INSTRUMENT_FAMILY_MISMATCH');
    const comboProfile = {
      ...paperProfile,
      instrumentFamily: 'ATOMIC_COMBO' as const,
      individualLegClose: false,
    };
    expect(
      validateOrderAgainstProfile(
        { ...base, instrumentFamily: 'ATOMIC_COMBO', requiresIndividualLegClose: true },
        comboProfile,
      ).violations,
    ).toContain('INDIVIDUAL_LEG_CLOSE_UNSUPPORTED');
  });
  it('never allows a conformance-fixture profile to execute', () => {
    const fixture = { ...paperProfile, usage: 'CONFORMANCE_FIXTURE_ONLY' as const };
    expect(validateOrderAgainstProfile(base, fixture).violations).toEqual([
      'PROFILE_NOT_FOR_EXECUTION',
    ]);
  });
});
