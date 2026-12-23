import { describe, expect, it } from 'vitest';
import {
  calculateEventStudy,
  EventStudyInputError,
  type EventStudyBar,
} from '../src/intel/eventStudy';

function bars(start: number, closes: number[]): EventStudyBar[] {
  return closes.map((close, index) => ({
    observedAt: new Date(start + index * 300_000).toISOString(),
    open: String(close),
    high: String(close * 1.01),
    low: String(close * 0.99),
    close: String(close),
    quoteTurnover: '1000',
  }));
}

describe('deterministic event study', () => {
  const start = Date.parse('2026-01-01T00:00:00.000Z');

  it('calculates returns, turnover and excursions from the correct baselines', () => {
    const result = calculateEventStudy({
      bars: bars(start, [100, 101, 102, 103, 104, 105, 106]),
      anchorAt: new Date(start + 900_000).toISOString(),
      timeframeSec: 300,
      preBars: 4,
      postBars: 3,
    });

    expect(result.qualityStatus).toBe('VALID');
    expect(result.preReturn).toBeCloseTo(0.03, 10);
    expect(result.postReturn).toBeCloseTo(106 / 103 - 1, 10);
    expect(result.turnoverRatio).toBe(0.75);
    expect(result.maxFavourableExcursion).toBeGreaterThan(0.03);
    expect(result.maxAdverseExcursion).toBeLessThan(0);
  });

  it('excludes a candle that straddles an intra-candle event anchor', () => {
    const result = calculateEventStudy({
      bars: bars(start, [100, 101, 102, 103, 104, 105, 106, 107]),
      anchorAt: new Date(start + 7 * 60_000).toISOString(),
      timeframeSec: 300,
      preBars: 2,
      postBars: 2,
    });

    expect(result.qualityStatus).toBe('VALID');
    expect(result.preBarCount).toBe(2);
    expect(result.postBarCount).toBe(2);
    expect(result.preBarCount).toBe(2);
    expect(result.postBarCount).toBe(2);
    expect(result.postReturn).toBeCloseTo(104 / 101 - 1, 10);
  });

  it('abstains on insufficient bars and does not expose partial metrics', () => {
    const result = calculateEventStudy({
      bars: bars(start, [100, 101, 102]),
      anchorAt: new Date(start + 300_000).toISOString(),
      timeframeSec: 300,
      preBars: 3,
      postBars: 3,
    });

    expect(result.qualityStatus).toBe('INSUFFICIENT');
    expect(result.postReturn).toBeNull();
    expect(result.preReturn).toBeNull();
    expect(result.postQuoteTurnover).toBeNull();
  });

  it('flags gaps instead of filling them or exposing partial returns', () => {
    const input = bars(start, [100, 101, 102, 103, 104, 105, 106]);
    input.splice(2, 1);
    const result = calculateEventStudy({
      bars: input,
      anchorAt: new Date(start + 900_000).toISOString(),
      timeframeSec: 300,
      preBars: 2,
      postBars: 3,
    });

    expect(result.qualityStatus).toBe('GAP');
    expect(result.reasonCodes).toContain('NON_CONTIGUOUS_BARS');
    expect(result.postReturn).toBeNull();
  });

  it('rejects invalid OHLCV and timeframe', () => {
    expect(() =>
      calculateEventStudy({
        bars: bars(start, [100, 101, 102]),
        anchorAt: new Date(start).toISOString(),
        timeframeSec: 0,
        preBars: 2,
        postBars: 2,
      }),
    ).toThrow(EventStudyInputError);
  });
});
