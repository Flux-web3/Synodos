import { describe, expect, it } from 'vitest';
import {
  assertSignalTransition,
  assertUserPaperTransition,
  buildSignalVenueAction,
  canTransitionSignal,
  dec,
  decidePublication,
  deriveUnderlyingFeatures,
  evaluateScalpOnBook,
  evaluateSourceRights,
  evaluateValueOnBook,
  isMaterialChange,
  matchThresholdContract,
  resolveThreshold,
  SIGNAL_STATES,
  signalActionability,
  thresholdProbability,
  assessObservationQuality,
  VenueIsolationError,
  type Instrument,
  type MarketObservation,
  type OrderBookSnapshot,
  type SignalVersionContent,
  type SourceRightsPolicy,
  type ThresholdTerms,
  decidePaperExit,
} from '../src/index';
import { feeBps100, paperProfile } from './fixtures';

const NOW = new Date('2027-01-10T12:00:00Z');
const TF = 300;

function bar(i: number, close: string, over: Partial<MarketObservation> = {}): MarketObservation {
  const at = new Date(NOW.getTime() - (20 - i) * TF * 1000).toISOString();
  return {
    instrumentId: 'mck-spot',
    timeframeSec: TF,
    observedAt: at,
    receivedAt: at,
    open: close,
    high: dec(close).plus(1).toString(),
    low: dec(close).minus(1).toString(),
    close,
    baseVolume: '10',
    quoteTurnover: dec(close).times(10).toString(),
    tradeCount: 5,
    takerBuyBase: '6',
    takerSellBase: '4',
    openInterestBase: null,
    fundingRate: null,
    units: { price: 'MCU', base: 'MCK', quote: 'MCU' },
    sourceId: 'synthetic-fix',
    dataClass: 'SYNTHETIC',
    transformVersion: 'obs-bar-normalize-v1',
    ...over,
  };
}
const series = (n = 21) => Array.from({ length: n }, (_, i) => bar(i, String(1500 + (i % 3))));
const qOpts = { now: NOW, maxAgeMs: 15 * 60_000 };

describe('observation quality', () => {
  it('a clean, fresh series is OK', () => {
    expect(assessObservationQuality(series(), qOpts).state).toBe('OK');
  });
  it.each([
    ['STALE', () => series(), { now: new Date(NOW.getTime() + 3600_000), maxAgeMs: 15 * 60_000 }],
    ['DUPLICATE', () => [...series(), series()[20]!], qOpts],
    ['MISSING_INTERVAL', () => series().filter((_, i) => i !== 10), qOpts],
    [
      'OUT_OF_ORDER',
      () => {
        const s = series();
        [s[5], s[6]] = [s[6]!, s[5]!];
        return s;
      },
      qOpts,
    ],
    [
      'INVALID_VALUE',
      () => {
        const s = series();
        s[7] = { ...s[7]!, high: '1', low: '2' };
        return s;
      },
      qOpts,
    ],
    [
      'NON_UTC_TIMESTAMP',
      () => {
        const s = series();
        s[3] = { ...s[3]!, observedAt: s[3]!.observedAt.replace('Z', '+00:00') };
        return s;
      },
      qOpts,
    ],
    [
      'DISCONTINUITY',
      () => {
        const s = series();
        s[12] = bar(12, '3000');
        return s;
      },
      qOpts,
    ],
    [
      'INCOMPATIBLE_UNITS',
      () => {
        const s = series();
        s[2] = { ...s[2]!, units: { price: 'USD', base: 'MCK', quote: 'USD' } };
        return s;
      },
      qOpts,
    ],
    [
      'MIXED_INSTRUMENTS',
      () => {
        const s = series();
        s[4] = { ...s[4]!, instrumentId: 'mck-perp' };
        return s;
      },
      qOpts,
    ],
  ] as const)('%s is detected', (code, make, opts) => {
    const q = assessObservationQuality(make(), opts);
    expect(q.issues.map((i) => i.code)).toContain(code);
  });
  it('blocking issues make the series UNUSABLE (fail closed); a discontinuity alone only DEGRADES', () => {
    expect(assessObservationQuality([], qOpts).state).toBe('UNUSABLE');
    const stale = assessObservationQuality(series(), {
      now: new Date(NOW.getTime() + 3600_000),
      maxAgeMs: 900_000,
    });
    expect(stale.state).toBe('UNUSABLE');
    const s = series();
    s[12] = bar(12, '3000');
    expect(assessObservationQuality(s, qOpts).state).toBe('DEGRADED');
  });
});

