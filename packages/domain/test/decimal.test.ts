import { describe, expect, it } from 'vitest';
import { dec, floorToStep, isMultipleOf, roundTo, toDecimalString } from '../src';

describe('decimal', () => {
  it('is exact where binary floating point is not', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(dec('0.1').plus(dec('0.2')).equals(dec('0.3'))).toBe(true);
  });
  it('rejects JS numbers and malformed strings', () => {
    expect(() => dec(0.1 as unknown as string)).toThrow(TypeError);
    expect(() => dec('1e5')).toThrow(TypeError);
    expect(() => dec('')).toThrow(TypeError);
    expect(() => dec('01.5')).toThrow(TypeError);
  });
  it('formats canonically and rounds explicitly', () => {
    expect(toDecimalString(dec('1.2300'))).toBe('1.23');
    expect(toDecimalString(dec('-0.000'))).toBe('0');
    expect(roundTo(dec('0.401'), 2, 'UP').toFixed()).toBe('0.41');
    expect(roundTo(dec('0.125'), 2, 'HALF_EVEN').toFixed()).toBe('0.12');
    expect(isMultipleOf(dec('0.42'), dec('0.01'))).toBe(true);
    expect(isMultipleOf(dec('0.425'), dec('0.01'))).toBe(false);
    expect(floorToStep(dec('12.9'), dec('1')).toFixed()).toBe('12');
  });
});
