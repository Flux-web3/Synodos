import { describe, expect, it } from 'vitest';
import {
  evaluateForecastResearch,
  ForecastResearchError,
  type ForecastResearchSample,
} from '../src/intel/forecastResearch';

function makeSamples(
  target: ForecastResearchSample['target'],
  dataClass: ForecastResearchSample['dataClass'] = 'VENUE_API',
  count = 100,
): ForecastResearchSample[] {
  return Array.from({ length: count }, (_, index) => {
    const outcome = index % 2 === 0;
    return {
      sampleId: target + '-sample-' + index,
      assetId: target + '-asset-' + index,
      eventClusterId: 'event-cluster-' + (index % 30),
      sourceId: 'market-source-a',
      sourcePolicyVersion: 'policy-v1',
      dataClass,
      target,
      probability: outcome ? 0.98 : 0.02,
      outcome,
      trainingCutoffAt: '2026-01-01T00:00:00.000Z',
      issuedAt: '2026-01-02T00:00:00.000Z',
      targetWindowStart: '2026-01-02T00:00:00.000Z',
      targetWindowEnd: '2026-01-03T00:00:00.000Z',
      labelAvailableAt: '2026-01-04T00:00:00.000Z',
    };
  });
}

describe('out-of-sample forecast research evaluation', () => {
  it('evaluates all three targets independently and never releases forecasts', () => {
    const result = evaluateForecastResearch({
      modelVersion: 'research-model-v1',
      methodologyVersion: 'oos-calibration-v1',
      samples: [
        ...makeSamples('UPSIDE'),
        ...makeSamples('DOWNSIDE'),
        ...makeSamples('VOLATILITY_EXPANSION'),
      ],
    });
    expect(result.releaseStatus).toBe('NOT_RELEASED');
    expect(result.targets).toHaveLength(3);
    for (const target of result.targets) {
      expect(target.sampleCount).toBe(100);
      expect(target.positives).toBe(50);
      expect(target.negatives).toBe(50);
      expect(target.independentEventClusters).toBe(30);
      expect(target.reviewStatus).toBe('REVIEW_ELIGIBLE_NOT_RELEASED');
      expect(target.brierScore).toBeCloseTo(0.0004, 10);
      expect(target.rocAuc).toBe(1);
    }
  });

  it('keeps synthetic-only evaluations ineligible even when the metrics look good', () => {
    const result = evaluateForecastResearch({
      modelVersion: 'synthetic-model',
      methodologyVersion: 'oos-calibration-v1',
      samples: makeSamples('UPSIDE', 'SYNTHETIC'),
    });
    expect(result.targets[0]?.reviewStatus).toBe('SYNTHETIC_ONLY_NOT_ELIGIBLE');
    expect(result.releaseStatus).toBe('NOT_RELEASED');
  });

  it('abstains below sample and independent-cluster thresholds', () => {
    const result = evaluateForecastResearch({
      modelVersion: 'small-model',
      methodologyVersion: 'oos-calibration-v1',
      samples: makeSamples('DOWNSIDE', 'VENUE_API', 40).map((sample) => ({
        ...sample,
        eventClusterId: 'one-event',
      })),
    });
    expect(result.targets[1]?.reviewStatus).toBe('INSUFFICIENT_OUT_OF_SAMPLE_DATA');
    expect(result.targets[1]?.brierScore).not.toBeNull();
  });

  it('rejects in-sample leakage and overlapping holdout windows', () => {
    const base = makeSamples('UPSIDE', 'VENUE_API', 2);
    expect(() =>
      evaluateForecastResearch({
        modelVersion: 'leaky-model',
        methodologyVersion: 'oos-calibration-v1',
        samples: [
          {
            ...base[0]!,
            trainingCutoffAt: '2026-01-03T00:00:00.000Z',
          },
        ],
      }),
    ).toThrow(ForecastResearchError);

    expect(() =>
      evaluateForecastResearch({
        modelVersion: 'overlap-model',
        methodologyVersion: 'oos-calibration-v1',
        samples: [
          { ...base[0]!, sampleId: 'one', assetId: 'same-asset' },
          {
            ...base[1]!,
            sampleId: 'two',
            assetId: 'same-asset',
            targetWindowStart: '2026-01-02T12:00:00.000Z',
          },
        ],
      }),
    ).toThrow(ForecastResearchError);
  });

  it('uses ten bounded calibration bins and stable log loss at probabilities 0 and 1', () => {
    const result = evaluateForecastResearch({
      modelVersion: 'edge-model',
      methodologyVersion: 'oos-calibration-v1',
      samples: makeSamples('VOLATILITY_EXPANSION').map((sample, index) => ({
        ...sample,
        probability: index % 2 === 0 ? 0 : 1,
      })),
    });
    expect(result.targets[2]?.calibrationBins).toHaveLength(10);
    expect(result.targets[2]?.logLoss).toBeGreaterThan(0);
    expect(result.releaseStatus).toBe('NOT_RELEASED');
  });
});