describe('underlying features', () => {
  const spot: Instrument = {
    instrumentId: 'mck-spot',
    assetId: 'mck',
    kind: 'SPOT',
    exchange: 'X',
    priceUnit: 'MCU',
    baseUnit: 'MCK',
    quoteUnit: 'MCU',
    sourceId: 'synthetic-fix',
    dataClass: 'SYNTHETIC',
  };
  it('refuses to mix Spot and perpetual series', () => {
    const s = series();
    s[1] = { ...s[1]!, instrumentId: 'mck-perp' };
    expect(() => deriveUnderlyingFeatures(spot, s)).toThrow(/never merged/);
  });
  it('computes volume, VWAP and CVD from taker fields; CVD is null when unsupported', () => {
    const f = deriveUnderlyingFeatures(spot, series());
    expect(f.totalBaseVolume).toBe('210.0000000000');
    expect(f.cvd).toBe('42.0000000000');
    const noTaker = series().map((o) => ({ ...o, takerBuyBase: null, takerSellBase: null }));
    expect(deriveUnderlyingFeatures(spot, noTaker).cvd).toBeNull();
  });
});

const PROP: ThresholdTerms = {
  assetId: 'mck',
  referenceId: 'FIX-MCK-INDEX',
  priceDefinition: 'INDEX_CLOSE_1M',
  comparator: 'GTE',
  threshold: '1500.00',
  observeAt: '2027-01-31T16:00:00Z',
  timezone: 'UTC',
  precisionDecimals: 2,
  rounding: 'HALF_UP',
  oracle: 'Fictional Index Provider (FIX)',
  missingData: 'FALLBACK_SOURCE',
  fallbackOracle: 'FIX secondary feed',
};

describe('contract matching', () => {
  it('EXACT when every term is identical', () => {
    const m = matchThresholdContract(PROP, { ...PROP });
    expect([m.grade, m.actionable]).toEqual(['EXACT', true]);
  });
  it('EQUIVALENT (not actionable) for a timezone-worded instant; actionable only with a review', () => {
    const listing = {
      ...PROP,
      observeAt: '2027-01-31T11:00:00-05:00',
      timezone: 'America/New_York',
    };
    const m = matchThresholdContract(PROP, listing);
    expect([m.grade, m.actionable]).toEqual(['EQUIVALENT', false]);
    const r = matchThresholdContract(PROP, listing, {
      reviewedBy: 'fixture-review',
      reviewedAt: '2027-01-01T00:00:00Z',
      normalization: 'same UTC instant',
    });
    expect([r.grade, r.actionable]).toEqual(['EQUIVALENT', true]);
  });
  it('EQUIVALENT when "above 1499.99" and "at or above 1500.00" coincide on the 2-decimal grid', () => {
    const m = matchThresholdContract(PROP, { ...PROP, comparator: 'GT', threshold: '1499.99' });
    expect(m.grade).toBe('EQUIVALENT');
    expect(
      matchThresholdContract(PROP, { ...PROP, comparator: 'GT', threshold: '1500.00' }).grade,
    ).toBe('RELATED');
  });
  it.each([
    ['oracle', { oracle: 'Exchange X last trade' }],
    ['referenceId', { referenceId: 'EXCHANGE-X-SPOT' }],
    ['observeAt', { observeAt: '2027-01-31T17:00:00Z' }],
    ['threshold', { threshold: '1550.00' }],
    ['priceDefinition', { priceDefinition: 'LAST_TRADE' }],
  ] as const)('RELATED (informational) when %s differs', (term, diff) => {
    const m = matchThresholdContract(PROP, { ...PROP, ...diff });
    expect([m.grade, m.actionable]).toEqual(['RELATED', false]);
    expect(m.differences.map((d) => d.term)).toContain(term);
  });
  it('UNVERIFIED when the oracle or missing-data rule is not stated', () => {
    expect(matchThresholdContract(PROP, { ...PROP, oracle: null }).grade).toBe('UNVERIFIED');
    expect(matchThresholdContract(PROP, { ...PROP, missingData: 'UNSPECIFIED' }).grade).toBe(
      'UNVERIFIED',
    );
    expect(matchThresholdContract(PROP, { ...PROP, oracle: null }).actionable).toBe(false);
  });
});

