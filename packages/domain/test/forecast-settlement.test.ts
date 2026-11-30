import { describe, expect, it } from 'vitest';
import {
  applyFill,
  dec,
  EMPTY_POSITION,
  forecastExpiry,
  ForecastValidationError,
  isForecastActive,
  marketImpliedProbability,
  settlementDelta,
  settlementTarget,
  validateBinaryForecast,
  ZERO,
  type Decimal,
  type EffectiveResolution,
} from '../src';

/** Deterministic PRNG (mulberry32) so the property runs are reproducible from the seed. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Random decimal string with up to `scale` places in [0, max) — built from integers, never floats. */
const randDec = (r: () => number, maxInt: number, scale: number): string => {
  const units = BigInt(Math.floor(r() * maxInt * 10 ** scale));
  return dec(units.toString())
    .dividedBy(dec((10n ** BigInt(scale)).toString()))
    .toFixed();
};

describe('binary forecast validation (SYN-22)', () => {
  it('derives the exact complement: 0.1 + 0.9 = 1 with no binary floating-point residue', () => {
    const f = validateBinaryForecast({ probabilityYes: '0.1' });
    expect(f.probabilityNo.toFixed()).toBe('0.9');
    expect(f.probabilityYes.plus(f.probabilityNo).equals(1)).toBe(true);
  });

  it.each([
    ['NaN', 'PROBABILITY_INVALID'],
    ['Infinity', 'PROBABILITY_INVALID'],
    ['-Infinity', 'PROBABILITY_INVALID'],
    ['1e-3', 'PROBABILITY_INVALID'],
    ['', 'PROBABILITY_INVALID'],
    [' ', 'PROBABILITY_INVALID'],
    ['0x1', 'PROBABILITY_INVALID'],
    ['-0.1', 'PROBABILITY_OUT_OF_RANGE'],
    ['1.00000001', 'PROBABILITY_OUT_OF_RANGE'],
    ['2', 'PROBABILITY_OUT_OF_RANGE'],
    ['0.123456789', 'PROBABILITY_TOO_PRECISE'],
  ])('rejects probabilityYes %j (%s)', (value, code) => {
    expect(() => validateBinaryForecast({ probabilityYes: value })).toThrow(
      expect.objectContaining({ code }),
    );
  });

  it('rejects JS numbers outright (money and probabilities are decimal strings)', () => {
    for (const v of [0.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => validateBinaryForecast({ probabilityYes: v as unknown as string })).toThrowError(
        ForecastValidationError,
      );
  });

  it('rejects a supplied NO probability that does not complement YES exactly', () => {
    expect(() =>
      validateBinaryForecast({ probabilityYes: '0.3', probabilityNo: '0.7' }),
    ).not.toThrow();
    expect(() =>
      validateBinaryForecast({ probabilityYes: '0.3', probabilityNo: '0.70000001' }),
    ).toThrow(expect.objectContaining({ code: 'COMPLEMENT_MISMATCH' }));
  });

  it('requires both uncertainty bounds, ordered around the estimate', () => {
    expect(() =>
      validateBinaryForecast({
        probabilityYes: '0.5',
        uncertaintyLow: '0.4',
        uncertaintyHigh: null,
      }),
    ).toThrow(expect.objectContaining({ code: 'UNCERTAINTY_INVALID' }));
    expect(() =>
      validateBinaryForecast({
        probabilityYes: '0.5',
        uncertaintyLow: '0.6',
        uncertaintyHigh: '0.7',
      }),
    ).toThrow(expect.objectContaining({ code: 'UNCERTAINTY_INVALID' }));
    const ok = validateBinaryForecast({
      probabilityYes: '0.5',
      uncertaintyLow: '0.4',
      uncertaintyHigh: '0.6',
    });
    expect(ok.uncertaintyLow!.toFixed()).toBe('0.4');
  });

  it('property: every valid 8-place probability has an exact complement (5 000 seeded cases)', () => {
    const r = prng(22);
    for (let i = 0; i < 5000; i += 1) {
      const p = randDec(r, 1, 8);
      const f = validateBinaryForecast({ probabilityYes: p });
      expect(f.probabilityYes.plus(f.probabilityNo).equals(1)).toBe(true);
      expect(f.probabilityNo.decimalPlaces()).toBeLessThanOrEqual(8);
    }
  });

  it('expiry is capped at market close; a closed market cannot receive a forecast', () => {
    const t0 = new Date('2026-12-01T00:00:00Z');
    expect(forecastExpiry(t0, new Date('2027-01-01T00:00:00Z')).toISOString()).toBe(
      '2026-12-02T00:00:00.000Z',
    );
    expect(forecastExpiry(t0, new Date('2026-12-01T06:00:00Z'), 86_400).toISOString()).toBe(
      '2026-12-01T06:00:00.000Z',
    );
    expect(() => forecastExpiry(t0, t0)).toThrow(
      expect.objectContaining({ code: 'EXPIRY_INVALID' }),
    );
    expect(() => forecastExpiry(t0, new Date('2027-01-01T00:00:00Z'), 59)).toThrow(
      expect.objectContaining({ code: 'EXPIRY_INVALID' }),
    );
    const exp = new Date('2026-12-02T00:00:00Z');
    expect(isForecastActive({ expiresAt: exp }, new Date(exp.getTime() - 1))).toBe(true);
    expect(isForecastActive({ expiresAt: exp }, exp)).toBe(false); // the boundary instant is expired
  });

  it('market-implied probability is the midpoint over the payout, or null without a two-sided book', () => {
    expect(marketImpliedProbability(dec('0.40'), dec('0.44'), dec('1'))!.toFixed()).toBe('0.42');
    expect(marketImpliedProbability(null, dec('0.44'), dec('1'))).toBeNull();
    expect(marketImpliedProbability(dec('0.4'), dec('0.44'), dec('0'))).toBeNull();
  });
});

describe('market settlement arithmetic (SYN-52)', () => {
  const basis = (q: string, c: string) => ({
    outcomeId: 'yes',
    quantity: dec(q),
    costBasis: dec(c),
    payoutIfTrue: dec('1'),
  });

  it('won / lost / void / disputed', () => {
    const b = basis('100', '45.5');
    expect(settlementTarget(b, { status: 'RESOLVED', outcomeId: 'yes' })).toMatchObject({
      basis: 'WON',
    });
    expect(settlementTarget(b, { status: 'RESOLVED', outcomeId: 'yes' })!.payout.toFixed()).toBe(
      '100',
    );
    expect(
      settlementTarget(b, { status: 'RESOLVED', outcomeId: 'yes' })!.realizedPnl.toFixed(),
    ).toBe('54.5');
    expect(settlementTarget(b, { status: 'RESOLVED', outcomeId: 'no' })!.payout.isZero()).toBe(
      true,
    );
    expect(
      settlementTarget(b, { status: 'RESOLVED', outcomeId: 'no' })!.realizedPnl.toFixed(),
    ).toBe('-45.5');
    const v = settlementTarget(b, { status: 'VOID' })!;
    expect([v.basis, v.payout.toFixed(), v.realizedPnl.toFixed()]).toEqual(['VOID', '45.5', '0']);
    expect(settlementTarget(b, { status: 'DISPUTED' })).toBeNull(); // fail closed: no money moves
  });

  it('rejects an empty or negative basis', () => {
    expect(() => settlementTarget(basis('0', '1'), { status: 'VOID' })).toThrow(RangeError);
    expect(() => settlementTarget(basis('1', '-1'), { status: 'VOID' })).toThrow(RangeError);
  });

  const statuses: EffectiveResolution[] = [
    { status: 'RESOLVED', outcomeId: 'yes' },
    { status: 'RESOLVED', outcomeId: 'no' },
    { status: 'VOID' },
    { status: 'DISPUTED' },
  ];

  it('property: buy → settle → any correction chain reconciles Σ cash = realized P&L exactly (2 000 seeded chains)', () => {
    const r = prng(52);
    for (let i = 0; i < 2000; i += 1) {
      // A position built from 1–3 simulated buys with fees (cost basis capitalises fees).
      let pos = EMPTY_POSITION;
      let cash: Decimal = ZERO;
      const buys = 1 + Math.floor(r() * 3);
      for (let k = 0; k < buys; k += 1) {
        const acc = applyFill(pos, {
          side: 'BUY',
          price: dec(randDec(r, 1, 4)).plus(dec('0.0001')),
          quantity: dec(String(1 + Math.floor(r() * 500))),
          fees: dec(randDec(r, 2, 4)),
        });
        pos = acc.position;
        cash = cash.plus(acc.cashDelta);
      }
      const b = { ...basis('1', '0'), quantity: pos.quantity, costBasis: pos.costBasis };
      let paid: Decimal = ZERO;
      let realized: Decimal = pos.realizedPnl;
      const chain = 1 + Math.floor(r() * 5);
      let lastTarget = null as ReturnType<typeof settlementTarget>;
      for (let k = 0; k < chain; k += 1) {
        const res = statuses[Math.floor(r() * statuses.length)]!;
        const target = settlementTarget(b, res);
        if (!target) continue; // disputed: nothing posted
        const delta = settlementDelta(target, paid);
        // First settlement realizes payout − cost basis; corrections realize their cash one-for-one.
        realized = realized.plus(lastTarget ? delta : delta.minus(b.costBasis));
        paid = paid.plus(delta);
        cash = cash.plus(delta);
        lastTarget = target;
      }
      if (lastTarget) {
        // Invariants: total paid equals the latest target; the report's cash equals its realized P&L;
        // realized equals the target's realized P&L; VOID nets to zero.
        expect(paid.equals(lastTarget.payout)).toBe(true);
        expect(cash.equals(realized)).toBe(true);
        expect(realized.equals(lastTarget.realizedPnl)).toBe(true);
        if (lastTarget.basis === 'VOID') expect(cash.isZero()).toBe(true);
        expect(paid.decimalPlaces()).toBeLessThanOrEqual(10);
      } else {
        expect(paid.isZero()).toBe(true); // only disputes: no settlement, position preserved
      }
    }
  });

  it('property: replaying the same target posts nothing (idempotent delta)', () => {
    const r = prng(7);
    for (let i = 0; i < 1000; i += 1) {
      const b = basis(String(1 + Math.floor(r() * 1000)), randDec(r, 900, 6));
      const t = settlementTarget(b, statuses[Math.floor(r() * 3)]!)!;
      expect(settlementDelta(t, t.payout).isZero()).toBe(true);
    }
  });
});
