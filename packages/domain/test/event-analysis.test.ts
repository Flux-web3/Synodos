import { describe, expect, it } from 'vitest';
import {
  compareEvent,
  eventQuality,
  extractEvent,
  findDate,
  searchTerms,
  sharedWords,
  type OutcomeInput,
} from '../src/analysis/event';

const o = (label: string, price: string | null, estimate: string | null = null): OutcomeInput => ({
  label,
  price,
  estimate,
  low: null,
  high: null,
});

describe('extractEvent', () => {
  it('reads a pasted binary market', () => {
    const e = extractEvent(`Kalshi
Will the central bank cut rates in March 2027?
Yes 62¢  No 39¢
$1,204,311 Vol.
Closes March 18, 2027
This market resolves to Yes if the target rate is lowered.
Source: Central bank statement.`);
    expect(e.question).toBe('Will the central bank cut rates in March 2027?');
    expect(e.venue).toBe('Kalshi');
    expect(e.outcomes).toEqual([
      { label: 'Yes', price: '0.62', unit: 'CENTS' },
      { label: 'No', price: '0.39', unit: 'CENTS' },
    ]);
    expect(e.deadline).toBe('2027-03-18');
    expect(e.resolutionCriteria).toContain('target rate is lowered');
    expect(e.resolutionSource).toBe('Central bank statement');
    expect(e.unread).toEqual(['Kalshi', '$1,204,311 Vol.']);
  });

  it('reads multiple outcomes in percent and dollars', () => {
    const e = extractEvent('Who wins the cup?\nComets 41%\nWolves — $0.35\nRivermouth FC: 24.5%');
    expect(e.outcomes.map((x) => [x.label, x.price])).toEqual([
      ['Comets', '0.41'],
      ['Wolves', '0.35'],
      ['Rivermouth FC', '0.245'],
    ]);
  });

  it('never guesses: bare numbers, impossible prices and ambiguous dates are left unread', () => {
    const e = extractEvent('Will it rain?\nYes 62\nCandidate A 140%\nEnds 03/04/2027');
    expect(e.outcomes).toEqual([]);
    expect(e.deadline).toBeNull();
    expect(e.unread).toEqual(['Yes 62', 'Candidate A 140%', 'Ends 03/04/2027']);
  });

  it('handles empty and very long input', () => {
    expect(extractEvent('').question).toBeNull();
    expect(extractEvent('x'.repeat(100_000)).question!.length).toBeLessThanOrEqual(8000);
  });

  it('rejects dates that do not exist', () => {
    expect(findDate('by 31 February 2027')).toBeNull();
    expect(findDate('by 30 June 2027')).toBe('2027-06-30');
    expect(findDate('2027-13-01')).toBeNull();
  });
});

describe('compareEvent', () => {
  it('normalises exclusive prices exactly and reports the overround', () => {
    const c = compareEvent([o('Yes', '0.62', '0.7'), o('No', '0.39', '0.3')], true);
    expect(c.priceSum).toBe('1.01');
    expect(c.overround).toBe('0.01');
    expect(c.outcomes[0]).toMatchObject({ normalised: '0.613861', difference: '0.08' });
    expect(c.outcomes[1]!.difference).toBe('-0.09');
    expect(c.estimateSum).toBe('1');
  });

  it('does not normalise independent or partly priced outcomes, and keeps missing values missing', () => {
    expect(compareEvent([o('A', '0.6'), o('B', '0.7')], false).priceSum).toBeNull();
    const c = compareEvent([o('A', '0.6', '0.5'), o('B', null, '0.5')], true);
    expect(c.overround).toBeNull();
    expect(c.outcomes[1]).toMatchObject({ price: null, normalised: null, difference: null });
  });

  it('ignores values outside 0 to 1 or malformed', () => {
    const c = compareEvent([o('A', '1.2', 'abc'), o('B', '-0.1')], true);
    expect(c.outcomes.map((x) => x.price)).toEqual([null, null]);
    expect(c.outcomes[0]!.estimate).toBeNull();
  });
});

describe('eventQuality', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  const base = {
    outcomes: [o('Yes', '0.62', '0.7'), o('No', '0.39', '0.3')],
    exclusive: true,
    resolutionCriteria: 'If it happens',
    resolutionSource: 'Agency',
    deadline: '2027-03-18T00:00:00Z',
    pricesObservedAt: '2026-12-23T11:30:00Z',
    supporting: 1,
    contradicting: 1,
  };
  const state = (i: typeof base | object, code: string) =>
    eventQuality({ ...base, ...i }, now).find((c) => c.code === code)?.state;

  it('is all OK for a complete, consistent submission', () => {
    expect(eventQuality(base, now).every((c) => c.state === 'OK')).toBe(true);
  });
  it('flags gaps and inconsistencies', () => {
    expect(state({ resolutionCriteria: ' ' }, 'CRITERIA')).toBe('MISSING');
    expect(state({ deadline: '2026-01-01T00:00:00Z' }, 'DEADLINE')).toBe('CHECK');
    expect(state({ pricesObservedAt: '2026-12-22T11:30:00Z' }, 'PRICE_AGE')).toBe('CHECK');
    expect(state({ contradicting: 0 }, 'EVIDENCE')).toBe('CHECK');
    expect(state({ outcomes: [o('A', '0.3'), o('B', '0.3')] }, 'PRICE_SUM')).toBe('CHECK');
    expect(state({ outcomes: [o('A', '0.5', '0.9'), o('B', '0.5', '0.9')] }, 'ESTIMATE_SUM')).toBe(
      'CHECK',
    );
    expect(
      state({ outcomes: [{ ...o('A', '0.5', '0.9'), low: '0.1', high: '0.2' }] }, 'RANGE'),
    ).toBe('CHECK');
  });
});

describe('catalogue matching words', () => {
  it('uses meaningful words only', () => {
    expect(searchTerms('Will the Arvenia election happen before 2027?')).toEqual([
      'election',
      'arvenia',
      'happen',
    ]);
    expect(sharedWords('Arvenia snap election', 'Will Arvenia hold an election?')).toEqual([
      'arvenia',
      'election',
    ]);
  });
});