describe('threshold resolution', () => {
  it('applies the contract rounding at the boundary', () => {
    expect(resolveThreshold(PROP, dec('1499.995')).outcome).toBe('YES'); // half-up → 1500.00
    expect(resolveThreshold(PROP, dec('1499.994')).outcome).toBe('NO');
    expect(resolveThreshold({ ...PROP, rounding: 'TRUNCATE' }, dec('1499.999')).outcome).toBe('NO');
    expect(resolveThreshold({ ...PROP, comparator: 'GT' }, dec('1500.00')).outcome).toBe('NO');
  });
  it('missing data follows the stated rule; unspecified is never guessed', () => {
    expect(resolveThreshold({ ...PROP, missingData: 'VOID' }, null).outcome).toBe('VOID');
    expect(resolveThreshold({ ...PROP, missingData: 'RESOLVE_NO' }, null).outcome).toBe('NO');
    expect(resolveThreshold({ ...PROP, missingData: 'UNSPECIFIED' }, null).outcome).toBe(
      'UNRESOLVABLE',
    );
    expect(resolveThreshold({ ...PROP, rounding: 'UNSPECIFIED' }, dec('1600')).outcome).toBe(
      'UNRESOLVABLE',
    );
  });
});

const content = (over: Partial<SignalVersionContent> = {}): SignalVersionContent => ({
  schema: 'signal-version-v1',
  strategy: 'PROBABILITY_VALUE',
  strategyVersion: 'v1',
  modelVersion: 'm1',
  featureSetVersion: 'f1',
  propositionId: 'p1',
  propositionHash: 'h',
  outcomeId: 'yes',
  direction: 'BUY',
  horizon: 'TO_RESOLUTION_WINDOW',
  modelProbability: { pYes: '0.4512', low: '0.40', high: '0.50', experimental: true, method: 'm' },
  entry: [{ kind: 'ASK_AT_OR_BELOW', value: '0.30', text: 'ask ≤ 0.30' }],
  exit: [{ kind: 'BID_AT_OR_ABOVE', value: '0.45', text: 'bid ≥ 0.45' }],
  invalidation: [{ kind: 'MODEL_EDGE_BELOW', value: '0', text: 'edge gone' }],
  maxHoldSeconds: 3600,
  expiresAt: '2027-01-10T18:00:00Z',
  evidence: [],
  marketSnapshotRefs: [],
  observationRefs: [],
  provenance: { dataClass: 'SYNTHETIC', sources: ['s'] },
  rightsDecisionRef: 'r',
  dataQuality: { state: 'OK', issueCodes: [] },
  reasonCodes: [],
  generatedAt: NOW.toISOString(),
  ...over,
});

