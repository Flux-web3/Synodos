'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import { api } from '@/lib/api';
import { fmt, pct, points } from '@/lib/format';
import {
  reasonText,
  STRATEGY_LABEL,
  timeLeft,
  VENUE_LABEL,
  type ActionItem,
  type Publication,
  type SignalListItem,
} from '@/lib/intel';
import { count } from '@/lib/labels';
import { difference, estimateFor, ProbabilityScale, referenceAsk } from './Probability';
import { TableScroll } from './ui';

const STATE_TONE: Record<string, string> = {
  ENTRY_TRIGGERED: 'badge-ok',
  WATCH: 'badge-info',
  EXIT_TRIGGERED: 'badge-info',
  NO_TRADE: 'badge-neutral',
  INVALIDATED: 'badge-bad',
  CANCELLED: 'badge-bad',
  EXPIRED: 'badge-neutral',
  ACTIONABLE: 'badge-ok',
  EXACT: 'badge-ok',
  EQUIVALENT: 'badge-info',
  RELATED: 'badge-neutral',
  UNVERIFIED: 'badge-bad',
  PASS: 'badge-ok',
  FAIL: 'badge-bad',
};

const STATE_LABEL: Record<string, string> = {
  ENTRY_TRIGGERED: 'Entry triggered',
  WATCH: 'Watch',
  EXIT_TRIGGERED: 'Exit triggered',
  NO_TRADE: 'No trade',
  INVALIDATED: 'Invalidated',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
  ACTIONABLE: 'Actionable',
};

export function Tag({ value, label }: { value: string; label?: string }) {
  return (
    <span className={`badge ${STATE_TONE[value] ?? 'badge-neutral'}`}>
      {label ?? STATE_LABEL[value] ?? value.replaceAll('_', ' ')}
    </span>
  );
}

export function ReasonList({ codes, max }: { codes: string[]; max?: number }) {
  if (!codes.length) return null;
  const shown = max ? codes.slice(0, max) : codes;
  return (
    <ul className="reasons">
      {shown.map((c) => (
        <li key={c}>
          {/\s/.test(c) ? (
            c // already a sentence, not a code
          ) : (
            <>
              {reasonText(c)} <span className="mono small muted">({c})</span>
            </>
          )}
        </li>
      ))}
      {max && codes.length > max && <li className="muted">+{codes.length - max} more</li>}
    </ul>
  );
}

export function ExperimentalNotice() {
  return (
    <p className="strip" role="note">
      <strong>Experimental, synthetic, paper only.</strong> Models are uncalibrated and run on
      SYNTHETIC data. Not advice, and nothing here places a real order.
    </p>
  );
}

export function ProbabilityBand({ item }: { item: Pick<SignalListItem, 'content' | 'withheld'> }) {
  const mp = item.content.modelProbability;
  if (item.withheld) return <span className="muted">Withheld (display rights)</span>;
  if (!mp) return <span className="muted">No model probability</span>;
  return (
    <span title={mp.method}>
      P(YES) {pct(mp.pYes)}{' '}
      <span className="muted">
        (band {pct(mp.low)}–{pct(mp.high)}, experimental)
      </span>
    </span>
  );
}

export function WatchToggle({
  propositionId,
  watched,
  onChange,
}: {
  propositionId: string;
  watched: boolean;
  onChange?: (w: boolean) => void;
}) {
  const [on, setOn] = useState(watched);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await api(`/watchlist/${encodeURIComponent(propositionId)}`, {
        method: 'PUT',
        body: { active: !on },
      });
      setOn(!on);
      onChange?.(!on);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="watch">
      <button
        type="button"
        className="btn btn-secondary"
        onClick={toggle}
        disabled={busy}
        aria-pressed={on}
        data-testid={`watch-${propositionId}`}
      >
        {on ? '★ Watching' : '☆ Watch'}
      </button>
      {error && (
        <span className="small neg" role="alert">
          The watchlist was not changed: {error}
        </span>
      )}
    </span>
  );
}

