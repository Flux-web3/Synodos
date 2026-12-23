import { describe, expect, it } from 'vitest';
import { matchEventStudyControls, type ControlCandidate } from '../src/intel/eventStudyResearch';

const treated: ControlCandidate = {
  instrumentId: 'T',
  assetId: 'asset-t',
  exchange: 'X',
  kind: 'SPOT',
  quoteUnit: 'USDT',
  preRealizedVol: '0.02',
  preQuoteTurnover: '1000000',
  postReturn: '0.08',
  overlappingEvent: false,
};

const controls: ControlCandidate[] = Array.from({ length: 24 }, (_, index) => ({
  instrumentId: 'C' + index,
  assetId: 'asset-' + index,
  exchange: 'X',
  kind: 'SPOT',
  quoteUnit: 'USDT',
  preRealizedVol: `0.020${index % 4}`,
  preQuoteTurnover: String(1_000_000 + (index % 5) * 1_000),
  postReturn: `${index < 12 ? '-' : ''}0.0${String(Math.abs(index - 12)).padStart(2, '0')}`,
  overlappingEvent: false,
}));

describe('matched event-study controls', () => {
  it('matches comparable controls and reports median-adjusted return', () => {
    const result = matchEventStudyControls({ treated, candidates: controls });
    expect(result.status).toBe('MATCHED');
    expect(result.controlInstrumentIds).toHaveLength(24);
    expect(result.abnormalReturn).toBe('0.0805');
  });

  it('excludes same-asset and overlapping-event controls', () => {
    const result = matchEventStudyControls({
      treated,
      candidates: [
        ...controls,
        { ...controls[0]!, instrumentId: 'same', assetId: treated.assetId },
        { ...controls[1]!, instrumentId: 'overlap', overlappingEvent: true },
      ],
    });
    expect(result.controlInstrumentIds).not.toContain('same');
    expect(result.controlInstrumentIds).not.toContain('overlap');
  });

  it('abstains below the minimum independent control count', () => {
    const result = matchEventStudyControls({ treated, candidates: controls.slice(0, 5) });
    expect(result.status).toBe('INSUFFICIENT_CONTROLS');
    expect(result.abnormalReturn).toBeNull();
  });

  it('does not compare across venue, kind or quote unit', () => {
    const result = matchEventStudyControls({
      treated,
      candidates: controls.map((candidate) => ({ ...candidate, exchange: 'OTHER' })),
    });
    expect(result.status).toBe('NO_COMPARABLE_CONTROLS');
  });

  it('counts only one control per independent underlying asset', () => {
    const duplicateAssets = controls.concat(
      controls.map((candidate) => ({
        ...candidate,
        instrumentId: candidate.instrumentId + '-duplicate',
      })),
    );
    const result = matchEventStudyControls({ treated, candidates: duplicateAssets });
    expect(result.controlInstrumentIds).toHaveLength(24);
  });
});