describe('signal lifecycle', () => {
  it('allows only the documented transitions; terminal states are final', () => {
    expect(canTransitionSignal(null, 'WATCH')).toBe(true);
    expect(canTransitionSignal(null, 'ENTRY_TRIGGERED')).toBe(false);
    expect(canTransitionSignal('WATCH', 'ENTRY_TRIGGERED')).toBe(true);
    expect(canTransitionSignal('ENTRY_TRIGGERED', 'WATCH')).toBe(false);
    for (const t of ['INVALIDATED', 'EXPIRED', 'CANCELLED', 'NO_TRADE'] as const)
      expect(canTransitionSignal(t, 'WATCH')).toBe(false);
    expect(() => assertSignalTransition('EXPIRED', 'ENTRY_TRIGGERED')).toThrow(
      /invalid signal transition/,
    );
  });
  it('ACTIVE_PAPER is a per-user state, never a signal-scope transition (an entry trigger is not a fill)', () => {
    expect(canTransitionSignal('ENTRY_TRIGGERED', 'ACTIVE_PAPER')).toBe(false);
    expect(() => assertUserPaperTransition(null, 'ACTIVE_PAPER')).not.toThrow();
    expect(() => assertUserPaperTransition('ACTIVE_PAPER', 'CLOSED_PAPER')).not.toThrow();
    expect(() => assertUserPaperTransition('CLOSED_PAPER', 'ACTIVE_PAPER')).toThrow();
  });
  it('material changes create versions; sub-percentage-point probability noise does not', () => {
    expect(isMaterialChange(content(), content({ generatedAt: 'later' }))).toBe(false);
    expect(
      isMaterialChange(
        content(),
        content({ modelProbability: { ...content().modelProbability!, pYes: '0.4519' } }),
      ),
    ).toBe(false);
    expect(
      isMaterialChange(
        content(),
        content({ modelProbability: { ...content().modelProbability!, pYes: '0.4712' } }),
      ),
    ).toBe(true);
    expect(isMaterialChange(content(), content({ exit: [] }))).toBe(true);
  });
  it('a signal without entry/exit/invalidation/expiry is not actionable', () => {
    expect(signalActionability(content(), NOW).actionable).toBe(true);
    expect(signalActionability(content({ invalidation: [] }), NOW).reasonCodes).toContain(
      'NO_INVALIDATION_CONDITION',
    );
    expect(
      signalActionability(content({ expiresAt: '2027-01-01T00:00:00Z' }), NOW).reasonCodes,
    ).toContain('EXPIRED');
    expect(
      signalActionability(
        content({ dataQuality: { state: 'UNUSABLE', issueCodes: ['STALE'] } }),
        NOW,
      ).actionable,
    ).toBe(false);
  });
});

describe('probability model (experimental)', () => {
  const base = {
    spot: dec('1500'),
    threshold: dec('1500'),
    comparator: 'GTE' as const,
    volPerSqrtSecond: dec('0.0001'),
    secondsToObservation: 86_400,
    sampleSize: 288,
  };
  it('is near 0.5 at the money, monotone in spot, complementary for LT, and its band contains the estimate', () => {
    const atm = thresholdProbability(base);
    expect(atm.pYes.minus('0.5').abs().lessThan('0.02')).toBe(true);
    expect(thresholdProbability({ ...base, spot: dec('1600') }).pYes.greaterThan(atm.pYes)).toBe(
      true,
    );
    const lt = thresholdProbability({ ...base, comparator: 'LT' });
    expect(lt.pYes.plus(atm.pYes).minus(1).abs().lessThan('0.000001')).toBe(true);
    expect(atm.low.lessThanOrEqualTo(atm.pYes) && atm.high.greaterThanOrEqualTo(atm.pYes)).toBe(
      true,
    );
    expect(atm.experimental).toBe(true);
  });
  it('refuses to forecast after the observation instant', () => {
    expect(() => thresholdProbability({ ...base, secondsToObservation: 0 })).toThrow();
  });
});

const lv = (p: string, q = '500') => ({ price: p, quantity: q });
const valueParams = {
  minEdgePerUnit: dec('0.02'),
  maxSpread: dec('0.05'),
  plannedQuantity: dec('100'),
  minFillRatio: dec('0.5'),
  minSecondsToResolution: 3600,
  minSampleSize: 48,
  tickSize: dec('0.01'),
};
const est = {
  pYes: dec('0.60'),
  low: dec('0.55'),
  high: dec('0.65'),
  method: 'm',
  experimental: true as const,
};

