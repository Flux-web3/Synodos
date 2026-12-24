import { describe, expect, it } from 'vitest';
import { calculateEventStudy, EventStudyInputError } from '../src/intel/eventStudy';
import { matchEventStudyControls, type ControlCandidate } from '../src/intel/eventStudyResearch';

/** The arithmetic of event studies where binary numbers give another result than decimals. */
const START = Date.parse('2026-01-01T00:00:00Z');
const at = (i: number) => new Date(START + i * 300_000).toISOString();
type Bar = Parameters<typeof calculateEventStudy>[0]['bars'][number];
const bar = (i: number, close: string, more: Partial<Bar> = {}): Bar => ({
  observedAt: at(i),
  open: close,
  high: close,
  low: close,
  close,
  quoteTurnover: '1',
  ...more,
});
/** `pre` bars up to the event, then the others. */
const study = (bars: Bar[], pre: number) =>
  calculateEventStudy({
    bars,
    anchorAt: bars[pre - 1]!.observedAt,
    timeframeSec: 300,
    preBars: pre,
    postBars: bars.length - pre,
  });
const flat = (turnover: string[], pre: number) =>
  study(
    turnover.map((quoteTurnover, i) => bar(i, '1', { quoteTurnover })),
    pre,
  );

describe('event studies calculate with decimals', () => {
  it('adds and subtracts often without drift', () => {
    expect(
      Array(500)
        .fill(0.1)
        .reduce((a, b) => a + b, 0),
    ).not.toBe(50); // the reason for this test
    const r = flat(Array(1000).fill('0.1'), 500);
    expect(r.exact).toMatchObject({
      preQuoteTurnover: '50',
      postQuoteTurnover: '50',
      turnoverRatio: '1',
    });
    expect([r.preQuoteTurnover, r.turnoverRatio]).toEqual([50, 1]);
    // 1.1 - 1 is 0.10000000000000009 in binary.
    const up = study(
      ['1', '1', '1.1', '1.1'].map((c, i) => bar(i, c)),
      2,
    );
    expect([up.exact.postReturn, up.postReturn]).toEqual(['0.1', 0.1]);
  });

  it('keeps every digit of a large turnover, and of a small amount added to it', () => {
    const r = flat(['12345678901234567890.0123456789', '0.0000000001', '1', '1'], 2);
    expect(r.exact.preQuoteTurnover).toBe('12345678901234567890.012345679');
  });

  it('divides and rounds half to even at the scale of the column', () => {
    expect(flat(['1', '2', '1', '0'], 2).exact.turnoverRatio).toBe('0.333333333333');
    expect(flat(['1', '2', '1', '1'], 2).exact.turnoverRatio).toBe('0.666666666667');
    const ratio = (post: string) => flat(['1', '1', post, '0'], 2).exact.turnoverRatio;
    // Halves of the 12th place: 0.0000000000005 → 0, 0.0000000000015 → …2, 0.0000000000025 → …2
    expect(['0.000000000001', '0.000000000003', '0.000000000005'].map(ratio)).toEqual([
      '0',
      '0.000000000002',
      '0.000000000002',
    ]);
    const third = study(
      ['3', '3', '4', '4'].map((c, i) => bar(i, c)),
      2,
    );
    expect([third.exact.postReturn, third.postReturn]).toEqual(['0.333333333333', 1 / 3]);
  });

  it('very small prices and changes: exact, without an exponent, and never minus zero', () => {
    const r = study(
      ['0.0000000001', '0.0000000001', '0.0000000003', '0.0000000002'].map((c, i) => bar(i, c)),
      2,
    );
    expect(r.exact).toMatchObject({
      preReturn: '0',
      postReturn: '1',
      maxFavourableExcursion: '2',
      maxAdverseExcursion: '1',
    });
    const tiny = study(
      ['1000000000', '1000000000', '1000000000', '999999999.9999999999'].map((c, i) => bar(i, c)),
      2,
    );
    expect(tiny.exact.postReturn).toBe('0'); // -1e-19 is below the scale: not '-0', not '-1e-19'
    expect(tiny.postReturn).toBe(-1e-19); // the approximate number still shows its sign
    expect(JSON.stringify(tiny.exact)).not.toMatch(/e[-+]\d|"-0"/);
  });

  it('a constant price has no volatility, and nothing is divided by it', () => {
    const r = flat(Array(6).fill('0'), 3);
    expect(r.exact).toMatchObject({
      preRealizedVol: '0',
      postRealizedVol: '0',
      realizedVolRatio: null,
      preQuoteTurnover: '0',
      turnoverRatio: null,
    });
    // Constant growth has none either; in binary a remainder of about 1e-17 is left, and a ratio of it.
    const growth = study(
      ['1', '1.1', '1.21', '1.331', '1.4641', '1.61051'].map((c, i) => bar(i, c)),
      3,
    );
    expect([growth.exact.preRealizedVol, growth.exact.postRealizedVol]).toEqual(['0', '0']);
  });

  it('compares prices exactly when it checks a candle', () => {
    const wrong = (more: Partial<Bar>) => () =>
      study([bar(0, '1', more), bar(1, '1'), bar(2, '1'), bar(3, '1')], 2);
    // As binary numbers both are 1, so the wrong candle would pass.
    expect(wrong({ high: '0.99999999999999999999', low: '0.5' })).toThrow(EventStudyInputError);
    expect(wrong({ low: '1.00000000000000000001', high: '2' })).toThrow(EventStudyInputError);
    for (const close of ['0', '-1', 'NaN', 'Infinity', '1e3', '', '0x10', '1,5'])
      expect(wrong({ close }), close).toThrow(EventStudyInputError);
    expect(wrong({ quoteTurnover: '-0.0000000001' })).toThrow(EventStudyInputError);
    expect(wrong({ close: 1 as unknown as string })).toThrow(EventStudyInputError);
  });

  it('gives the same characters in every run and for every order of the candles', () => {
    const bars = Array.from({ length: 40 }, (_, i) =>
      bar(i, `${100 + ((i * 37) % 11)}.${(i * 7919) % 1000}1`, {
        quoteTurnover: `${i}.0000000007`,
      }),
    ).map((b) => ({ ...b }));
    const first = JSON.stringify(study(bars, 20));
    for (let i = 0; i < 20; i += 1) expect(JSON.stringify(study(bars, 20))).toBe(first);
    const mixed = { bars: [...bars].reverse(), anchorAt: at(19), timeframeSec: 300 };
    expect(JSON.stringify(calculateEventStudy({ ...mixed, preBars: 20, postBars: 20 }))).toBe(
      first,
    );
  });

  it('an incomplete window has no exact numbers either', () => {
    const r = calculateEventStudy({
      bars: [bar(0, '1'), bar(1, '1')],
      anchorAt: at(0),
      timeframeSec: 300,
      preBars: 2,
      postBars: 2,
    });
    expect(r.qualityStatus).toBe('INSUFFICIENT');
    expect(new Set(Object.values(r.exact))).toEqual(new Set([null]));
  });
});

