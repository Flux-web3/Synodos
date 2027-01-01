'use client';

import Decimal from 'decimal.js';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { EmptyState, ErrorNotice, KV, LoadFailure, Loading, TableScroll } from '@/components/ui';
import {
  ExperimentalNotice,
  Gates,
  ProbabilityBand,
  ReasonList,
  Tag,
  VenueActions,
  WatchToggle,
} from '@/components/Signals';
import {
  estimateFor,
  ProbabilityScale,
  Readout,
  referenceAsk,
  ScaleLegend,
} from '@/components/Probability';
import { api } from '@/lib/api';
import { dateTime, fmt, isDecimalInput, money } from '@/lib/format';
import {
  STRATEGY_LABEL,
  timeLeft,
  VENUE_LABEL,
  type ActionItem,
  type Condition,
  type Publication,
  type SignalContent,
} from '@/lib/intel';
import { duration, label, readable } from '@/lib/labels';
import { useOnline } from '@/lib/online';
import { useApi } from '@/lib/useApi';
import { useIdempotentBody } from '@/lib/useIdempotentBody';

interface Detail {
  killSwitchEngaged: boolean;
  signal: {
    signal_id: string;
    strategy: string;
    proposition_id: string;
    title: string;
    outcome_id: string;
    state: string;
    current_version: number;
    watched: boolean;
  };
  versions: {
    version: number;
    contentHash: string;
    createdAt: string;
    withheld: boolean;
    content: SignalContent;
    publication: Publication;
  }[];
  actions: ActionItem[];
  events: {
    version: number;
    from_state: string | null;
    to_state: string;
    reason_codes: string[];
    actor: string;
    occurred_at: string;
  }[];
  myPaper: {
    report_id: string;
    version: number;
    action_id: string;
    status: string;
    created_at: string;
  }[];
}

function Conditions({ title, items }: { title: string; items?: Condition[] }) {
  return (
    <div>
      <h3>{title}</h3>
      {items && items.length ? (
        <ul>
          {items.map((c) => (
            <li key={`${c.kind}-${c.value}`}>{c.text}</li>
          ))}
        </ul>
      ) : (
        <p className="muted small">None</p>
      )}
    </div>
  );
}

function PaperEntry({
  signalId,
  action,
  plannedQuantity,
  onDone,
}: {
  signalId: string;
  action: ActionItem;
  plannedQuantity: string;
  onDone: () => void;
}) {
  const [quantity, setQuantity] = useState(plannedQuantity);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<{
    reportId: string;
    reportStatus: string;
    order: { status: string; filledQuantity: string; averageFillPrice: string | null };
  } | null>(null);
  const bodyFor = useIdempotentBody<{ idempotencyKey: string; quantity: string }>();
  const valid = isDecimalInput(quantity) && quantity !== '0';
  const online = useOnline();
  const resultRef = useRef<HTMLDivElement>(null);
  const qtyId = `qty-${action.actionId}`;
  // The form is replaced by the result: move focus there so keyboard and screen-reader users keep their place.
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const body = bodyFor(`${action.actionId}|${quantity}`, (idempotencyKey) => ({
        idempotencyKey,
        quantity,
      }));
      setResult(
        await api(`/signals/${signalId}/actions/${action.actionId}/paper-entry`, {
          method: 'POST',
          body,
        }),
      );
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  if (result)
    return (
      <div
        className="notice notice-info"
        role="status"
        data-testid="paper-entry-result"
        ref={resultRef}
        tabIndex={-1}
      >
        Paper order {result.order.status.replaceAll('_', ' ').toLowerCase()} — filled{' '}
        {result.order.filledQuantity} at {fmt(result.order.averageFillPrice)} (simulated).{' '}
        <Link href={`/reports/${result.reportId}`}>Open the Trade Decision Report</Link>
      </div>
    );
  return (
    <div className="paper-entry" data-testid={`paper-entry-${action.venueId}`}>
      <label>
        Quantity (contracts)
        <input
          inputMode="decimal"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value.trim())}
          aria-invalid={!valid}
          aria-describedby={valid ? undefined : `${qtyId}-error`}
        />
      </label>
      {!valid && (
        <p className="small neg" id={`${qtyId}-error`}>
          Enter a quantity greater than zero, using digits and an optional decimal point.
        </p>
      )}
      <p className="small muted">
        Limit {fmt(action.plan.entry?.limitPrice ?? null)} on{' '}
        {VENUE_LABEL[action.venueId] ?? action.venueId}, IOC. Max cost before fees{' '}
        {valid && action.plan.entry?.limitPrice
          ? money(new Decimal(quantity).times(action.plan.entry.limitPrice).toFixed())
          : '—'}
        . Risk controls re-check everything at submission; the simulator decides what fills. All
        paper portfolios of all users share the offers in the order book, first come, first served.
      </p>
      <label className="row small">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />{' '}
        I understand this is a simulated paper trade on synthetic data from an experimental signal.
      </label>
      <button
        type="button"
        className="btn"
        disabled={!valid || !confirmed || busy || !online}
        onClick={submit}
      >
        {busy ? 'Submitting…' : 'Open paper position'}
      </button>
      {!online && (
        <p className="small" role="status" data-testid="paper-entry-offline">
          You are offline: paper entry is disabled and nothing will be sent later.
        </p>
      )}
      <ErrorNotice error={error} />
    </div>
  );
}

