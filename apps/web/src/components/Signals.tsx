'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { fmt, pct } from '@/lib/format';
import {
  reasonText,
  STRATEGY_LABEL,
  timeLeft,
  VENUE_LABEL,
  type ActionItem,
  type Publication,
  type SignalListItem,
} from '@/lib/intel';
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
          {reasonText(c)} <span className="mono small muted">({c})</span>
        </li>
      ))}
      {max && codes.length > max && <li className="muted">+{codes.length - max} more</li>}
    </ul>
  );
}

export function ExperimentalNotice() {
  return (
    <div className="notice notice-warn" role="note">
      <strong>Experimental, synthetic, paper only.</strong> Signals are generated from SYNTHETIC
      data by experimental models that have not been calibrated against real outcomes. They are not
      advice, and nothing here places a live order.
    </div>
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
    <>
      <button
        type="button"
        className={`btn ${on ? 'btn-secondary' : ''}`}
        onClick={toggle}
        disabled={busy}
        aria-pressed={on}
        data-testid={`watch-${propositionId}`}
      >
        {on ? '★ Watching' : '☆ Watch'}
      </button>
      {error && (
        <span role="alert" className="small">
          The watchlist was not changed: {error}
        </span>
      )}
    </>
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
    <TableScroll label={label}>
      <table className="venue-table">
        <thead>
          <tr>
            <th scope="col">Venue</th>
            <th scope="col">Match</th>
            <th scope="col">Status</th>
            <th scope="col">Best ask</th>
            <th scope="col">Max entry</th>
            {!compact && <th scope="col">Target</th>}
            {!compact && <th scope="col">Stop</th>}
            {!compact && <th scope="col">Fees / unit</th>}
            {!compact && <th scope="col">Edge / unit (cons.)</th>}
          </tr>
        </thead>
        <tbody>
          {actions.map((a) => (
            <tr key={a.actionId} data-testid={`action-${a.venueId}`}>
              <td>{VENUE_LABEL[a.venueId] ?? a.venueId}</td>
              <td>
                <Tag value={a.grade} />
              </td>
              <td>
                <Tag value={a.status} />
                {a.status !== 'ACTIONABLE' && !compact && (
                  <ReasonList codes={a.plan.reasonCodes} max={3} />
                )}
              </td>
              <td className="num">{fmt(a.plan.entry?.bestAskAtGeneration ?? null)}</td>
              <td className="num">{fmt(a.plan.entry?.maxPrice ?? null)}</td>
              {!compact && <td className="num">{fmt(a.plan.exit?.targetPrice ?? null)}</td>}
              {!compact && <td className="num">{fmt(a.plan.stop?.price ?? null)}</td>}
              {!compact && (
                <td className="num">{fmt(a.plan.costs?.expectedFeesPerUnit ?? null, 4)}</td>
              )}
              {!compact && (
                <td className="num">{fmt(a.plan.economics?.conservativeEdgePerUnit ?? null, 4)}</td>
              )}
            </tr>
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
            <th scope="col">Why</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, state, codes]) => (
            <tr key={name}>
              <td>{name}</td>
              <td>
                <Tag value={state} />
              </td>
              <td>
                {codes.length ? <ReasonList codes={codes} /> : <span className="muted">—</span>}
              </td>
            </tr>
          ))}
          <tr>
            <td>Your venue eligibility</td>
            <td>
              <Tag value="UNKNOWN" />
            </td>
            <td className="muted">Never inferred from a public listing.</td>
          </tr>
          <tr>
            <td>Order routing</td>
            <td>
              <Tag value="FAIL" label="Not permitted" />
            </td>
            <td className="muted">
              No venue order routing exists in this release; entries are paper only.
            </td>
          </tr>
          <tr>
            <td>Regulatory review</td>
            <td>
              <Tag value="NOT_ASSESSED" label="Not assessed" />
            </td>
            <td className="muted">Signal distribution has not had counsel review.</td>
          </tr>
        </tbody>
      </table>
    </TableScroll>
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
            <span className="badge badge-neutral">{STRATEGY_LABEL[s.strategy] ?? s.strategy}</span>
            <span className="badge badge-neutral">BUY {s.outcomeId.toUpperCase()}</span>
            <span className="muted">
              v{s.version} · {timeLeft(s.content.expiresAt)}
            </span>
          </div>
        </div>
        <WatchToggle propositionId={s.propositionId} watched={s.watched} />
      </div>
      <p className="small">
        <ProbabilityBand item={s} />
      </p>
      {s.state === 'NO_TRADE' || s.withheld ? (
        <ReasonList codes={s.content.reasonCodes} max={3} />
      ) : (
        <>
          <p className="small muted">
            {actionable} of {s.actions.length} venue listing(s) actionable
          </p>
          <VenueActions
            actions={s.actions}
            compact
            label={`Venues for ${s.title}, ${STRATEGY_LABEL[s.strategy] ?? s.strategy}, buy ${s.outcomeId}, v${s.version}`}
          />
        </>
      )}
      {s.myReportIds.length > 0 && (
        <p className="small">You have {s.myReportIds.length} paper position(s) on this signal.</p>
      )}
    </article>
  );
}
