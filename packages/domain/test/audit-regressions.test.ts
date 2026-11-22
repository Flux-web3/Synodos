import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNTING_SCALE,
  applyFill,
  assertAccountingScale,
  dec,
  EMPTY_POSITION,
  PaperEntryRequest,
  PrecisionError,
  ProbabilityString,
  snapshotHash,
  verifySnapshotIntegrity,
  type Decimal,
} from '../src';

describe('D1: validation returns errors instead of throwing', () => {
  it.each(['abc', '', '1e5', '-0.1', '1.01', '0.5x'])(
    'ProbabilityString rejects %j without throwing',
    (v) => {
      expect(() => ProbabilityString.safeParse(v)).not.toThrow();
      expect(ProbabilityString.safeParse(v).success).toBe(false);
    },
  );
  it('accepts the closed interval [0, 1]', () => {
    for (const v of ['0', '1', '0.5', '1.0'])
      expect(ProbabilityString.safeParse(v).success).toBe(true);
  });
});

describe('D4: accounting stays within the stored scale and reconciles exactly', () => {
  const scaleOk = (d: Decimal) => d.decimalPlaces() <= ACCOUNTING_SCALE;
  it('partial exits of a position whose cost does not divide evenly reconcile to the cent of the cent', () => {
    // 3 contracts @ 0.43 + 0.01 fee = 1.30 cost; exits: 1 @ 0.50 (fee 0.01), then 2 @ 0.40 (fee 0.01)
    const buy = applyFill(EMPTY_POSITION, {
      side: 'BUY',
      price: dec('0.43'),
      quantity: dec('3'),
      fees: dec('0.01'),
    });
    const s1 = applyFill(buy.position, {
      side: 'SELL',
      price: dec('0.50'),
      quantity: dec('1'),
      fees: dec('0.01'),
    });
    const s2 = applyFill(s1.position, {
      side: 'SELL',
      price: dec('0.40'),
      quantity: dec('2'),
      fees: dec('0.01'),
    });
    for (const v of [
      s1.realizedPnlDelta,
      s1.position.costBasis,
      s2.realizedPnlDelta,
      s2.position.costBasis,
    ])
      expect(scaleOk(v)).toBe(true);
    // Released cost on the partial exit: 1.30 / 3 = 0.4333333333 (HALF_EVEN at 10 dp)
    expect(s1.position.costBasis.toFixed()).toBe('0.8666666667');
    expect(s2.position.quantity.isZero()).toBe(true);
    expect(s2.position.costBasis.isZero()).toBe(true);
    // Exact identity: Σ realized = Σ proceeds − Σ fees − Σ buy notional = (0.50 + 0.80) − 0.03 − 1.29 = −0.02
    expect(s1.realizedPnlDelta.plus(s2.realizedPnlDelta).toFixed()).toBe('-0.02');
    expect(s2.position.realizedPnl.toFixed()).toBe('-0.02');
  });
  it('persistence guard refuses values the database would round silently', () => {
    expect(assertAccountingScale(dec('0.1234567891'))).toBe('0.1234567891');
    expect(() => assertAccountingScale(dec('0.12345678912'))).toThrow(PrecisionError);
  });
});

describe('D7: probability uncertainty interval must be ordered and contain the estimate', () => {
  const base = {
    engine: 'PROBABILITY' as const,
    tradeType: 'PROBABILITY_VALUE' as const,
    marketId: 'm',
    outcomeId: 'o',
    quantity: '10',
    limitPrice: '0.40',
    timeInForce: 'IOC' as const,
    idempotencyKey: randomUUID(),
    scalp: null,
    rationale: {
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
    },
  };
  const withP = (value: string, lo: string | null, hi: string | null) =>
    PaperEntryRequest.safeParse({
      ...base,
      probability: { value, source: 'USER_ESTIMATE', uncertaintyLow: lo, uncertaintyHigh: hi },
    }).success;
  it('accepts a valid interval or none', () => {
    expect(withP('0.55', '0.50', '0.60')).toBe(true);
    expect(withP('0.55', null, null)).toBe(true);
  });
  it('rejects inverted, excluding or half-specified intervals', () => {
    expect(withP('0.55', '0.60', '0.50')).toBe(false);
    expect(withP('0.70', '0.50', '0.60')).toBe(false);
    expect(withP('0.40', '0.50', '0.60')).toBe(false);
    expect(withP('0.55', '0.50', null)).toBe(false);
  });
});

describe('D2: integrity is verified over the raw stored snapshot', () => {
  const snapshot = { a: '0.40', nested: { b: [1, 2] } };
  const h = snapshotHash(snapshot);
  it('verifies an untouched snapshot (key order irrelevant)', () => {
    expect(verifySnapshotIntegrity({ nested: { b: [1, 2] }, a: '0.40' }, h, h).status).toBe(
      'VERIFIED',
    );
  });
  it('detects an injected field that schema parsing would have stripped', () => {
    expect(verifySnapshotIntegrity({ ...snapshot, injected: 'rewritten later' }, h, h).status).toBe(
      'MISMATCH',
    );
  });
  it('detects a changed value, diverging recorded hashes and float contamination', () => {
    expect(verifySnapshotIntegrity({ ...snapshot, a: '0.41' }, h, h).status).toBe('MISMATCH');
    expect(verifySnapshotIntegrity(snapshot, h, '0'.repeat(64)).reason).toMatch(/differ/);
    expect(verifySnapshotIntegrity({ ...snapshot, a: 0.4 }, h, h).status).toBe('MISMATCH');
  });
});
