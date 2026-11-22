import { describe, expect, it } from 'vitest';
import { dec, evaluateDataRights, validateOrderAgainstProfile } from '@synodos/domain';
import {
  checkProviderConformance,
  DEFAULT_DATA_RIGHTS_POLICIES,
  MockMarketDataProvider,
  ROBINHOOD_CONFORMANCE_FIXTURE,
  VENUE_REGISTRY,
} from '../src';

const fixed = new Date('2026-11-22T12:00:30Z');
const provider = new MockMarketDataProvider({ now: () => fixed });

describe('MockMarketDataProvider', () => {
  it('passes the provider conformance harness', async () => {
    expect(await checkProviderConformance(provider)).toEqual([]);
  });
  it('labels every datum SYNTHETIC and only describes fictional entities', async () => {
    const markets = await provider.discoverMarkets();
    expect(markets.every((m) => m.provenance.dataClass === 'SYNTHETIC')).toBe(true);
    expect(markets.every((m) => /fictional/i.test(m.question))).toBe(true);
  });
  it('is deterministic for the same instant and drifts across buckets', async () => {
    const a = await provider.getOrderBook('mock-arvenia-election-2027', 'yes');
    const b = await new MockMarketDataProvider({ now: () => fixed }).getOrderBook(
      'mock-arvenia-election-2027',
      'yes',
    );
    expect(a).toEqual(b);
    const mids = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const p = new MockMarketDataProvider({ now: () => new Date(fixed.getTime() + i * 60_000) });
      mids.add((await p.getOrderBook('mock-arvenia-election-2027', 'yes')).asks[0]!.price);
    }
    expect(mids.size).toBeGreaterThan(1);
  });
  it('keeps YES and NO books independent with an overround', async () => {
    const yes = await provider.getOrderBook('mock-scb-rate-cut-mar-2027', 'yes');
    const no = await provider.getOrderBook('mock-scb-rate-cut-mar-2027', 'no');
    expect(dec(yes.asks[0]!.price).plus(dec(no.asks[0]!.price)).greaterThan(1)).toBe(true);
    expect(no.snapshotId).not.toBe(yes.snapshotId);
  });
  it('filters discovery and returns history', async () => {
    expect((await provider.discoverMarkets({ category: 'Crypto' })).map((m) => m.marketId)).toEqual(
      ['mock-mockcoin-100k-2027'],
    );
    expect(await provider.discoverMarkets({ search: 'zzz' })).toEqual([]);
    const h = await provider.getPriceHistory(
      'mock-arvenia-election-2027',
      'yes',
      new Date(fixed.getTime() - 3600_000),
      fixed,
    );
    expect(h.length).toBe(61);
  });
  it('rejects unknown markets', async () => {
    await expect(provider.getOrderBook('nope', 'yes')).rejects.toThrow(/not found/);
  });
});

describe('venue registry and data-rights defaults', () => {
  const req = {
    category: 'ORDER_BOOKS' as const,
    purpose: 'CUSTOMER_DISPLAY' as const,
    form: 'NORMALIZED' as const,
    at: fixed,
  };
  it('contains the five target venues, Robinhood and the mock; none is execution-eligible', () => {
    expect(VENUE_REGISTRY.map((v) => v.venue).sort()).toEqual([
      'kalshi',
      'mock',
      'opinion',
      'polymarket',
      'predict_fun',
      'robinhood',
      'sx_bet',
    ]);
    expect(VENUE_REGISTRY.every((v) => v.executionEligible === false)).toBe(true);
    expect(VENUE_REGISTRY.find((v) => v.venue === 'robinhood')!.role).toBe(
      'RESEARCH_MONITORING_ONLY',
    );
  });
  it('fails closed for every real venue and allows only synthetic mock data', () => {
    for (const p of DEFAULT_DATA_RIGHTS_POLICIES) {
      const d = evaluateDataRights(p, { ...req, venue: p.venue });
      expect(d.outcome === 'ALLOW', p.venue).toBe(p.venue === 'mock');
    }
    expect(
      evaluateDataRights(
        DEFAULT_DATA_RIGHTS_POLICIES.find((p) => p.venue === 'kalshi'),
        { ...req, venue: 'kalshi' },
      ).reasonCodes,
    ).toEqual(['WRITTEN_AGREEMENT_REQUIRED']);
  });
  it('mock rights do not cover redistribution or account data', () => {
    const mock = DEFAULT_DATA_RIGHTS_POLICIES.find((p) => p.venue === 'mock')!;
    expect(
      evaluateDataRights(mock, { ...req, venue: 'mock', purpose: 'REDISTRIBUTION' }).outcome,
    ).toBe('DENY');
    expect(
      evaluateDataRights(mock, { ...req, venue: 'mock', category: 'ACCOUNT_POSITIONS' }).outcome,
    ).toBe('DENY');
  });
});

describe('Robinhood conformance fixture (SYN-69)', () => {
  const order = {
    side: 'SELL' as const,
    orderType: 'LIMIT' as const,
    timeInForce: 'FOK' as const,
    limitPrice: dec('0.50'),
    quantity: dec('3'),
    instrumentFamily: 'ATOMIC_COMBO' as const,
  };
  it('can never be used for execution', () => {
    expect(validateOrderAgainstProfile(order, ROBINHOOD_CONFORMANCE_FIXTURE).violations).toContain(
      'PROFILE_NOT_FOR_EXECUTION',
    );
  });
  it('encodes whole-contract, atomic-combo and no individual-leg-close semantics', () => {
    const v = validateOrderAgainstProfile(
      { ...order, quantity: dec('1.5'), requiresIndividualLegClose: true },
      ROBINHOOD_CONFORMANCE_FIXTURE,
    ).violations;
    expect(v).toEqual(
      expect.arrayContaining([
        'FRACTIONAL_QUANTITY_UNSUPPORTED',
        'INDIVIDUAL_LEG_CLOSE_UNSUPPORTED',
      ]),
    );
    expect(ROBINHOOD_CONFORMANCE_FIXTURE.atomicCombos).toBe(true);
    expect(ROBINHOOD_CONFORMANCE_FIXTURE.partialFills).toBe(false);
    expect(ROBINHOOD_CONFORMANCE_FIXTURE.timeInForce).toEqual(
      expect.arrayContaining(['IOC', 'GTD']),
    );
  });
});
