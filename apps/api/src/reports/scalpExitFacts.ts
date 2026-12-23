import { dec, toDecimalString, type DecisionSnapshot } from '@synodos/domain';

interface ExitOrder {
  id: string;
  side: string;
  quantity: string;
  filled_quantity: string;
  average_fill_price: string | null;
  status: string;
}
interface ReportEvent {
  event_type: string;
  payload: unknown;
}
interface SettlementRow {
  kind: string;
  basis: string;
  payout_target: string | null;
  payout_delta: string;
}

/**
 * How a signal scalp was left, from what was recorded: the position's own venue, each exit order's own
 * fills, and the level planned for this position. `snapshot` must already be redacted for current data
 * rights: a withheld level is null there and is left out here.
 */
export function scalpExitFacts(
  snapshot: DecisionSnapshot,
  orders: readonly ExitOrder[],
  events: readonly ReportEvent[],
  settlements: readonly SettlementRow[],
): string[] {
  if (!snapshot.signal || snapshot.strategy.engine !== 'SCALP') return [];
  const venue = snapshot.market.venue;
  const { stopLossPrice, takeProfitPrice, maxHoldSeconds } = snapshot.conditions;
  const planned = (reason: string): string => {
    if (reason === 'STOP_LOSS' && stopLossPrice) return `; planned stop ${stopLossPrice}`;
    if (reason === 'TAKE_PROFIT' && takeProfitPrice) return `; planned target ${takeProfitPrice}`;
    if (reason === 'TIME_EXIT' && maxHoldSeconds)
      return `; planned maximum hold ${maxHoldSeconds} s`;
    return '';
  };
  const facts: string[] = [];
  for (const o of orders) {
    if (o.side !== 'SELL') continue;
    const request = events
      .filter((e) => e.event_type === 'TradeReportExitRequested')
      .map((e) => e.payload as { orderId?: string; reason?: string })
      .find((p) => p.orderId === o.id);
    const reason = request?.reason ?? 'reason not recorded';
    const wanted = toDecimalString(dec(o.quantity));
    facts.push(
      o.average_fill_price && dec(o.filled_quantity).greaterThan(0)
        ? `Exit on ${venue} (${reason}): sold ${toDecimalString(dec(o.filled_quantity))} of ${wanted} at an average of ${toDecimalString(dec(o.average_fill_price))}${planned(reason)}.`
        : `Exit on ${venue} (${reason}): nothing sold of ${wanted}, order ${o.status}${planned(reason)}.`,
    );
  }
  for (const s of settlements) {
    if (s.kind === 'REVIEW')
      facts.push(`Settlement on ${venue} under review: the resolution is disputed; no cash moved.`);
    else if (s.kind === 'CORRECTION')
      facts.push(
        `Settlement on ${venue} corrected to ${s.basis}: simulated payout now ${toDecimalString(dec(s.payout_target!))}, adjustment ${toDecimalString(dec(s.payout_delta))}.`,
      );
    else
      facts.push(
        `Settled on ${venue} as ${s.basis}: simulated payout ${toDecimalString(dec(s.payout_target!))}.`,
      );
  }
  return facts;
}