describe('probability/value on one book', () => {
  it('accepts a conservative edge above the minimum after fees', () => {
    const e = evaluateValueOnBook({
      estimate: est,
      outcomeId: 'yes',
      asks: [lv('0.40')],
      bids: [lv('0.38')],
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      sampleSize: 288,
      params: valueParams,
    });
    expect(e.ok).toBe(true);
    expect(e.maxEntryPrice!.greaterThanOrEqualTo('0.40')).toBe(true);
    expect(e.targetExitPrice!.toString()).toBe('0.6');
  });
  it('rejects an edge that exists only at the central estimate (EDGE_WITHIN_UNCERTAINTY)', () => {
    const e = evaluateValueOnBook({
      estimate: est,
      outcomeId: 'yes',
      asks: [lv('0.55')],
      bids: [lv('0.53')],
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      sampleSize: 288,
      params: valueParams,
    });
    expect(e.reasonCodes).toContain('EDGE_WITHIN_UNCERTAINTY');
  });
  it('does not treat a low price as value; prices NO from its own book', () => {
    const cheapNo = evaluateValueOnBook({
      estimate: est,
      outcomeId: 'no',
      asks: [lv('0.05')],
      bids: [lv('0.03')],
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      sampleSize: 288,
      params: valueParams,
    });
    // P(NO) conservative = 0.35 > 0.05: that IS value by EV, priced on the NO book; but check sample/spread gates still apply.
    expect(cheapNo.pConservative.toString()).toBe('0.35');
    const thin = evaluateValueOnBook({
      estimate: est,
      outcomeId: 'yes',
      asks: [lv('0.40', '10')],
      bids: [lv('0.38')],
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      sampleSize: 20,
      params: valueParams,
    });
    expect(thin.reasonCodes).toEqual(
      expect.arrayContaining(['INSUFFICIENT_SAMPLE', 'INSUFFICIENT_DEPTH']),
    );
    const late = evaluateValueOnBook({
      estimate: est,
      outcomeId: 'yes',
      asks: [lv('0.40')],
      bids: [lv('0.30')],
      feeSchedule: feeBps100,
      secondsToResolution: 60,
      sampleSize: 288,
      params: valueParams,
    });
    expect(late.reasonCodes).toEqual(
      expect.arrayContaining(['TOO_CLOSE_TO_RESOLUTION', 'SPREAD_TOO_WIDE']),
    );
  });
});

describe('price scalp on one book', () => {
  const hist = (mids: number[]) =>
    mids.map((m, i) => ({
      timestamp: new Date(NOW.getTime() - (mids.length - i) * 60_000).toISOString(),
      bestBid: (m - 0.01).toFixed(2),
      bestAsk: (m + 0.01).toFixed(2),
      lastTrade: null,
    }));
  const params = {
    lookbackPoints: 10,
    triggerTicks: 2,
    targetTicks: 3,
    stopTicks: 2,
    maxHoldSeconds: 1800,
    expirySeconds: 900,
    maxSpreadTicks: 2,
    minFillRatio: dec('0.5'),
    plannedQuantity: dec('50'),
    resolutionBufferSeconds: 3600,
    tickSize: dec('0.01'),
  };
  const books = {
    yes: { asks: [lv('0.47')], bids: [lv('0.45')] },
    no: { asks: [lv('0.55')], bids: [lv('0.53')] },
  };
  it('NO_MOMENTUM in a flat market', () => {
    const e = evaluateScalpOnBook({
      yesHistory: hist(Array(12).fill(0.46)),
      outcomeBooks: books,
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      params,
    });
    expect(e.reasonCodes).toContain('NO_MOMENTUM');
  });
  it('upward momentum with a target that clears costs is actionable on YES', () => {
    const e = evaluateScalpOnBook({
      yesHistory: hist([0.4, 0.4, 0.41, 0.41, 0.42, 0.42, 0.43, 0.44, 0.44, 0.45, 0.46]),
      outcomeBooks: books,
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      params,
    });
    expect([e.outcomeId, e.ok]).toEqual(['yes', true]);
    expect(e.netAtTarget!.greaterThan(0)).toBe(true);
  });
  it('a reversal or proximity to resolution blocks entry', () => {
    const rev = evaluateScalpOnBook({
      yesHistory: hist([0.4, 0.4, 0.41, 0.41, 0.42, 0.42, 0.43, 0.44, 0.44, 0.47, 0.46]),
      outcomeBooks: books,
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      params,
    });
    expect(rev.reasonCodes).toContain('SIGNAL_REVERSAL');
    const late = evaluateScalpOnBook({
      yesHistory: hist([0.4, 0.4, 0.41, 0.41, 0.42, 0.42, 0.43, 0.44, 0.44, 0.45, 0.46]),
      outcomeBooks: books,
      feeSchedule: feeBps100,
      secondsToResolution: 3000,
      params,
    });
    expect(late.reasonCodes).toContain('TOO_CLOSE_TO_RESOLUTION');
  });
});

