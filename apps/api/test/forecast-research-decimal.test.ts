import { describe, expect, it } from 'vitest';
import { Decimal } from '@synodos/domain';
import {
  evaluateForecastResearch,
  forecastResearchFingerprint,
  type ForecastResearchSample,
} from '../src/intel/forecastResearch';

/**
 * The scores of forecast research with decimals. The formulas are those of build 11; every expected value here
 * is calculated by hand or with whole numbers, never with the code under test.
 */
type Row = [probability: number, outcome: boolean];

function samples(rows: Row[], target: ForecastResearchSample['target'] = 'UPSIDE') {
  return rows.map(([probability, outcome], i): ForecastResearchSample => ({
    sampleId: `${target}-${i}`,
    assetId: `asset-${i}`,
    eventClusterId: `cluster-${i}`,
    sourceId: 'market-source-a',
    sourcePolicyVersion: 'policy-v1',
    dataClass: 'VENUE_API',
    target,
    probability,
    outcome,
    trainingCutoffAt: '2026-01-01T00:00:00.000Z',
    issuedAt: '2026-01-02T00:00:00.000Z',
    targetWindowStart: '2026-01-02T00:00:00.000Z',
    targetWindowEnd: '2026-01-03T00:00:00.000Z',
    labelAvailableAt: '2026-01-04T00:00:00.000Z',
  }));
}
const input = (list: ForecastResearchSample[]) => ({
  modelVersion: 'research-model-v1',
  methodologyVersion: 'oos-calibration-v1',
  samples: list,
});
const evaluate = (rows: Row[]) => evaluateForecastResearch(input(samples(rows))).targets[0]!;
const times = (n: number, row: Row): Row[] => Array.from({ length: n }, () => row);

