import { dec, ONE, toDecimalString } from '@synodos/domain/decimal';
import { fmt, pct, points } from '@/lib/format';
import type { ActionItem, SignalContent } from '@/lib/intel';
import { VENUE_LABEL } from '@/lib/intel';

export interface Estimate {
  value: string;
  low: string | null;
  high: string | null;
}

/** The model publishes P(YES). For a NO contract the estimate and its band are the exact complement. */
export function estimateFor(
  mp: NonNullable<SignalContent['modelProbability']>,
  outcomeId: string,
): Estimate {
  if (outcomeId !== 'no') return { value: mp.pYes, low: mp.low, high: mp.high };
  const flip = (v: string) => toDecimalString(ONE.minus(dec(v)));
  return { value: flip(mp.pYes), low: flip(mp.high), high: flip(mp.low) };
}

/** The ask to compare against: an actionable venue first, then any venue with an ask. */
export function referenceAsk(actions: ActionItem[]): { price: string; venue: string } | null {
  const priced = actions.filter((a) => a.plan.entry?.bestAskAtGeneration);
  const a = priced.find((x) => x.status === 'ACTIONABLE') ?? priced[0];
  return a
    ? { price: a.plan.entry!.bestAskAtGeneration!, venue: VENUE_LABEL[a.venueId] ?? a.venueId }
    : null;
}

export const difference = (estimate: string | null, price: string | null): string | null =>
  estimate && price ? toDecimalString(dec(estimate).minus(dec(price))) : null;

/**
 * Estimate (dot, with its range as a band) and market price (vertical tick) on one 0–100% line. The marks
 * differ in shape as well as colour. Positions are SVG attributes because inline styles are blocked.
 */
export function ProbabilityScale({
  estimate,
  market,
  estimateName = 'Estimate',
  marketName = 'Market ask',
  axis = true,
}: {
  estimate: Estimate | null;
  market: string | null;
  estimateName?: string;
  marketName?: string;
  axis?: boolean;
}) {
  const text = [
    estimate &&
      `${estimateName} ${pct(estimate.value)}${estimate.low && estimate.high ? `, range ${pct(estimate.low)} to ${pct(estimate.high)}` : ''}`,
    market && `${marketName} ${pct(market)}`,
  ]
    .filter(Boolean)
    .join('. ');
  return (
    <div>
      <svg className="scale" role="img" aria-label={text || 'No probability to show'}>
        <line className="scale-track" x1="0" x2="100%" y1="13" y2="13" />
        {['0%', '50%', '100%'].map((x) => (
          <line key={x} className="scale-end" x1={x} x2={x} y1="9" y2="17" />
        ))}
        {estimate?.low && estimate.high && (
          <line
            className="scale-band"
            x1={pct(estimate.low, 2)}
            x2={pct(estimate.high, 2)}
            y1="13"
            y2="13"
          />
        )}
        {market && (
          <line className="scale-mkt" x1={pct(market, 2)} x2={pct(market, 2)} y1="1" y2="25" />
        )}
        {estimate && <circle className="scale-est" cx={pct(estimate.value, 2)} cy="13" r="6" />}
      </svg>
      {axis && (
        <div className="scale-axis" aria-hidden="true">
          <span>0%</span>
          <span>50%</span>
          <span>100%</span>
        </div>
      )}
    </div>
  );
}

export function ScaleLegend({
  estimateName,
  marketName,
}: {
  estimateName: string;
  marketName: string;
}) {
  return (
    <div className="legend">
      <span>
        <i className="key key-est" /> {estimateName}
      </span>
      <span>
        <i className="key key-band" /> Range
      </span>
      <span>
        <i className="key key-mkt" /> {marketName}
      </span>
    </div>
  );
}

/** The signature readout: our estimate, the market's price, and the gap between them. */
export function Readout({
  estimate,
  market,
  outcome,
  marketNote,
  estimateLabel = 'SYNODOS estimate',
  side,
}: {
  estimate: Estimate | null;
  market: string | null;
  outcome: string;
  marketNote: string;
  estimateLabel?: string;
  /** The outcome whose ask is shown, so a YES price is never read as a NO price. */
  side?: string;
}) {
  const gap = difference(estimate?.value ?? null, market);
  return (
    <dl className="readout">
      <div>
        <dt>{estimateLabel}</dt>
        <dd className="readout-value">{estimate ? pct(estimate.value) : '—'}</dd>
        <dd className="small muted">
          {estimate?.low && estimate.high
            ? `${outcome}, range ${pct(estimate.low)}–${pct(estimate.high)}`
            : outcome}
        </dd>
      </div>
      <div>
        <dt>{side ? `Market ask, ${side}` : 'Market ask'}</dt>
        <dd className="readout-value">{market ? pct(market) : '—'}</dd>
        <dd className="small muted">
          {market ? `${fmt(market)} · ` : ''}
          {marketNote}
        </dd>
      </div>
      <div>
        <dt>Difference</dt>
        <dd className="readout-value">{gap ? points(gap) : '—'}</dd>
        <dd className="small muted">before fees and spread</dd>
      </div>
    </dl>
  );
}
