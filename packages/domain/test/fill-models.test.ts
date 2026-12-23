import { describe, expect, it } from 'vitest';
import {
  describeExecutionModels,
  executionModelKey,
  modelsOfKey,
  PAPER_FILL_MODEL_VERSION,
} from '../src';

const [V1, V2, V3] = ['paper-book-walk-v1', 'paper-book-walk-v2', 'paper-book-walk-v3'];

describe('the execution model behind a result', () => {
  it('a trade filled by several versions has a key of its own, whatever their order', () => {
    expect(executionModelKey([V3!, V1!, V3!])).toBe(`${V1} + ${V3}`);
    expect(executionModelKey([V1!, V3!])).toBe(`${V1} + ${V3}`);
    expect(modelsOfKey(`${V1} + ${V3}`)).toEqual([V1, V3]);
    expect([executionModelKey([]), modelsOfKey(null)]).toEqual([null, []]);
  });

  it('only the current version, or nothing at all, is comparable', () => {
    expect(PAPER_FILL_MODEL_VERSION).toBe(V3);
    for (const keys of [[], [V3!], [V3!, V3!]])
      expect(describeExecutionModels(keys)).toEqual({
        current: V3,
        models: [...new Set(keys)],
        comparable: true,
        note: null,
      });
  });

  it.each<[string, (string | null)[], string[], RegExp]>([
    ['old and new', [V1!, V3!], [V1!, V3!], /different versions.*v1, paper-book-walk-v3/],
    ['one trade by two', [`${V1} + ${V3}`], [V1!, V3!], /different versions/],
    ['old only', [V1!], [V1!], /come from paper-book-walk-v1, not from the current/],
    ['not recorded', [null], [], /unrecorded version/],
    ['not recorded and new', [null, V3!], [V3!], /version not recorded/],
    ['a version from the future', ['paper-book-walk-v9'], ['paper-book-walk-v9'], /not known here/],
  ])('%s is not', (_name, keys, models, note) => {
    const m = describeExecutionModels(keys);
    expect([m.comparable, m.models]).toEqual([false, models]);
    expect(m.note).toMatch(note);
    expect(m.note).toMatch(/not directly comparable.*Recorded trades are kept as they were\.$/);
  });

  it('says what the old version did: v1 on both sides, v2 only when buying', () => {
    expect(describeExecutionModels([V1!, V3!]).note).toContain(
      'the same offer for several purchases and the same bid for several sales',
    );
    const v2 = describeExecutionModels([V2!, V3!]).note;
    expect(v2).toContain('the same offer for several purchases');
    expect(v2).not.toContain('bid for several sales');
  });
});