export default function SignalDetailPage() {
  const { signalId } = useParams<{ signalId: string }>();
  const d = useApi<Detail>(`/signals/${signalId}`);
  const [venue, setVenue] = useState<string | null>(null);
  const requested = Number(useSearchParams().get('v') ?? '0');
  const online = useOnline();
  if (d.loading && !d.data)
    return (
      <>
        <h1>Signal</h1>
        <Loading />
      </>
    );
  if (d.error)
    return (
      <LoadFailure
        error={d.error}
        what="Signal"
        back={['/signals', 'All signals']}
        onRetry={d.reload}
      />
    );
  if (!d.data) return null;
  const { signal, versions, actions, events, myPaper } = d.data;
  const current = versions.find((v) => v.version === signal.current_version) ?? versions[0]!;
  const c = current.content;
  const currentActions = actions.filter((a) => a.version === signal.current_version);
  const actionable = currentActions.filter((a) => a.status === 'ACTIONABLE');
  const open =
    signal.state === 'ENTRY_TRIGGERED' &&
    !d.data.killSwitchEngaged &&
    Date.parse(c.expiresAt) > Date.now();
  const estimate =
    !current.withheld && c.modelProbability
      ? estimateFor(c.modelProbability, signal.outcome_id)
      : null;
  const ask = referenceAsk(currentActions);
  const chosen = actionable.find((a) => a.venueId === venue) ?? actionable[0];
  return (
    <>
      <div className="page-head">
        <div>
          <p className="small">
            <Link href="/signals">← Signals</Link>
          </p>
          <h1>{signal.title}</h1>
          <div className="row small">
            <Tag value={signal.state} />
            <span>
              {STRATEGY_LABEL[signal.strategy] ?? signal.strategy},{' '}
              {signal.outcome_id.toUpperCase()} side
            </span>
            <span className="muted">
              Version {signal.current_version} · {timeLeft(c.expiresAt)}
            </span>
          </div>
        </div>
        <div className="row">
          <Link
            className="btn btn-secondary"
            href={`/discover/${encodeURIComponent(signal.proposition_id)}`}
          >
            Open event
          </Link>
          <WatchToggle propositionId={signal.proposition_id} watched={signal.watched} />
        </div>
      </div>
      <ExperimentalNotice />
      {requested > 0 && requested < signal.current_version && (
        <div className="notice notice-warn" role="status" data-testid="version-banner">
          You opened version {requested} (for example from an alert). This signal has changed since:
          version {signal.current_version} is shown below, and only the current version can be used
          for a paper entry.
        </div>
      )}
      {!online && (
        <p className="notice notice-error small" data-testid="detail-not-current">
          Offline: this signal was loaded earlier and is not current. Paper entry is disabled.
        </p>
      )}

      <div className="split">
        <div className="stack">
          <section className="card" aria-labelledby="est-h">
            <h2 id="est-h">Estimate against the market</h2>
            {estimate ? (
              <>
                <Readout
                  estimate={estimate}
                  market={ask?.price ?? null}
                  outcome={`that ${signal.outcome_id.toUpperCase()} pays out`}
                  side={signal.outcome_id.toUpperCase()}
                  marketNote={ask?.venue ?? 'no ask available'}
                />
                <ProbabilityScale
                  estimate={estimate}
                  market={ask?.price ?? null}
                  estimateName="SYNODOS estimate"
                />
                <ScaleLegend
                  estimateName="SYNODOS estimate"
                  marketName={`Market ask, ${signal.outcome_id.toUpperCase()}`}
                />
                <p className="small muted">
                  Method: {c.modelProbability?.method}. Experimental and uncalibrated.
                </p>
              </>
            ) : (
              <>
                <ProbabilityBand item={{ content: c, withheld: current.withheld }} />
                {!current.withheld && signal.strategy === 'PRICE_SCALP' && (
                  <p className="small muted">
                    Price scalps follow a contract’s price path. They make no claim about how likely
                    the event is.
                  </p>
                )}
              </>
            )}
          </section>
          <section className="card" aria-labelledby="rules-h">
            <h2 id="rules-h">Entry, exit and what would invalidate it</h2>
            {current.withheld ? (
              <div className="notice notice-warn">
                Details are withheld because display rights for the data source are not granted.
              </div>
            ) : (
              <div className="grid grid-3">
                <Conditions title="Entry" items={c.entry} />
                <Conditions title="Exit" items={c.exit} />
                <Conditions title="Invalidation" items={c.invalidation} />
              </div>
            )}
            {c.reasonCodes.length > 0 && (
              <>
                <h3>Why not actionable</h3>
                <ReasonList codes={c.reasonCodes} />
              </>
            )}
          </section>

          <section className="card">
            <h2>Venues</h2>
            <p className="small muted">
              Each venue is priced only from its own order book, fee schedule and order rules.
              Listing found does not mean you are eligible on that venue, and no order can be routed
              to a venue in this release.
            </p>
            <VenueActions actions={currentActions} />
          </section>

          {!current.withheld && c.evidence && c.evidence.length > 0 && (
            <section className="card">
              <h2>Evidence</h2>
              <ul>
                {c.evidence.map((e) => (
                  <li key={e.ref}>
                    <strong>{label(e.stance)}:</strong> {readable(e.text)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card">
            <h2>History</h2>
            <TableScroll label="Signal history" records>
              <table>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Version</th>
                    <th scope="col">Change</th>
                    <th scope="col">By</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e, i) => (
                    <tr key={i}>
                      <td>{dateTime(e.occurred_at)}</td>
                      <td>v{e.version}</td>
                      <td>
                        {e.from_state
                          ? `${label(e.from_state)} → ${label(e.to_state)}`
                          : `Created: ${label(e.to_state).toLowerCase()}`}
                      </td>
                      <td className="mono small mono-words">{e.actor}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </section>
        </div>
        <div className="stack">
          <section className="card" aria-labelledby="paper-h">
            <h2 id="paper-h">Paper entry</h2>
            {myPaper.length > 0 && (
              <ul>
                {myPaper.map((p) => (
                  <li key={p.report_id}>
                    Your paper position (v{p.version}):{' '}
                    <Link href={`/reports/${p.report_id}`}>report</Link> ·{' '}
                    {label(p.status).toLowerCase()}
                  </li>
                ))}
              </ul>
            )}
            {!open ? (
              <EmptyState>
                {d.data.killSwitchEngaged
                  ? 'Paper entries are blocked: the kill switch is engaged.'
                  : signal.state === 'ENTRY_TRIGGERED'
                    ? 'The signal window has ended.'
                    : `Paper entry is only available while the signal is ENTRY TRIGGERED (now ${signal.state.replaceAll('_', ' ')}).`}
              </EmptyState>
            ) : !chosen ? (
              <EmptyState>No venue listing can be entered right now.</EmptyState>
            ) : (
              <>
                {actionable.length > 1 && (
                  <label className="small">
                    Venue{' '}
                    <select value={chosen.venueId} onChange={(e) => setVenue(e.target.value)}>
                      {actionable.map((a) => (
                        <option key={a.actionId} value={a.venueId}>
                          {VENUE_LABEL[a.venueId] ?? a.venueId} (max{' '}
                          {fmt(a.plan.entry?.maxPrice ?? null)})
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <PaperEntry
                  key={chosen.actionId}
                  signalId={signal.signal_id}
                  action={chosen}
                  plannedQuantity={chosen.plan.liquidity?.plannedQuantity ?? '10'}
                  onDone={d.reload}
                />
              </>
            )}
          </section>
          <section className="card">
            <h2>Signal details</h2>
            <KV
              items={[
                [
                  'Data quality',
                  <span key="q">
                    {c.dataQuality.state}
                    {c.dataQuality.issueCodes.length
                      ? ` (${c.dataQuality.issueCodes.join(', ')})`
                      : ''}
                  </span>,
                ],
                ['Data', `${c.provenance.dataClass} · ${c.provenance.sources.join(', ')}`],
                ['Expires', dateTime(c.expiresAt)],
                ['Max hold', duration(c.maxHoldSeconds)],
                [
                  'Content hash',
                  <span key="h" className="mono small">
                    {current.contentHash.slice(0, 16)}…
                  </span>,
                ],
              ]}
            />
          </section>
          <section className="card">
            <h2>Publication gates</h2>
            <Gates publication={current.publication} />
          </section>
        </div>
      </div>
    </>
  );
}