describe('forecast research with decimals', () => {
  it('Brier score and calibration error are the exact fractions, not what floating point adds up to', () => {
    // 0.1 and 0.7 are no binary numbers: with floating point the sums end in ...0000000000000x.
    const t = evaluate([...times(3, [0.1, false]), ...times(7, [0.7, true])]);
    expect(t.exact.brierScore).toBe('0.066'); // (3 · 0.01 + 7 · 0.09) / 10
    expect(t.exact.expectedCalibrationError).toBe('0.24'); // 0.3 · 0.1 + 0.7 · 0.3
    expect(t.exact.brierSkillScore).toBe('0.685714285714'); // 1 − 0.066 / 0.21
    expect(t.calibrationBins[1]!.exact).toEqual({
      meanPredictedProbability: '0.1',
      observedFrequency: '0',
    });
    expect(t.calibrationBins[7]!.exact).toEqual({
      meanPredictedProbability: '0.7',
      observedFrequency: '1',
    });
  });

  it('a bin starts at its lower limit and ends before the upper one; 1 belongs to the last', () => {
    const edges = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    const bins = evaluate(edges.map((p) => [p, true])).calibrationBins;
    expect(bins.map((b) => b.count)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 2]);
    expect(bins.map((b) => [b.lower, b.upper])).toEqual(
      edges.slice(0, 10).map((lower, i) => [lower, edges[i + 1]]),
    );
    // The nearest numbers on both sides of a limit, and a sum that is a little more than 0.3.
    const near = evaluate([
      [0.29999999999999993, true],
      [0.1 + 0.2, true],
      [0.9999999999999999, true],
      [Number.MIN_VALUE, false],
    ]).calibrationBins;
    expect(near.flatMap((b, i) => (b.count ? [[i, b.count]] : []))).toEqual([
      [0, 1],
      [2, 1],
      [3, 1],
      [9, 1],
    ]);
  });

  it('every probability is in the bin in which it was before, at and around every limit', () => {
    const ps: number[] = [];
    for (let i = 0; i <= 1000; i += 1) ps.push(i / 1000);
    for (let i = 1; i < 10; i += 1)
      ps.push(i / 10 - Number.EPSILON / 8, i / 10 + Number.EPSILON, i * 0.1);
    const before = Array.from(
      { length: 10 },
      (_, i) => ps.filter((p) => p >= i / 10 && (i === 9 ? p <= 1 : p < (i + 1) / 10)).length,
    );
    expect(evaluate(ps.map((p) => [p, true])).calibrationBins.map((b) => b.count)).toEqual(before);
  });

  it('log loss: certain and wrong counts as 1e-15 away, tiny probabilities do not become 0', () => {
    const logLoss = (rows: Row[]) => evaluate(rows).exact.logLoss;
    expect(logLoss([[0, true]])).toBe('34.538776394911'); // −ln(1e−15) = 15 · ln 10
    expect(logLoss([[1, false]])).toBe('34.538776394911'); // with floating point 1 − (1 − 1e−15) is 1.11e−15
    expect(logLoss([[Number.MIN_VALUE, true]])).toBe('34.538776394911');
    expect(logLoss([[1e-10, true]])).toBe('23.02585092994'); // 10 · ln 10
    expect(logLoss([[0, false]])).toBe('0'); // 1e−15 rounds to 0
    expect(logLoss([[0.5, true]])).toBe('0.69314718056'); // ln 2
  });

  it('log loss of many samples: the mean of the logarithms, also when their product is tiny', () => {
    const rows: Row[] = [...times(2000, [0, true]), ...times(2000, [0.5, true])];
    const mean = new Decimal(10).ln().times(15).plus(new Decimal(2).ln()).div(2);
    expect(evaluate(rows).exact.logLoss).toBe(mean.toDecimalPlaces(12, 6).toString());
  });

  it('the order of the samples changes no digit of any score', () => {
    const rows: Row[] = Array.from({ length: 997 }, (_, i) => [
      ((i * 7919) % 9973) / 9973,
      (i * 31) % 7 < 3,
    ]);
    const all = evaluateForecastResearch(input(samples(rows)));
    const turned = evaluateForecastResearch(input(samples(rows).reverse()));
    expect(turned).toEqual(all);
    const sorted = evaluateForecastResearch(
      input(samples(rows).sort((a, b) => a.probability - b.probability)),
    );
    expect(sorted).toEqual(all);
    expect(evaluateForecastResearch(input(samples(rows)))).toEqual(all); // and again
  });

  it('ROC AUC: ties count one half, whatever their order and at the ends', () => {
    const auc = (rows: Row[]) => evaluate(rows).exact.rocAuc;
    const mixed: Row[] = [
      [0.2, false],
      [0.4, true],
      [0.4, false],
      [0.4, false],
      [0.9, true],
    ];
    // Pairs of a positive and a negative one: 0.4 beats 0.2 and ties twice (2), 0.9 beats all three (3): 5/6.
    expect(auc(mixed)).toBe('0.833333333333');
    expect(auc([...mixed].reverse())).toBe('0.833333333333');
    expect(auc([...times(3, [0.5, true]), ...times(5, [0.5, false])])).toBe('0.5');
    expect(
      auc([
        [0.1, true],
        [0.9, false],
      ]),
    ).toBe('0');
    expect(auc(times(4, [0.5, true]))).toBeNull(); // no negative one: not defined
    // Different numbers are no tie, however near they are.
    expect(
      auc([
        [0.1 + 0.2, true],
        [0.3, false],
      ]),
    ).toBe('1');
  });

  it('a forecast that only repeats the base rate has a skill of exactly 0 and is not eligible', () => {
    // With floating point the skill was 2.2e−16 here, more than 0, and the model passed the review gate.
    const rows: Row[] = [...times(30, [0.3, true]), ...times(70, [0.3, false])];
    const t = evaluate(rows);
    expect(t.exact).toMatchObject({
      brierScore: '0.21',
      brierSkillScore: '0',
      expectedCalibrationError: '0',
      rocAuc: '0.5',
    });
    expect(t.reviewStatus).toBe('CALIBRATION_NOT_ACCEPTABLE');
  });

  it('the limit of the calibration error keeps its place: 0.05 passes, a little more does not', () => {
    const at = (p: number) => evaluate([...times(50, [p, true]), ...times(50, [0, false])]);
    expect(at(0.9)).toMatchObject({
      exact: { expectedCalibrationError: '0.05' },
      reviewStatus: 'REVIEW_ELIGIBLE_NOT_RELEASED',
    });
    expect(at(0.899999999)).toMatchObject({
      exact: { expectedCalibrationError: '0.0500000005' },
      reviewStatus: 'CALIBRATION_NOT_ACCEPTABLE',
    });
  });

  it('the JSON keeps its numbers, which are those of the decimal strings', () => {
    const t = JSON.parse(
      JSON.stringify(evaluate([...times(3, [0.1, false]), ...times(6, [0.7, true])])),
    ) as ReturnType<typeof evaluate>;
    for (const metric of [
      'brierScore',
      'logLoss',
      'expectedCalibrationError',
      'brierSkillScore',
      'rocAuc',
    ] as const) {
      expect(typeof t[metric]).toBe('number');
      expect(t.exact[metric]).toMatch(/^-?\d+(\.\d{1,12})?$/u); // never an exponent, never more than the column
      expect(String(t[metric])).toBe(t.exact[metric]);
    }
    const none = evaluateForecastResearch(input(samples([[0.5, true]]))).targets[1]!;
    expect(none).toMatchObject({ sampleCount: 0, brierScore: null, logLoss: null, rocAuc: null });
    expect(Object.values(none.exact)).toEqual([null, null, null, null, null]);
    expect(none.calibrationBins.every((b) => b.exact!.observedFrequency === null)).toBe(true);
  });

  it('refuses what is no probability, instead of clamping it', () => {
    for (const bad of [
      -1e-300,
      1.0000000000000002,
      NaN,
      Infinity,
      -Infinity,
      '0.5',
      null,
      undefined,
    ])
      expect(() => evaluate([[bad as number, true]]), String(bad)).toThrow();
    expect(() => evaluate([[0.5, 1 as unknown as boolean]])).toThrow();
    expect(evaluate([[-0, false]]).exact.brierScore).toBe('0');
  });

  it('the same evaluation keeps the fingerprint it had before, so stored runs are found again', () => {
    expect(
      forecastResearchFingerprint(
        input(
          samples([
            [0.1, true],
            [0.7, false],
          ]),
        ),
        [{ sourceId: 'market-source-a', version: 'policy-v1', dataClass: 'VENUE_API' }],
      ),
    ).toBe('13e53e17de7a354469c3932b5e89aa54f38994615d4082ab6047b12656aec87d');
  });
});
