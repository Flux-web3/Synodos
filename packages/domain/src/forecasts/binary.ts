import { dec, Decimal, isDecimalString, ONE } from '../decimal';

/**
 * Binary forecast validation (SYN-22). A forecast states the probability that ONE outcome of a market is
 * the winning outcome ("YES") and, by exact decimal complement, that it is not ("NO"). Pure and exact:
 * probabilities are decimal strings, never JS numbers, so NaN and ±Infinity cannot even be expressed and
 * any string that is not a plain decimal is rejected.
 */
export const FORECAST_PROBABILITY_SCALE = 8;

export class ForecastValidationError extends Error {
  constructor(
    readonly code:
      | 'PROBABILITY_INVALID'
      | 'PROBABILITY_OUT_OF_RANGE'
      | 'PROBABILITY_TOO_PRECISE'
      | 'COMPLEMENT_MISMATCH'
      | 'UNCERTAINTY_INVALID'
      | 'EXPIRY_INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'ForecastValidationError';
  }
}

export interface BinaryForecastInput {
  /** Probability that the referenced outcome wins. */
  probabilityYes: string;
  /** Optional: if supplied it must equal 1 − probabilityYes exactly. */
  probabilityNo?: string | null;
  uncertaintyLow?: string | null;
  uncertaintyHigh?: string | null;
}

export interface BinaryForecast {
  probabilityYes: Decimal;
  probabilityNo: Decimal;
  uncertaintyLow: Decimal | null;
  uncertaintyHigh: Decimal | null;
}

function probability(value: unknown, field: string): Decimal {
  if (typeof value !== 'string' || !isDecimalString(value.trim()))
    throw new ForecastValidationError(
      'PROBABILITY_INVALID',
      `${field} must be a plain decimal string (NaN, Infinity, exponents and numbers are rejected)`,
    );
  const d = dec(value.trim());
  if (!d.isFinite() || d.lessThan(0) || d.greaterThan(1))
    throw new ForecastValidationError('PROBABILITY_OUT_OF_RANGE', `${field} must be within [0, 1]`);
  if (d.decimalPlaces() > FORECAST_PROBABILITY_SCALE)
    throw new ForecastValidationError(
      'PROBABILITY_TOO_PRECISE',
      `${field} has more than ${FORECAST_PROBABILITY_SCALE} decimal places`,
    );
  return d;
}

export function validateBinaryForecast(input: BinaryForecastInput): BinaryForecast {
  const yes = probability(input.probabilityYes, 'probabilityYes');
  const no = ONE.minus(yes);
  if (input.probabilityNo != null && !probability(input.probabilityNo, 'probabilityNo').equals(no))
    throw new ForecastValidationError(
      'COMPLEMENT_MISMATCH',
      'probabilityYes + probabilityNo must equal exactly 1',
    );
  const hasLow = input.uncertaintyLow != null;
  const hasHigh = input.uncertaintyHigh != null;
  if (hasLow !== hasHigh)
    throw new ForecastValidationError(
      'UNCERTAINTY_INVALID',
      'Provide both uncertainty bounds or neither',
    );
  let low: Decimal | null = null;
  let high: Decimal | null = null;
  if (hasLow) {
    low = probability(input.uncertaintyLow, 'uncertaintyLow');
    high = probability(input.uncertaintyHigh, 'uncertaintyHigh');
    if (low.greaterThan(yes) || high.lessThan(yes))
      throw new ForecastValidationError(
        'UNCERTAINTY_INVALID',
        'The uncertainty interval must contain the point estimate',
      );
  }
  return { probabilityYes: yes, probabilityNo: no, uncertaintyLow: low, uncertaintyHigh: high };
}

/** Default and bounds for how long a forecast may authorize new entries. */
export const FORECAST_DEFAULT_TTL_SECONDS = 24 * 3600;
export const FORECAST_MIN_TTL_SECONDS = 60;
export const FORECAST_MAX_TTL_SECONDS = 30 * 24 * 3600;

/**
 * Expiry = created + ttl, but never after the market closes (a forecast about a closed market cannot
 * authorize anything). A market that is already closed cannot receive a forecast: fail closed.
 */
export function forecastExpiry(createdAt: Date, marketCloseTime: Date, ttlSeconds?: number): Date {
  const ttl = ttlSeconds ?? FORECAST_DEFAULT_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < FORECAST_MIN_TTL_SECONDS || ttl > FORECAST_MAX_TTL_SECONDS)
    throw new ForecastValidationError(
      'EXPIRY_INVALID',
      `ttlSeconds must be an integer in [${FORECAST_MIN_TTL_SECONDS}, ${FORECAST_MAX_TTL_SECONDS}]`,
    );
  if (marketCloseTime.getTime() <= createdAt.getTime())
    throw new ForecastValidationError('EXPIRY_INVALID', 'The market is already closed');
  return new Date(Math.min(createdAt.getTime() + ttl * 1000, marketCloseTime.getTime()));
}

/** An expired forecast stays scoreable but can no longer authorize a new entry. */
export const isForecastActive = (f: { expiresAt: Date }, now: Date): boolean =>
  now.getTime() < f.expiresAt.getTime();

/**
 * Market-implied probability for the referenced outcome: the decision-time book midpoint scaled by the
 * outcome's payout. Null when either side of the book is empty (no baseline rather than a guess).
 */
export function marketImpliedProbability(
  bestBid: Decimal | null,
  bestAsk: Decimal | null,
  payoutIfTrue: Decimal,
): Decimal | null {
  if (!bestBid || !bestAsk || payoutIfTrue.lessThanOrEqualTo(0)) return null;
  const p = bestBid
    .plus(bestAsk)
    .dividedBy(2)
    .dividedBy(payoutIfTrue)
    .toDecimalPlaces(FORECAST_PROBABILITY_SCALE, Decimal.ROUND_HALF_EVEN);
  return p.lessThan(0) || p.greaterThan(1) ? null : p;
}
