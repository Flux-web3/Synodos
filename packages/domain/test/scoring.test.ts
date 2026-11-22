import { describe, expect, it } from 'vitest';
import {
  dec,
  scoreBySegment,
  scoreForecasts,
  toDecimalString,
  type ScorableForecast,
} from '../src';

const f = (p: string, outcome: ScorableForecast['outcome']): ScorableForecast => ({
  probabilityYes: dec(p),
  outcome,
});

// Hand-computed reference set: p = 0.8 YES, 0.3 NO, 0.6 NO, 0.9 YES.
const sample = [f('0.8', 'YES'), f('0.3', 'NO'), f('0.6', 'NO'), f('0.9', 'YES')];

describe('forecast scoring (SYN-24)', () => {
  it('computes Brier exactly: (0.04 + 0.09 + 0.36 + 0.01) / 4 = 0.125', () => {
    const s = scoreForecasts(sample);
    expect(toDecimalString(s.brier!)).toBe('0.125');
    expect(s.scored).toBe(4);
  });

  it('computes log loss = −mean(ln 0.8 + ln 0.7 + ln 0.4 + ln 0.9) ≈ 0.4003674357', () => {
    const s = scoreForecasts(sample);
    expect(s.logLoss!.toDecimalPlaces(10).toFixed()).toBe('0.4003674357');
  });

  it('compares against the base-rate baseline: rate 0.5, climatology 0.25, skill 0.5', () => {
    const s = scoreForecasts(sample);
    expect(toDecimalString(s.baseRate!)).toBe('0.5');
    expect(toDecimalString(s.climatologyBrier!)).toBe('0.25');
    expect(toDecimalString(s.brierSkillScore!)).toBe('0.5');
  });

  it('builds a reliability table by probability bucket, with the top bucket including 1', () => {
    const s = scoreForecasts([...sample, f('1', 'YES'), f('0', 'NO'), f('0.85', 'NO')]);
    const byLower = Object.fromEntries(
      s.reliability.map((b) => [toDecimalString(b.lowerBound), b] as const),
    );
    expect(s.reliability).toHaveLength(10);
    expect(byLower['0.8']!.count).toBe(2); // 0.8 and 0.85
    expect(toDecimalString(byLower['0.8']!.meanForecast!)).toBe('0.825');
    expect(toDecimalString(byLower['0.8']!.observedFrequency!)).toBe('0.5');
    expect(byLower['0.9']!.count).toBe(2); // 0.9 and 1
    expect(byLower['0']!.count).toBe(1);
    expect(byLower['0.1']!.meanForecast).toBeNull();
    expect(byLower['0.1']!.observedFrequency).toBeNull();
    expect(s.reliability.every((b) => b.smallSample)).toBe(true);
  });

  it('flags small samples and clears the flag at the threshold', () => {
    expect(scoreForecasts(sample).smallSample).toBe(true);
    expect(scoreForecasts(sample, { minSampleSize: 4 }).smallSample).toBe(false);
  });

  it('excludes VOID resolutions from every metric and reports how many', () => {
    const s = scoreForecasts([...sample, f('0.99', 'VOID')]);
    expect(s.excludedVoid).toBe(1);
    expect(s.scored).toBe(4);
    expect(toDecimalString(s.brier!)).toBe('0.125');
  });

  it('clamps certain-but-wrong forecasts for log loss instead of returning infinity', () => {
    const s = scoreForecasts([f('1', 'NO')]);
    expect(toDecimalString(s.brier!)).toBe('1');
    expect(s.logLoss!.toDecimalPlaces(6).toFixed()).toBe('13.815511'); // −ln(1e-6)
    expect(s.logLoss!.isFinite()).toBe(true);
  });

  it('returns null metrics (not zero) when nothing is scorable', () => {
    const s = scoreForecasts([f('0.4', 'VOID')]);
    expect(s.scored).toBe(0);
    expect(s.brier).toBeNull();
    expect(s.logLoss).toBeNull();
    expect(s.brierSkillScore).toBeNull();
    expect(s.smallSample).toBe(true);
  });

  it('reports no skill score when the baseline is degenerate (all outcomes identical)', () => {
    const s = scoreForecasts([f('0.7', 'YES'), f('0.9', 'YES')]);
    expect(toDecimalString(s.climatologyBrier!)).toBe('0');
    expect(s.brierSkillScore).toBeNull();
  });

  it('rejects invalid probabilities, NaN and unknown outcomes (fail closed)', () => {
    expect(() => scoreForecasts([f('1.01', 'YES')])).toThrow(RangeError);
    expect(() =>
      scoreForecasts([{ probabilityYes: dec('0.5').minus('1'), outcome: 'NO' }]),
    ).toThrow(RangeError);
    const nan = { probabilityYes: dec('0').dividedBy(0), outcome: 'NO' } as ScorableForecast;
    expect(() => scoreForecasts([nan])).toThrow(RangeError);
    expect(() =>
      scoreForecasts([{ probabilityYes: dec('0.5'), outcome: 'MAYBE' } as never]),
    ).toThrow(RangeError);
    expect(() => scoreForecasts(sample, { bucketCount: 0 })).toThrow(RangeError);
  });

  it('segments deterministically (e.g. by model version) with per-segment sample sizes', () => {
    const tagged = [
      { ...f('0.8', 'YES'), model: 'v2' },
      { ...f('0.6', 'NO'), model: 'v1' },
      { ...f('0.3', 'NO'), model: 'v2' },
    ];
    const r = scoreBySegment(tagged, (x) => x.model);
    expect(r.map((x) => x.segment)).toEqual(['v1', 'v2']);
    expect(r[0]!.score.scored).toBe(1);
    expect(toDecimalString(r[0]!.score.brier!)).toBe('0.36');
    expect(toDecimalString(r[1]!.score.brier!)).toBe('0.065'); // (0.04 + 0.09) / 2
  });
});
