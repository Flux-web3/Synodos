import type { FeeSchedule, OrderCapabilityProfile, RiskPolicy } from '../src';

export const feeBps100: FeeSchedule = {
  scheduleId: 'test-fees',
  version: '1',
  venue: 'mock',
  status: 'KNOWN',
  currency: 'USD',
  source: 'unit test',
  effectiveFrom: '2026-01-01T00:00:00Z',
  components: [
    {
      type: 'VENUE_TAKER',
      appliesTo: 'TAKER',
      model: { kind: 'NOTIONAL_BPS', bps: '100' },
      rounding: { dp: 2, mode: 'UP' },
    },
  ],
};

export const noFees: FeeSchedule = { ...feeBps100, scheduleId: 'zero', components: [] };

export const paperProfile: OrderCapabilityProfile = {
  profileId: 'test-binary',
  venue: 'mock',
  instrumentFamily: 'BINARY_OUTCOME',
  version: '1',
  sourceReference: 'unit test',
  lastVerifiedAt: '2026-11-01T00:00:00Z',
  usage: 'PAPER_SIMULATION',
  orderTypes: ['LIMIT'],
  timeInForce: ['IOC', 'FOK'],
  sides: ['BUY', 'SELL'],
  priceTick: '0.01',
  minPrice: '0.01',
  maxPrice: '0.99',
  quantityIncrement: '1',
  fractionalQuantity: false,
  minQuantity: '1',
  maxQuantity: '100000',
  minNotional: '1',
  maxNotional: '100000',
  partialFills: true,
  postOnly: false,
  reduceOnly: false,
  cancelReplace: false,
  atomicCombos: false,
  individualLegClose: true,
  unknownSubmitSemantics: 'n/a',
  selfTradePrevention: 'n/a',
  notes: [],
};

export const policy: RiskPolicy = {
  policyId: 'p1',
  version: 1,
  maxQuoteAgeMs: 30_000,
  maxSpread: '0.05',
  minFillRatio: '0.5',
  maxPositionNotional: '500',
  maxLossPerTrade: '500',
  maxMarketExposure: '1000',
  dailyLossLimit: '200',
  minNetEdgePerUnit: '0.01',
  scalpEntriesEnabled: false,
  scalpMaxHoldSeconds: 3600,
  scalpResolutionBufferSeconds: 3600,
};