describe('SignalVenueAction', () => {
  const book = (venue: string, marketId: string): OrderBookSnapshot => ({
    snapshotId: `${venue}:${marketId}`,
    marketId,
    outcomeId: 'yes',
    asks: [lv('0.40')],
    bids: [lv('0.38')],
    provenance: {
      dataClass: 'SYNTHETIC',
      source: venue,
      sourceTimestamp: NOW.toISOString(),
      receivedAt: NOW.toISOString(),
    },
  });
  const evaluation = {
    kind: 'VALUE' as const,
    ...evaluateValueOnBook({
      estimate: est,
      outcomeId: 'yes',
      asks: [lv('0.40')],
      bids: [lv('0.38')],
      feeSchedule: feeBps100,
      secondsToResolution: 86_400,
      sampleSize: 288,
      params: valueParams,
    }),
  };
  const listing = {
    listingId: 'l1',
    venueId: feeBps100.venue,
    marketId: 'm1',
    outcomeId: 'yes',
    venueMarketId: 'm1',
    termsHash: 'h',
  };
  const args = {
    signalId: 's',
    signalVersion: 1,
    signalActionable: true,
    signalReasonCodes: [],
    listing,
    match: matchThresholdContract(PROP, PROP),
    book: book(feeBps100.venue, 'm1'),
    feeSchedule: feeBps100,
    profile: { ...paperProfile, venue: feeBps100.venue },
    rights: {
      outcome: 'ALLOW' as const,
      reasonCodes: ['GRANTED'],
      policyId: 'p',
      policyVersion: '1',
    },
    rightsVenue: feeBps100.venue,
    evaluation,
    plannedQuantity: '100',
    maxHoldSeconds: 3600,
    expiresAt: '2027-01-10T18:00:00Z',
    now: NOW,
    maxQuoteAgeMs: 60_000,
    depthIsObserved: true,
  };
  it('is ACTIONABLE only with an actionable match, ALLOW rights, fresh quote and a passing evaluation', () => {
    expect(buildSignalVenueAction(args).status).toBe('ACTIONABLE');
    expect(
      buildSignalVenueAction({
        ...args,
        match: matchThresholdContract(PROP, { ...PROP, oracle: null }),
      }).reasonCodes,
    ).toContain('MATCH_UNVERIFIED_NOT_ACTIONABLE');
    expect(
      buildSignalVenueAction({
        ...args,
        rights: { ...args.rights, outcome: 'REVIEW_REQUIRED', reasonCodes: ['RIGHTS_UNKNOWN'] },
      }).status,
    ).toBe('NO_TRADE');
    expect(
      buildSignalVenueAction({ ...args, now: new Date(NOW.getTime() + 120_000) }).reasonCodes,
    ).toContain('STALE_VENUE_QUOTE');
    const a = buildSignalVenueAction(args);
    expect([a.listingFound, a.userEligibility, a.orderExecutability]).toEqual([
      true,
      'UNKNOWN',
      'NOT_AVAILABLE_IN_MVP',
    ]);
  });
  it('fails closed on an unknown fee schedule (Build 4 G): never ACTIONABLE, fees never assumed zero', () => {
    const a = buildSignalVenueAction({
      ...args,
      feeSchedule: { ...feeBps100, status: 'UNKNOWN' } as typeof feeBps100,
    });
    expect(a.status).toBe('NO_TRADE');
    expect(a.reasonCodes).toContain('FEE_SCHEDULE_UNKNOWN');
  });
  it('never accepts another venue’s book, fees, profile or rights', () => {
    expect(() =>
      buildSignalVenueAction({ ...args, book: book(feeBps100.venue, 'other-market') }),
    ).toThrow(VenueIsolationError);
    expect(() =>
      buildSignalVenueAction({ ...args, feeSchedule: { ...feeBps100, venue: 'kalshi' } }),
    ).toThrow(VenueIsolationError);
    expect(() =>
      buildSignalVenueAction({ ...args, profile: { ...paperProfile, venue: 'kalshi' } }),
    ).toThrow(VenueIsolationError);
    expect(() => buildSignalVenueAction({ ...args, rightsVenue: 'kalshi' })).toThrow(
      VenueIsolationError,
    );
  });
});