describe('matched controls: the probability at its boundaries', () => {
  const candidate = (i: number | string, postReturn: string): ControlCandidate => ({
    instrumentId: `I${i}`,
    assetId: `A${i}`,
    exchange: 'X',
    kind: 'SPOT',
    quoteUnit: 'USDT',
    preRealizedVol: '0.02',
    preQuoteTurnover: '1000000',
    postReturn,
    overlappingEvent: false,
  });
  const match = (treated: string, controls: string[]) =>
    matchEventStudyControls({
      treated: candidate('T', treated),
      candidates: controls.map((r, i) => candidate(i, r)),
    });
  const same = (n: number) => Array<string>(n).fill('0.1');

  it('is 1 when nothing is less unusual, and never 0', () => {
    expect(match('0.1', same(20)).empiricalTailProbability).toBe('1');
    expect(match('0.2', same(20)).empiricalTailProbability).toBe('0.047619047619'); // 1/21
    expect(match('0.2', same(99)).empiricalTailProbability).toBe('0.01');
    expect(match('0.2', same(150)).empiricalTailProbability).toBe('0.009900990099'); // at most 100 controls
  });

  it('counts a control that is exactly as unusual', () => {
    // Around the median 0.1 both 0.3 and -0.1 are 0.2 away. In binary 0.3 - 0.1 is smaller than 0.2 - (-0) …
    expect(0.3 - 0.1 >= 0.2).toBe(false);
    const r = match('-0.1', [...same(20), '0.3']);
    expect(r).toMatchObject({ medianControlReturn: '0.1', abnormalReturn: '-0.2' });
    expect(r.empiricalTailProbability).toBe('0.090909090909'); // (1 + 1) / 22
  });

  it('takes the middle of two values exactly, and leaves out what is not a number', () => {
    const r = match('0', [...Array<string>(10).fill('0.1'), ...Array<string>(10).fill('0.2')]);
    expect(r).toMatchObject({ medianControlReturn: '0.15', abnormalReturn: '-0.15' });
    for (const bad of ['NaN', 'Infinity', '1e-3', ''])
      expect(match('0', [...same(20), bad]).controlInstrumentIds).toHaveLength(20);
    expect(match('NaN', same(20)).status).toBe('NO_COMPARABLE_CONTROLS');
  });
});
