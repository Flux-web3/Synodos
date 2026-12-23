import { describe, expect, it } from 'vitest';
import { dec, evaluateRisk, type RiskInput } from '../src';
import { policy } from './fixtures';

const now = new Date('2026-11-22T12:00:00Z');
const good: RiskInput = {
  mode: 'PAPER',
  engine: 'PROBABILITY',
  now,
  market: {
    status: 'OPEN',
    instrumentFamily: 'BINARY_OUTCOME',
    closeTime: new Date('2026-12-31T00:00:00Z'),
  },
  bookReceivedAt: new Date(now.getTime() - 1000),
  dataRights: { outcome: 'ALLOW', reasonCodes: ['GRANTED'], policyId: 'x', policyVersion: '1' },
  capability: { ok: true, violations: [] },
  feeScheduleKnown: true,
  evaluation: {
    requestedQuantity: dec('150'),
    expectedFillQuantity: dec('150'),
    expectedCost: dec('61.61'),
    maxLoss: dec('61.61'),
    spread: dec('0.02'),
    netEvPerFilledUnit: dec('0.139'),
  },
  exitPlan: {
    thesisInvalidation: 'New poll below 45%',
    takeProfit: null,
    stopLoss: null,
    maxHoldSeconds: null,
  },
  account: { availableCash: dec('10000'), marketExposure: dec('0'), realizedPnlToday: dec('0') },
};

describe('RiskService', () => {
  it('allows a compliant paper probability trade and records every check', () => {
    const r = evaluateRisk(good, policy);
    expect(r.decision).toBe('ALLOW');
    expect(r.checks.every((c) => c.passed)).toBe(true);
    expect(r.policyVersion).toBe(1);
  });
  it('rejects anything other than PAPER mode', () => {
    expect(evaluateRisk({ ...good, mode: 'LIVE' }, policy).reasonCodes).toContain(
      'MODE_PAPER_ONLY',
    );
  });
  it('fails closed on missing inputs', () => {
    const r = evaluateRisk(
      {
        ...good,
        market: null,
        bookReceivedAt: null,
        dataRights: null,
        capability: null,
        evaluation: null,
        account: null,
      },
      policy,
    );
    expect(r.decision).toBe('REJECT');
    expect(r.reasonCodes).toEqual(
      expect.arrayContaining([
        'MARKET_TRADABLE',
        'QUOTE_FRESH',
        'DATA_RIGHTS',
        'ORDER_CAPABILITY',
        'EVALUATION',
        'CAPITAL_AVAILABLE',
      ]),
    );
  });
  it('rejects stale quotes, non-ALLOW rights, wide spreads and thin depth', () => {
    const r = evaluateRisk(
      {
        ...good,
        bookReceivedAt: new Date(now.getTime() - 60_000),
        dataRights: {
          outcome: 'REVIEW_REQUIRED',
          reasonCodes: ['RIGHTS_UNKNOWN'],
          policyId: null,
          policyVersion: null,
        },
        evaluation: { ...good.evaluation!, spread: dec('0.10'), expectedFillQuantity: dec('10') },
      },
      policy,
    );
    expect(r.reasonCodes).toEqual(
      expect.arrayContaining([
        'QUOTE_FRESH',
        'DATA_RIGHTS',
        'SPREAD_WITHIN_LIMIT',
        'DEPTH_SUFFICIENT',
      ]),
    );
  });
  it('rejects negative or sub-floor edge, and limit breaches', () => {
    const r = evaluateRisk(
      {
        ...good,
        evaluation: {
          ...good.evaluation!,
          netEvPerFilledUnit: dec('0.005'),
          expectedCost: dec('600'),
          maxLoss: dec('600'),
        },
        account: {
          availableCash: dec('100'),
          marketExposure: dec('500'),
          realizedPnlToday: dec('-250'),
        },
      },
      policy,
    );
    expect(r.reasonCodes).toEqual(
      expect.arrayContaining([
        'NET_EDGE_ABOVE_FLOOR',
        'POSITION_NOTIONAL_LIMIT',
        'MAX_LOSS_LIMIT',
        'CAPITAL_AVAILABLE',
        'MARKET_EXPOSURE_LIMIT',
        'DAILY_LOSS_LIMIT',
      ]),
    );
  });
  it('requires an exit plan', () => {
    expect(
      evaluateRisk({ ...good, exitPlan: { ...good.exitPlan, thesisInvalidation: ' ' } }, policy)
        .reasonCodes,
    ).toContain('EXIT_PLAN_DEFINED');
  });
  it('keeps scalp entries OFF by default (DEC-012) and enforces hold and resolution buffer', () => {
    const scalp: RiskInput = {
      ...good,
      engine: 'SCALP',
      evaluation: { ...good.evaluation!, netEvPerFilledUnit: null },
      exitPlan: {
        thesisInvalidation: null,
        takeProfit: dec('0.5'),
        stopLoss: dec('0.3'),
        maxHoldSeconds: 600,
        protection: {
          bestBid: dec('0.4'),
          minStopDistance: dec('0.01'),
          exitDepthRatio: null,
        },
      },
    };
    expect(evaluateRisk(scalp, policy).reasonCodes).toEqual(['SCALP_ENTRIES_ENABLED']);
    const enabled = { ...policy, scalpEntriesEnabled: true };
    expect(evaluateRisk(scalp, enabled).decision).toBe('ALLOW');
    const nearClose = {
      ...scalp,
      market: { ...scalp.market!, closeTime: new Date(now.getTime() + 1800_000) },
    };
    expect(evaluateRisk(nearClose, enabled).reasonCodes).toContain('PRE_RESOLUTION_BUFFER');
    expect(
      evaluateRisk({ ...scalp, exitPlan: { ...scalp.exitPlan, maxHoldSeconds: 7200 } }, enabled)
        .reasonCodes,
    ).toContain('MAX_HOLD_WITHIN_LIMIT');
  });
});

