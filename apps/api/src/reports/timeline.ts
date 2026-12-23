/** Where a timeline row leads: a part of the report, one of its orders or fills, or a decision. */
export type TimelineLink =
  | { kind: 'SECTION'; id: 'snapshot' | 'evidence' | 'estimate' | 'intent' | 'risk' | 'settlement' }
  | { kind: 'ORDER' | 'FILL' | 'DECISION'; id: string };

export interface TimelineRow {
  sequence: number;
  event_type: string;
  phase: string;
  payload: Record<string, unknown>;
  actor: string;
  occurred_at: Date;
}

const section = (id: Extract<TimelineLink, { kind: 'SECTION' }>['id']): TimelineLink => ({
  kind: 'SECTION',
  id,
});

/** Links are made only to things that are in this report, so none of them can lead nowhere. */
export function timelineLinks(
  e: Pick<TimelineRow, 'event_type' | 'payload'>,
  known: { orders: ReadonlySet<string>; fills: ReadonlySet<string>; settled: boolean },
): TimelineLink[] {
  const links: TimelineLink[] = [];
  const id = (key: string) =>
    typeof e.payload?.[key] === 'string' ? (e.payload[key] as string) : '';
  if (e.event_type === 'TradeReportEntrySnapshotFrozen')
    links.push(...(['snapshot', 'evidence', 'estimate', 'intent', 'risk'] as const).map(section));
  if (id('decisionId')) links.push({ kind: 'DECISION', id: id('decisionId') });
  if (known.orders.has(id('orderId'))) links.push({ kind: 'ORDER', id: id('orderId') });
  if (known.fills.has(id('fillId'))) links.push({ kind: 'FILL', id: id('fillId') });
  if (/Settle|ResolutionReview/.test(e.event_type) && known.settled)
    links.push(section('settlement'));
  return links;
}
