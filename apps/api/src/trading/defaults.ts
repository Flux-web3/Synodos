import { dec, toDecimalString, type RiskPolicy } from '@synodos/domain';

/**
 * Default paper risk policy. DEC-006: no hard-coded monetary amounts — caps are percentages of the
 * user's (simulated) starting capital. Scalp entries default OFF (DEC-012).
 */
export function defaultRiskPolicy(startingCash: string): Omit<RiskPolicy, 'policyId' | 'version'> {
  const cash = dec(startingCash);
  const pct = (p: string) => toDecimalString(cash.times(dec(p)).toDecimalPlaces(2));
  return {
    maxQuoteAgeMs: 30_000,
    maxSpread: '0.05',
    minFillRatio: '0.5',
    maxPositionNotional: pct('0.05'),
    maxLossPerTrade: pct('0.02'),
    maxMarketExposure: pct('0.10'),
    dailyLossLimit: pct('0.05'),
    minNetEdgePerUnit: '0.01',
    scalpEntriesEnabled: false,
    scalpMaxHoldSeconds: 4 * 3600,
    scalpResolutionBufferSeconds: 24 * 3600,
  };
}