describe('every entry gate fails closed on its own (Build 4 G: each mutant survived before)', () => {
  // One input at a time is made unsafe; everything else stays compliant, so exactly that check must fail.
  const only = (input: RiskInput, code: string, p = policy) => {
    const r = evaluateRisk(input, p);
    expect(r.decision).not.toBe('ALLOW');
    expect(r.reasonCodes).toEqual([code]);
  };
  it('a market that is not OPEN is rejected', () => {
    for (const status of ['HALTED', 'CLOSED', 'RESOLVED'] as const)
      only({ ...good, market: { ...good.market!, status } }, 'MARKET_TRADABLE');
  });
  it('an unsupported instrument family is rejected, never coerced onto a binary contract', () => {
    only(
      { ...good, market: { ...good.market!, instrumentFamily: 'SCALAR' as never } },
      'INSTRUMENT_SUPPORTED',
    );
  });
  it('a market at or past its close time is rejected', () => {
    only({ ...good, market: { ...good.market!, closeTime: now } }, 'MARKET_NOT_PAST_CLOSE');
  });
  it('an order that violates the venue capability profile is rejected', () => {
    only({ ...good, capability: { ok: false, violations: ['TICK_SIZE'] } }, 'ORDER_CAPABILITY');
  });
  it('a scalp entry needs take-profit, stop-loss and max hold even when scalp entries are enabled', () => {
    const scalp: RiskInput = {
      ...good,
      engine: 'SCALP',
      evaluation: { ...good.evaluation!, netEvPerFilledUnit: null },
      exitPlan: {
        thesisInvalidation: null,
        takeProfit: dec('0.5'),
        stopLoss: null,
        maxHoldSeconds: 600,
      },
    };
    only(scalp, 'EXIT_PLAN_DEFINED', { ...policy, scalpEntriesEnabled: true });
  });
});

describe('every exit gate fails closed on its own (Build 4 G)', () => {
  const base = {
    mode: 'PAPER',
    now,
    marketStatus: 'OPEN' as const,
    bookReceivedAt: now,
    dataRights: { outcome: 'ALLOW' as const, reasonCodes: [], policyId: 'x', policyVersion: '1' },
    capability: { ok: true, violations: [] as string[] },
    feeScheduleKnown: true,
    positionQuantity: dec('100'),
    exitQuantity: dec('50'),
  };
  const only = async (over: Record<string, unknown>, code: string) => {
    const { evaluateExitRisk } = await import('../src');
    const r = evaluateExitRisk({ ...base, ...over } as typeof base, policy);
    expect(r.decision).not.toBe('ALLOW');
    expect(r.reasonCodes).toEqual([code]);
  };
  it('a non-PAPER exit is rejected', () => only({ mode: 'LIVE' }, 'MODE_PAPER_ONLY'));
  it('a stale (present but old) quote is rejected', () =>
    only({ bookReceivedAt: new Date(now.getTime() - 3_600_000) }, 'QUOTE_FRESH'));
  it('a capability violation is rejected', () =>
    only({ capability: { ok: false, violations: ['MIN_SIZE'] } }, 'ORDER_CAPABILITY'));
});

describe('unknown fees fail closed (Build 4 G)', () => {
  it('an entry with an unknown fee schedule is rejected, never priced as zero-fee', () => {
    const r = evaluateRisk({ ...good, feeScheduleKnown: false }, policy);
    expect(r.decision).not.toBe('ALLOW');
    expect(r.reasonCodes).toContain('FEE_SCHEDULE_KNOWN');
  });
});

describe('evaluateExitRisk', () => {
  const base = {
    mode: 'PAPER',
    now,
    marketStatus: 'OPEN' as const,
    bookReceivedAt: now,
    dataRights: { outcome: 'ALLOW' as const, reasonCodes: [], policyId: 'x', policyVersion: '1' },
    capability: { ok: true, violations: [] },
    feeScheduleKnown: true,
    positionQuantity: dec('100'),
    exitQuantity: dec('100'),
  };
  it('allows a valid full exit without entry-only limits', async () => {
    const { evaluateExitRisk } = await import('../src');
    expect(evaluateExitRisk(base, policy).decision).toBe('ALLOW');
  });
  it('rejects over-sized, halted, stale or unpermitted exits', async () => {
    const { evaluateExitRisk } = await import('../src');
    const r = evaluateExitRisk(
      {
        ...base,
        exitQuantity: dec('101'),
        marketStatus: 'HALTED',
        bookReceivedAt: null,
        dataRights: null,
        feeScheduleKnown: false,
      },
      policy,
    );
    expect(r.reasonCodes).toEqual(
      expect.arrayContaining([
        'POSITION_SUFFICIENT',
        'MARKET_TRADABLE',
        'QUOTE_FRESH',
        'DATA_RIGHTS',
        'FEE_SCHEDULE_KNOWN',
      ]),
    );
  });
});
