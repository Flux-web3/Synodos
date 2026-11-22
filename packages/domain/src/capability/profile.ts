import { z } from 'zod';
import { DecimalString, IsoDateTime, VenueId } from '../contracts/common';
import { InstrumentFamily } from '../contracts/market';
import { dec, isMultipleOf, type Decimal } from '../decimal';

export const OrderType = z.enum(['LIMIT', 'MARKET']);
export type OrderType = z.infer<typeof OrderType>;
export const TimeInForce = z.enum(['IOC', 'FOK', 'GTC', 'GTD']);
export type TimeInForce = z.infer<typeof TimeInForce>;
export const OrderSide = z.enum(['BUY', 'SELL']);
export type OrderSide = z.infer<typeof OrderSide>;

/** Versioned venue/instrument order capability profile (Notion 07; SYN-69). */
export const OrderCapabilityProfile = z.object({
  profileId: z.string().min(1),
  venue: VenueId,
  instrumentFamily: InstrumentFamily,
  version: z.string().min(1),
  sourceReference: z.string().min(1),
  lastVerifiedAt: IsoDateTime,
  /** ADVISORY = documentation fixture only; never usable for execution. */
  usage: z.enum(['PAPER_SIMULATION', 'CONFORMANCE_FIXTURE_ONLY']),
  orderTypes: z.array(OrderType).min(1),
  timeInForce: z.array(TimeInForce).min(1),
  sides: z.array(OrderSide).min(1),
  priceTick: DecimalString,
  minPrice: DecimalString,
  maxPrice: DecimalString,
  quantityIncrement: DecimalString,
  fractionalQuantity: z.boolean(),
  minQuantity: DecimalString,
  maxQuantity: DecimalString,
  minNotional: DecimalString,
  maxNotional: DecimalString,
  partialFills: z.boolean(),
  postOnly: z.boolean(),
  reduceOnly: z.boolean(),
  cancelReplace: z.boolean(),
  atomicCombos: z.boolean(),
  individualLegClose: z.boolean(),
  unknownSubmitSemantics: z.string().min(1),
  selfTradePrevention: z.string().min(1),
  notes: z.array(z.string()),
});
export type OrderCapabilityProfile = z.infer<typeof OrderCapabilityProfile>;

export interface OrderRequest {
  side: 'BUY' | 'SELL';
  orderType: OrderType;
  timeInForce: TimeInForce;
  limitPrice: Decimal;
  quantity: Decimal;
  instrumentFamily: z.infer<typeof InstrumentFamily>;
  /** Set when the strategy would need a combo leg to be closed independently. */
  requiresIndividualLegClose?: boolean;
}

export type CapabilityViolation =
  | 'PROFILE_NOT_FOR_EXECUTION'
  | 'INSTRUMENT_FAMILY_MISMATCH'
  | 'ORDER_TYPE_UNSUPPORTED'
  | 'TIME_IN_FORCE_UNSUPPORTED'
  | 'SIDE_UNSUPPORTED'
  | 'PRICE_OFF_TICK'
  | 'PRICE_OUT_OF_BOUNDS'
  | 'QUANTITY_OFF_INCREMENT'
  | 'FRACTIONAL_QUANTITY_UNSUPPORTED'
  | 'QUANTITY_BELOW_MIN'
  | 'QUANTITY_ABOVE_MAX'
  | 'NOTIONAL_BELOW_MIN'
  | 'NOTIONAL_ABOVE_MAX'
  | 'INDIVIDUAL_LEG_CLOSE_UNSUPPORTED';

/**
 * Validate an order against the profile. Never rounds or emulates: an order that does not conform is
 * rejected (e.g. FOK is never silently downgraded to IOC; sizes are never silently rounded).
 */
export function validateOrderAgainstProfile(
  order: OrderRequest,
  profile: OrderCapabilityProfile,
): { ok: boolean; violations: CapabilityViolation[] } {
  const v: CapabilityViolation[] = [];
  if (profile.usage !== 'PAPER_SIMULATION') v.push('PROFILE_NOT_FOR_EXECUTION');
  if (order.instrumentFamily !== profile.instrumentFamily) v.push('INSTRUMENT_FAMILY_MISMATCH');
  if (!profile.orderTypes.includes(order.orderType)) v.push('ORDER_TYPE_UNSUPPORTED');
  if (!profile.timeInForce.includes(order.timeInForce)) v.push('TIME_IN_FORCE_UNSUPPORTED');
  if (!profile.sides.includes(order.side)) v.push('SIDE_UNSUPPORTED');
  if (!isMultipleOf(order.limitPrice, dec(profile.priceTick))) v.push('PRICE_OFF_TICK');
  if (
    order.limitPrice.lessThan(dec(profile.minPrice)) ||
    order.limitPrice.greaterThan(dec(profile.maxPrice))
  ) {
    v.push('PRICE_OUT_OF_BOUNDS');
  }
  if (!order.quantity.isInteger() && !profile.fractionalQuantity)
    v.push('FRACTIONAL_QUANTITY_UNSUPPORTED');
  if (!isMultipleOf(order.quantity, dec(profile.quantityIncrement)))
    v.push('QUANTITY_OFF_INCREMENT');
  if (order.quantity.lessThan(dec(profile.minQuantity))) v.push('QUANTITY_BELOW_MIN');
  if (order.quantity.greaterThan(dec(profile.maxQuantity))) v.push('QUANTITY_ABOVE_MAX');
  const notional = order.limitPrice.times(order.quantity);
  if (notional.lessThan(dec(profile.minNotional))) v.push('NOTIONAL_BELOW_MIN');
  if (notional.greaterThan(dec(profile.maxNotional))) v.push('NOTIONAL_ABOVE_MAX');
  if (order.requiresIndividualLegClose && !profile.individualLegClose)
    v.push('INDIVIDUAL_LEG_CLOSE_UNSUPPORTED');
  return { ok: v.length === 0, violations: v };
}