describe('rights-aware publication', () => {
  const policy: SourceRightsPolicy = {
    sourceId: 'synthetic-fix',
    version: '1',
    dataClass: 'SYNTHETIC',
    status: 'GRANTED',
    purposes: ['SIGNAL_GENERATION', 'CUSTOMER_DISPLAY'],
    approvalReference: 'SYNTHETIC-FIXTURE',
    expiresAt: '2030-01-01T00:00:00Z',
    notes: '',
  };
  it('unknown, unapproved, expired or ungranted-purpose rights are never permission', () => {
    expect(evaluateSourceRights(null, 'SIGNAL_GENERATION', NOW).outcome).toBe('REVIEW_REQUIRED');
    expect(
      evaluateSourceRights({ ...policy, status: 'UNKNOWN' }, 'SIGNAL_GENERATION', NOW).outcome,
    ).toBe('REVIEW_REQUIRED');
    expect(
      evaluateSourceRights({ ...policy, approvalReference: null }, 'SIGNAL_GENERATION', NOW)
        .outcome,
    ).toBe('REVIEW_REQUIRED');
    expect(
      evaluateSourceRights(
        { ...policy, expiresAt: '2027-01-01T00:00:00Z' },
        'SIGNAL_GENERATION',
        NOW,
      ).outcome,
    ).toBe('DENY');
    expect(evaluateSourceRights(policy, 'EXPORT', NOW).outcome).toBe('DENY');
    expect(evaluateSourceRights(policy, 'SIGNAL_GENERATION', NOW).outcome).toBe('ALLOW');
  });
  it('keeps every capability gate separate and fails closed', () => {
    const ok = evaluateSourceRights(policy, 'SIGNAL_GENERATION', NOW);
    const okQ = assessObservationQuality(series(), qOpts);
    const pass = decidePublication({
      sourceGeneration: ok,
      sourceDisplay: ok,
      quality: [okQ],
      killSwitchEngaged: false,
      strategyReasonCodes: [],
    });
    expect([
      pass.publishable,
      pass.actionable,
      pass.gates.userEligibility,
      pass.gates.orderRouting,
    ]).toEqual([true, true, 'UNKNOWN', 'NOT_PERMITTED_IN_MVP']);
    expect(
      decidePublication({
        sourceGeneration: ok,
        sourceDisplay: ok,
        quality: [okQ],
        killSwitchEngaged: true,
        strategyReasonCodes: [],
      }).actionable,
    ).toBe(false);
    expect(
      decidePublication({
        sourceGeneration: ok,
        sourceDisplay: ok,
        quality: [],
        killSwitchEngaged: false,
        strategyReasonCodes: [],
      }).gates.dataQuality.state,
    ).toBe('FAIL');
    const denied = evaluateSourceRights({ ...policy, status: 'UNKNOWN' }, 'CUSTOMER_DISPLAY', NOW);
    const d = decidePublication({
      sourceGeneration: ok,
      sourceDisplay: denied,
      quality: [okQ],
      killSwitchEngaged: false,
      strategyReasonCodes: [],
    });
    expect([d.publishable, d.actionable]).toEqual([false, false]);
    expect(d.gates.sourceData.reasonCodes).toContain('DISPLAY:SOURCE_UNKNOWN');
  });
});

