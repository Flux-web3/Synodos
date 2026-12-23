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
  it('fails conformance when the snapshot id does not identify the book', async () => {
    // Exits share the bids of one snapshot id, so an id per request would offer the same bids again.
    let n = 0;
    const withBook = (change: (n: number) => object) =>
      new Proxy(provider, {
        get(target, prop) {
          if (prop === 'getOrderBook')
            return async (m: string, o: string) => ({
              ...(await target.getOrderBook(m, o)),
              ...change((n += 1)),
            });
          const v = Reflect.get(target, prop, target) as unknown;
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    for (const change of [
      (k: number) => ({ snapshotId: `request-${k}` }),
      (k: number) => ({ bids: [{ price: '0.01', quantity: String(k) }] }),
    ])
      expect((await checkProviderConformance(withBook(change))).join(' ')).toContain(
        'snapshot id does not identify the book',
      );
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
    expect(
      (await provider.discoverMarkets({ category: 'Crypto' })).map((m) => m.marketId).sort(),
    ).toEqual([
      'mock-mockcoin-100k-2027',
      'syn-mck-1550-mar27',
      'syn-mck-1600-jun27',
      'syn-mck-below-1300-mar27',
      'syn-syn-40-mar27',
      'syn-synz-25-mar27',
    ]);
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
  it('contains the five target venues, Robinhood and the two synthetic venues; none is execution-eligible', () => {
    expect(VENUE_REGISTRY.map((v) => v.venue).sort()).toEqual([
      'kalshi',
      'mock',
      'mock_alt',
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
      // Only the SYNTHETIC development venues may be allowed (and only for synthetic data).
      expect(d.outcome === 'ALLOW', p.venue).toBe(p.venue === 'mock' || p.venue === 'mock_alt');
      if (d.outcome === 'ALLOW')
        expect(VENUE_REGISTRY.find((v) => v.venue === p.venue)!.role).toBe('DEVELOPMENT_MOCK');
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

describe('venue account-connection register (future; nothing enabled)', () => {
  it('covers every registered venue and approves none of them', async () => {
    const { VENUE_CONNECTION_CAPABILITIES, VENUE_REGISTRY } = await import('../src');
    const { evaluateVenueGrant } = await import('@synodos/domain');
    expect(VENUE_CONNECTION_CAPABILITIES.map((c) => c.venue).sort()).toEqual(
      VENUE_REGISTRY.map((v) => v.venue).sort(),
    );
    for (const c of VENUE_CONNECTION_CAPABILITIES) {
      expect(c.accountConnection).not.toBe('APPROVED_IN_WRITING');
      expect(c.noWithdrawalEnforcement).not.toBe('VERIFIED_TECHNICAL_AND_CONTRACTUAL');
      const r = evaluateVenueGrant(
        {
          grantId: '00000000-0000-4000-8000-000000000001',
          userId: '00000000-0000-4000-8000-000000000002',
          venue: c.venue,
          accountReference: 'x',
          method: 'OAUTH_DELEGATED',
          scopes: ['ORDER_PLACE'],
          issuedAt: '2026-11-22T00:00:00Z',
          expiresAt: null,
          lastValidatedAt: '2026-11-22T11:59:00Z',
          validation: 'VALID',
          revokedAt: null,
          credentialRef: null,
        },
        c,
        new Date('2026-11-22T12:00:00Z'),
      );
      expect(r.usable).toBe(false);
    }
  });

  it('Kalshi: ISV waitlist blocks connection; data needs a signed licence and Order Form', async () => {
    const { getConnectionCapability, getVenueRecord, DEFAULT_DATA_RIGHTS_POLICIES } =
      await import('../src');
    const { evaluateDataRights } = await import('@synodos/domain');
    expect(getConnectionCapability('kalshi')?.accountConnection).toBe('WAITLISTED');
    expect(getVenueRecord('kalshi').executionEligible).toBe(false);
    expect(getVenueRecord('kalshi').openIssues.join(' ')).toMatch(/Order Form/);
    const policy = DEFAULT_DATA_RIGHTS_POLICIES.find((p) => p.venue === 'kalshi');
    const d = evaluateDataRights(policy, {
      venue: 'kalshi',
      category: 'ORDER_BOOKS',
      purpose: 'CUSTOMER_DISPLAY',
      form: 'NORMALIZED',
      at: new Date('2026-11-22T12:00:00Z'),
    });
    expect(d.outcome).not.toBe('ALLOW');
  });

  it('the conformance harness rejects a provider exposing account, signing or fund-movement methods', async () => {
    const { checkProviderConformance, MockMarketDataProvider } = await import('../src');
    for (const method of [
      'deposit',
      'signOrder',
      'connectAccount',
      'setCredentials',
      'getBalances',
    ]) {
      const p = Object.assign(
        new MockMarketDataProvider({ now: () => new Date('2026-11-22T12:00:00Z') }),
        {
          [method]: () => undefined,
        },
      );
      expect((await checkProviderConformance(p)).join(' ')).toContain(`"${method}"`);
    }
  });
});
