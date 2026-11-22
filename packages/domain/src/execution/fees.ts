import { z } from 'zod';
import { DecimalString, VenueId } from '../contracts/common';
import { dec, roundTo, sum, toDecimalString, ZERO, type Decimal } from '../decimal';

/** Typed fee components (Notion 07 §Fee-component accounting). Spread/slippage are NOT fees. */
export const FeeComponentType = z.enum(['VENUE_TAKER', 'VENUE_MAKER', 'BUILDER', 'NETWORK']);
export type FeeComponentType = z.infer<typeof FeeComponentType>;

export const FeeModel = z.discriminatedUnion('kind', [
  /** rate in basis points of notional (price × quantity). */
  z.object({ kind: z.literal('NOTIONAL_BPS'), bps: DecimalString }),
  /** fixed amount per contract. */
  z.object({ kind: z.literal('PER_CONTRACT'), amount: DecimalString }),
  /** coefficient × quantity × price × (1 − price): fee peaks at 0.50 and vanishes at the extremes. */
  z.object({ kind: z.literal('PRICE_VARIANCE'), coefficient: DecimalString }),
]);
export type FeeModel = z.infer<typeof FeeModel>;

export const FeeComponent = z.object({
  type: FeeComponentType,
  appliesTo: z.enum(['TAKER', 'MAKER', 'BOTH']),
  model: FeeModel,
  rounding: z.object({ dp: z.number().int().min(0).max(10), mode: z.enum(['UP', 'HALF_EVEN']) }),
});
export type FeeComponent = z.infer<typeof FeeComponent>;

export const FeeSchedule = z.object({
  scheduleId: z.string().min(1),
  version: z.string().min(1),
  venue: VenueId,
  /** UNKNOWN schedules block trading: unknown fees are never assumed to be zero. */
  status: z.enum(['KNOWN', 'UNKNOWN']),
  currency: z.string().min(1),
  components: z.array(FeeComponent),
  source: z.string().min(1),
  effectiveFrom: z.iso.datetime({ offset: true }),
});
export type FeeSchedule = z.infer<typeof FeeSchedule>;

export interface FeeLine {
  type: FeeComponentType;
  amount: Decimal;
  basis: string;
}

export class UnknownFeeScheduleError extends Error {
  constructor(scheduleId: string) {
    super(`Fee schedule ${scheduleId} is UNKNOWN; trading is blocked until fees are verified`);
    this.name = 'UnknownFeeScheduleError';
  }
}

function componentAmount(model: FeeModel, price: Decimal, quantity: Decimal): Decimal {
  switch (model.kind) {
    case 'NOTIONAL_BPS':
      return price.times(quantity).times(dec(model.bps)).dividedBy(10_000);
    case 'PER_CONTRACT':
      return quantity.times(dec(model.amount));
    case 'PRICE_VARIANCE':
      return dec(model.coefficient).times(quantity).times(price).times(dec('1').minus(price));
  }
}

function describe(model: FeeModel): string {
  switch (model.kind) {
    case 'NOTIONAL_BPS':
      return `${model.bps} bps of notional`;
    case 'PER_CONTRACT':
      return `${model.amount} per contract`;
    case 'PRICE_VARIANCE':
      return `${model.coefficient} × qty × p × (1 − p)`;
  }
}

/** Fees for one fill. Deterministic; each component rounded independently per its rule. */
export function computeFees(
  schedule: FeeSchedule,
  liquidity: 'TAKER' | 'MAKER',
  price: Decimal,
  quantity: Decimal,
): FeeLine[] {
  if (schedule.status !== 'KNOWN') throw new UnknownFeeScheduleError(schedule.scheduleId);
  return schedule.components
    .filter((c) => c.appliesTo === 'BOTH' || c.appliesTo === liquidity)
    .map((c) => ({
      type: c.type,
      amount: roundTo(componentAmount(c.model, price, quantity), c.rounding.dp, c.rounding.mode),
      basis: `${describe(c.model)} [${schedule.scheduleId}@${schedule.version}]`,
    }));
}

export function totalFees(lines: FeeLine[]): Decimal {
  return sum(lines.map((l) => l.amount));
}

export function serializeFeeLines(
  lines: FeeLine[],
): { type: FeeComponentType; amount: string; basis: string }[] {
  return lines.map((l) => ({ type: l.type, amount: toDecimalString(l.amount), basis: l.basis }));
}

export const NO_FEES = ZERO;