describe('decidePaperExit (signal-linked paper positions)', () => {
  const base = {
    strategy: 'PROBABILITY_VALUE' as const,
    signalState: 'ENTRY_TRIGGERED' as const,
    killSwitch: false,
    plan: { exit: { targetPrice: '0.40' }, stop: { price: '0.20' }, maxHoldSeconds: 3600 },
    entryPrice: '0.30',
    bestBid: '0.30',
    openedAt: new Date('2026-01-01T00:00:00Z'),
    now: new Date('2026-01-01T00:10:00Z'),
  };
  it('holds when nothing is met', () =>
    expect(decidePaperExit(base)).toMatchObject({ exit: false, reason: null }));
  it('risk control and invalidation take priority over price', () => {
    expect(decidePaperExit({ ...base, signalState: 'CANCELLED', bestBid: '0.50' }).reason).toBe(
      'RISK_CONTROL',
    );
    expect(decidePaperExit({ ...base, signalState: 'INVALIDATED', bestBid: '0.50' }).reason).toBe(
      'THESIS_INVALIDATION',
    );
  });
  it.each(
    SIGNAL_STATES.flatMap((s) =>
      (['PROBABILITY_VALUE', 'PRICE_SCALP'] as const).map((x) => [s, x] as const),
    ),
  )(
    'kill switch: closes a position whose signal is %s (%s), before every other rule',
    (signalState, strategy) => {
      for (const bestBid of ['0.50', '0.30', '0.10', null])
        expect(
          decidePaperExit({ ...base, strategy, signalState, bestBid, killSwitch: true }),
        ).toEqual({ exit: true, reason: 'RISK_CONTROL', detail: 'operator kill switch activated' });
    },
  );
  it('an expired value signal alone does not close its position (only the kill switch does)', () =>
    expect(decidePaperExit({ ...base, signalState: 'EXPIRED' }).exit).toBe(false));
  it('stop is inclusive and beats target; target is inclusive', () => {
    expect(decidePaperExit({ ...base, bestBid: '0.20' }).reason).toBe('STOP_LOSS');
    expect(decidePaperExit({ ...base, bestBid: '0.40' }).reason).toBe('EDGE_CONVERGENCE');
    expect(decidePaperExit({ ...base, strategy: 'PRICE_SCALP', bestBid: '0.40' }).reason).toBe(
      'TAKE_PROFIT',
    );
    expect(decidePaperExit({ ...base, bestBid: '0.39' }).exit).toBe(false);
  });
  it('time exit at max hold; scalp exits on reversal; value ignores EXIT_TRIGGERED', () => {
    expect(decidePaperExit({ ...base, now: new Date('2026-01-01T01:00:00Z') }).reason).toBe(
      'TIME_EXIT',
    );
    expect(decidePaperExit({ ...base, now: new Date('2026-01-01T00:59:59Z') }).exit).toBe(false);
    expect(
      decidePaperExit({ ...base, strategy: 'PRICE_SCALP', signalState: 'EXIT_TRIGGERED' }).reason,
    ).toBe('SIGNAL_REVERSAL');
    expect(decidePaperExit({ ...base, signalState: 'EXIT_TRIGGERED' }).exit).toBe(false);
  });
  it('no bid: price rules cannot fire, time still can', () => {
    expect(decidePaperExit({ ...base, bestBid: null }).exit).toBe(false);
    expect(
      decidePaperExit({ ...base, bestBid: null, now: new Date('2026-01-01T02:00:00Z') }).reason,
    ).toBe('TIME_EXIT');
  });
});
