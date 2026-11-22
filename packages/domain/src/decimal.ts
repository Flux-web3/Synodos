import DecimalBase from 'decimal.js';

/**
 * Decimal type used for every price, quantity and monetary amount.
 * JavaScript `number` must never carry money: binary floating point cannot represent 0.1 exactly.
 */
export const Decimal = DecimalBase.clone({ precision: 40, rounding: DecimalBase.ROUND_HALF_EVEN });
export type Decimal = InstanceType<typeof Decimal>;

export type DecimalInput = Decimal | string | bigint;

const DECIMAL_STRING = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/** Construct a Decimal. Accepts strings, bigint or Decimal only — never a JS number. */
export function dec(value: DecimalInput): Decimal {
  if (value instanceof Decimal) return value;
  if (typeof value === 'bigint') return new Decimal(value.toString());
  if (typeof value !== 'string' || !DECIMAL_STRING.test(value)) {
    throw new TypeError(`Invalid decimal string: ${String(value)}`);
  }
  return new Decimal(value);
}

/**
 * Scale of every stored monetary/quantity column (NUMERIC(24,10)). Values with more decimal places
 * would be rounded silently by PostgreSQL, so accounting code rounds explicitly to this scale and the
 * persistence layer refuses anything finer (see assertAccountingScale).
 */
export const ACCOUNTING_SCALE = 10;

export class PrecisionError extends Error {
  constructor(value: string) {
    super(`Value ${value} exceeds the accounting scale of ${ACCOUNTING_SCALE} decimal places`);
    this.name = 'PrecisionError';
  }
}

export const ZERO = new Decimal(0);
export const ONE = new Decimal(1);

export function isDecimalString(value: string): boolean {
  return DECIMAL_STRING.test(value);
}

/** Canonical string form used across the API and DB (no exponent, trailing zeros trimmed). */
export function toDecimalString(value: Decimal): string {
  const s = value.toFixed();
  if (!s.includes('.')) return s === '-0' ? '0' : s;
  const trimmed = s.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

export function sum(values: Decimal[]): Decimal {
  return values.reduce((acc, v) => acc.plus(v), ZERO);
}

export function min(a: Decimal, b: Decimal): Decimal {
  return a.lessThan(b) ? a : b;
}

export function max(a: Decimal, b: Decimal): Decimal {
  return a.greaterThan(b) ? a : b;
}

/** True when `value` is an exact multiple of `step` (step > 0). */
export function isMultipleOf(value: Decimal, step: Decimal): boolean {
  if (step.lessThanOrEqualTo(0)) throw new RangeError('step must be positive');
  return value.mod(step).isZero();
}

/** Round down to a multiple of step (toward zero for positive values). */
export function floorToStep(value: Decimal, step: Decimal): Decimal {
  if (step.lessThanOrEqualTo(0)) throw new RangeError('step must be positive');
  return value.dividedToIntegerBy(step).times(step);
}

export function roundTo(value: Decimal, dp: number, mode: 'UP' | 'DOWN' | 'HALF_EVEN'): Decimal {
  const rounding =
    mode === 'UP'
      ? Decimal.ROUND_CEIL
      : mode === 'DOWN'
        ? Decimal.ROUND_FLOOR
        : Decimal.ROUND_HALF_EVEN;
  return value.toDecimalPlaces(dp, rounding);
}

/** Canonical string for persistence; throws instead of letting the database round silently. */
export function assertAccountingScale(value: Decimal): string {
  if (value.decimalPlaces() > ACCOUNTING_SCALE) throw new PrecisionError(value.toFixed());
  return toDecimalString(value);
}
