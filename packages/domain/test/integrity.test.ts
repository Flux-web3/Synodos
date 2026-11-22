import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, PaperEntryRequest, snapshotHash } from '../src';

describe('report integrity', () => {
  it('hashes independent of key order', () => {
    expect(snapshotHash({ b: 1, a: { d: '0.1', c: [2, 1] } })).toBe(
      snapshotHash({ a: { c: [2, 1], d: '0.1' }, b: 1 }),
    );
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });
  it('detects any change', () => {
    expect(snapshotHash({ price: '0.40' })).not.toBe(snapshotHash({ price: '0.41' }));
  });
  it('refuses floating-point numbers in financial payloads', () => {
    expect(() => canonicalJson({ price: 0.4 })).toThrow(/decimal strings/);
  });
});

describe('PaperEntryRequest contract', () => {
  const rationale = {
    summary: 's',
    reasonsFor: ['a'],
    reasonsAgainst: ['b'],
    assumptions: [],
    uncertainties: [],
    confidence: 'LOW' as const,
    entryConditions: 'e',
    exitConditions: 'x',
    stopConditions: 'st',
    evidence: [],
  };
  const base = {
    engine: 'PROBABILITY' as const,
    tradeType: 'PROBABILITY_VALUE' as const,
    marketId: 'm',
    outcomeId: 'o',
    quantity: '10',
    limitPrice: '0.40',
    timeInForce: 'IOC' as const,
    idempotencyKey: randomUUID(),
    probability: {
      value: '0.55',
      source: 'USER_ESTIMATE' as const,
      uncertaintyLow: null,
      uncertaintyHigh: null,
    },
    scalp: null,
    rationale,
  };
  it('accepts a valid request', () => {
    expect(PaperEntryRequest.safeParse(base).success).toBe(true);
  });
  it('rejects numeric money, mismatched trade types and missing estimates', () => {
    expect(PaperEntryRequest.safeParse({ ...base, quantity: 10 }).success).toBe(false);
    expect(PaperEntryRequest.safeParse({ ...base, tradeType: 'SCALP_MOMENTUM' }).success).toBe(
      false,
    );
    expect(PaperEntryRequest.safeParse({ ...base, probability: null }).success).toBe(false);
    expect(
      PaperEntryRequest.safeParse({ ...base, probability: { ...base.probability, value: '1.2' } })
        .success,
    ).toBe(false);
    expect(
      PaperEntryRequest.safeParse({ ...base, rationale: { ...rationale, reasonsAgainst: [] } })
        .success,
    ).toBe(false);
  });
});

describe('input bounds', () => {
  it('rejects oversized decimal strings', async () => {
    const { DecimalString } = await import('../src');
    expect(DecimalString.safeParse('1'.repeat(65)).success).toBe(false);
    expect(DecimalString.safeParse('0.' + '1'.repeat(60)).success).toBe(true);
  });
});