/** Per-venue comparison: each row uses only that venue's own book, fees and rules. */
export function VenueActions({
  actions,
  compact = false,
  label = 'Venue comparison',
}: {
  actions: ActionItem[];
  compact?: boolean;
  label?: string;
}) {
  if (!actions.length) return <p className="muted small">No venue listing could be evaluated.</p>;
  return (
    <TableScroll label={label} records>
      <table className="venue-table">
        <thead>
          <tr>
            <th scope="col">Venue</th>
            <th scope="col">Match</th>
            <th scope="col">Status</th>
            <th scope="col" className="num">
              Best ask
            </th>
            <th scope="col" className="num">
              Max entry
            </th>
            {!compact && (
              <th scope="col" className="num">
                Target
              </th>
            )}
            {!compact && (
              <th scope="col" className="num">
                Stop
              </th>
            )}
            {!compact && (
              <th scope="col" className="num">
                Fees / contract
              </th>
            )}
            {!compact && (
              <th scope="col" className="num">
                Edge / contract (cautious)
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {actions.map((a) => (
            <Fragment key={a.actionId}>
              <tr data-testid={`action-${a.venueId}`}>
                <td className="cell-key">{VENUE_LABEL[a.venueId] ?? a.venueId}</td>
                <td>
                  <Tag value={a.grade} />
                </td>
                <td>
                  <Tag value={a.status} />
                </td>
                <td className="num">{fmt(a.plan.entry?.bestAskAtGeneration ?? null)}</td>
                <td className="num">{fmt(a.plan.entry?.maxPrice ?? null)}</td>
                {!compact && <td className="num">{fmt(a.plan.exit?.targetPrice ?? null)}</td>}
                {!compact && <td className="num">{fmt(a.plan.stop?.price ?? null)}</td>}
                {!compact && (
                  <td className="num">{fmt(a.plan.costs?.expectedFeesPerUnit ?? null, 4)}</td>
                )}
                {!compact && (
                  <td className="num">
                    {fmt(a.plan.economics?.conservativeEdgePerUnit ?? null, 4)}
                  </td>
                )}
              </tr>
              {!compact && a.status !== 'ACTIONABLE' && a.plan.reasonCodes.length > 0 && (
                <tr className="row-note" data-testid={`why-${a.venueId}`}>
                  <td colSpan={9}>
                    <ReasonList codes={a.plan.reasonCodes} max={3} />
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

export function Gates({ publication }: { publication: Publication }) {
  const g = publication.gates;
  const rows: [string, string, string[]][] = [
    ['Source data rights', g.sourceData.state, g.sourceData.reasonCodes],
    ['Data quality', g.dataQuality.state, g.dataQuality.reasonCodes],
    ['Kill switch', g.killSwitch.state, g.killSwitch.reasonCodes],
    ['Strategy', g.strategy.state, g.strategy.reasonCodes],
  ];
  return (
    <TableScroll label="Publication gates">
      <table>
        <thead>
          <tr>
            <th scope="col">Gate</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, state, codes]) => (
            <tr key={name}>
              <td>
                {name}
                {codes.length > 0 && <ReasonList codes={codes} />}
              </td>
              <td>
                <Tag value={state} />
              </td>
            </tr>
          ))}
          <tr>
            <td>
              Your venue eligibility
              <div className="small muted">Never inferred from a public listing.</div>
            </td>
            <td>
              <Tag value="UNKNOWN" />
            </td>
          </tr>
          <tr>
            <td>
              Order routing
              <div className="small muted">
                No venue order routing exists in this release; entries are paper only.
              </div>
            </td>
            <td>
              <Tag value="FAIL" label="Not permitted" />
            </td>
          </tr>
          <tr>
            <td>
              Regulatory review
              <div className="small muted">Signal distribution has not had counsel review.</div>
            </td>
            <td>
              <Tag value="NOT_ASSESSED" label="Not assessed" />
            </td>
          </tr>
        </tbody>
      </table>
    </TableScroll>
  );
}

/** Estimate against price in one glance; scalp signals carry no probability and say so. */
export function SignalEstimate({
  s,
}: {
  s: Pick<SignalListItem, 'content' | 'withheld' | 'actions' | 'outcomeId'>;
}) {
  const mp = s.content.modelProbability;
  if (s.withheld || !mp)
    return (
      <p className="small">
        <ProbabilityBand item={s} />
      </p>
    );
  const estimate = estimateFor(mp, s.outcomeId);
  const ask = referenceAsk(s.actions);
  const gap = difference(estimate.value, ask?.price ?? null);
  return (
    <div>
      <ProbabilityScale estimate={estimate} market={ask?.price ?? null} axis={false} />
      <dl className="kv kv-end small">
        <dt>
          <i className="key key-est" /> Estimate, {s.outcomeId.toUpperCase()}
        </dt>
        <dd>
          <strong>{pct(estimate.value)}</strong>{' '}
          <span className="muted">
            ({pct(estimate.low)}–{pct(estimate.high)})
          </span>
        </dd>
        <dt>
          <i className="key key-mkt" /> Market ask, {s.outcomeId.toUpperCase()}
        </dt>
        <dd>{ask ? <strong>{pct(ask.price)}</strong> : 'none'}</dd>
        <dt>Difference before fees</dt>
        <dd>
          <strong>{gap ? points(gap) : '—'}</strong>
        </dd>
      </dl>
    </div>
  );
}

export function SignalCard({ s }: { s: SignalListItem }) {
  const actionable = s.actions.filter((a) => a.status === 'ACTIONABLE').length;
  return (
    <article className="card signal-card" data-testid="signal-card" data-state={s.state}>
      <div className="signal-head">
        <div>
          <Link href={`/signals/${s.signalId}`} className="signal-title">
            {s.title}
          </Link>
          <div className="row small">
            <Tag value={s.state} />
            <span>
              {STRATEGY_LABEL[s.strategy] ?? s.strategy}, {s.outcomeId.toUpperCase()} side
            </span>
            <span className="muted">
              v{s.version} · {timeLeft(s.content.expiresAt)}
            </span>
          </div>
        </div>
        <WatchToggle propositionId={s.propositionId} watched={s.watched} />
      </div>
      <div className="signal-body" data-single={!s.withheld && !s.content.modelProbability}>
        {(s.withheld || s.content.modelProbability) && <SignalEstimate s={s} />}
        {s.state === 'NO_TRADE' || s.withheld ? (
          <ReasonList codes={s.content.reasonCodes} max={3} />
        ) : (
          <div>
            <VenueActions
              actions={s.actions}
              compact
              label={`Venues for ${s.title}, ${STRATEGY_LABEL[s.strategy] ?? s.strategy}, buy ${s.outcomeId}, v${s.version}`}
            />
            <p className="small muted">
              Can be entered on {actionable} of {count(s.actions.length, 'venue listing')}
            </p>
          </div>
        )}
      </div>
      {s.myReportIds.length > 0 && (
        <p className="small">
          You have {count(s.myReportIds.length, 'paper position')} on this signal.
        </p>
      )}
    </article>
  );
}
