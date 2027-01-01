'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { EmptyState, ErrorNotice, KV, Loading, TableScroll, LoadFailure } from '@/components/ui';
import { ExperimentalNotice, ReasonList, Tag, WatchToggle } from '@/components/Signals';
import { dateTime, fmt, pct } from '@/lib/format';
import { count, readable } from '@/lib/labels';
import { useOnline } from '@/lib/online';
import { STRATEGY_LABEL, timeLeft, VENUE_LABEL } from '@/lib/intel';
import { useApi } from '@/lib/useApi';
import { PriceChart } from '@/components/PriceChart';
import { ProbabilityScale, Readout, ScaleLegend } from '@/components/Probability';
import type { SignalContent } from '@/lib/intel';

interface Detail {
  label: string;
  proposition: {
    proposition_id: string;
    kind: 'THRESHOLD' | 'BINARY_EVENT';
    title: string;
    category: string;
    asset_id: string | null;
    terms: Record<string, unknown>;
    observe_at: string;
    status: string;
    last_seen_at: string | null;
    watched: boolean;
    resolution: string | null;
    observed_value: string | null;
    observed_value_withheld: boolean;
    resolution_method: string | null;
    resolution_source: string | null;
    resolved_at: string | null;
  };
  listings: {
    listingId: string;
    venueId: string;
    marketId: string;
    versions: {
      version: number;
      wording: string;
      status: string;
      termsHash: string;
      recordedAt: string;
    }[];
    match: {
      grade: string;
      actionable: boolean;
      result: { reasons?: string[] };
      matcher_version: string;
    } | null;
    activity: {
      snapshotId: string;
      receivedAt: string;
      bid: string | null;
      ask: string | null;
    } | null;
    activityWithheld: boolean;
  }[];
  underlying: {
    instrumentId: string;
    kind: string;
    exchange: string;
    rights: 'ALLOW' | 'DENY';
    rightsReasonCodes: string[];
    snapshot: {
      asOf: string;
      stale: boolean;
      quality: string;
      issues: string[];
      lastClose: string | null;
      windowReturn: string | null;
      volPerBar: string | null;
    } | null;
  }[];
  signals: {
    signalId: string;
    strategy: string;
    outcomeId: string;
    state: string;
    version: number;
    expiresAt: string | null;
    withheld: boolean;
    modelProbability: { pYes: string; low: string; high: string } | null;
  }[];
}

interface SignalVersions {
  signal: { current_version: number };
  versions: { version: number; createdAt: string; withheld: boolean; content: SignalContent }[];
}

/** Estimate, reasoning and revisions, read from the newest live value signal for this event. */
function EstimatePanel({
  signals,
  listings,
}: {
  signals: Detail['signals'];
  listings: Detail['listings'];
}) {
  const best = signals.find((s) => !s.withheld && s.modelProbability);
  const d = useApi<SignalVersions>(best ? `/signals/${best.signalId}` : null);
  const mp = best?.modelProbability;
  // Only a listing with identical or reviewed-equivalent terms can be compared with the estimate.
  const listing = listings.find(
    (l) => l.activity?.ask && ['EXACT', 'EQUIVALENT'].includes(l.match?.grade ?? ''),
  );
  const ask = listing?.activity?.ask ?? null;
  const venue = listing ? (VENUE_LABEL[listing.venueId] ?? listing.venueId) : 'no comparable ask';
  if (!best || !mp)
    return (
      <section className="card" aria-labelledby="est-h">
        <h2 id="est-h">SYNODOS estimate</h2>
        <p>
          <strong>No current estimate for this event.</strong> The current model covers
          price-threshold events with usable reference data. It does not estimate other events yet.
        </p>
        {ask && (
          <p>
            The market ask for YES is <strong>{pct(ask)}</strong> ({fmt(ask)}, {venue}).
          </p>
        )}
      </section>
    );
  const versions = (d.data?.versions ?? []).filter(
    (v) => !v.withheld && v.content.modelProbability,
  );
  const c = versions.find((v) => v.version === d.data?.signal.current_version)?.content;
  const estimate = { value: mp.pYes, low: mp.low, high: mp.high };
  const evidence = (stance: string) => c?.evidence?.filter((e) => e.stance === stance) ?? [];
  return (
    <section className="card" aria-labelledby="est-h" data-testid="event-estimate">
      <div className="panel-head">
        <h2 id="est-h">SYNODOS estimate</h2>
        <Link href={`/signals/${best.signalId}`}>Full signal</Link>
      </div>
      <Readout
        estimate={estimate}
        market={ask}
        outcome="that it resolves YES"
        side="YES"
        marketNote={venue}
      />
      <ProbabilityScale estimate={estimate} market={ask} estimateName="SYNODOS estimate" />
      <ScaleLegend estimateName="SYNODOS estimate" marketName="Market ask, YES" />
      <ErrorNotice error={d.error} />
      {c && (
        <>
          <h3>What it rests on</h3>
          {(
            [
              ['SUPPORTS', 'Supports'],
              ['CONTRADICTS', 'Contradicts'],
              ['CONTEXT', 'Context'],
            ] as const
          ).map(([k, label]) =>
            evidence(k).length ? (
              <ul key={k} className="small">
                {evidence(k).map((e) => (
                  <li key={e.ref}>
                    <strong>{label}:</strong> {readable(e.text)}
                  </li>
                ))}
              </ul>
            ) : null,
          )}
          {evidence('SUPPORTS').length + evidence('CONTRADICTS').length === 0 && (
            <p className="small muted">
              The model recorded context only. It has no evidence for or against this outcome.
            </p>
          )}
          {!!c.invalidation?.length && (
            <>
              <h3>What would change it</h3>
              <ul className="small">
                {c.invalidation.map((x) => (
                  <li key={`${x.kind}-${x.value}`}>{x.text}</li>
                ))}
              </ul>
            </>
          )}
          <h3>Revisions</h3>
          <TableScroll label="Estimate revisions" records>
            <table>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col" className="num">
                    Estimate
                  </th>
                  <th scope="col" className="num">
                    Range
                  </th>
                  <th scope="col">Data quality</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.version}>
                    <td className="nowrap">{dateTime(v.createdAt)}</td>
                    <td className="num">{pct(v.content.modelProbability!.pYes)}</td>
                    <td className="num">
                      {pct(v.content.modelProbability!.low)}–{pct(v.content.modelProbability!.high)}
                    </td>
                    <td>{v.content.dataQuality.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          <p className="small muted">
            Method: {c.modelProbability?.method}. Experimental and uncalibrated, on synthetic data.
          </p>
        </>
      )}
    </section>
  );
}

export default function PropositionPage() {
  const { propositionId } = useParams<{ propositionId: string }>();
  const id = decodeURIComponent(propositionId);
  const d = useApi<Detail>(`/propositions/${encodeURIComponent(id)}`);
  const online = useOnline();
  if (d.loading && !d.data)
    return (
      <>
        <h1>Event</h1>
        <Loading />
      </>
    );
  if (d.error)
    return (
      <LoadFailure
        error={d.error}
        what="Event"
        back={['/discover', 'All events']}
        onRetry={d.reload}
      />
    );
  if (!d.data) return null;
  const { proposition: p, listings, underlying, signals } = d.data;
  const terms = p.terms;
  const chart = listings.find((l) => l.activity && l.versions[0]?.status !== 'DELISTED');
  return (
    <>
      <div className="page-head">
        <div>
          <p className="small">
            <Link href="/discover">← Discover</Link>
          </p>
          <h1>{p.title}</h1>
          <p className="small muted">
            {p.category} · {p.kind === 'BINARY_EVENT' ? 'binary event' : 'price threshold'} ·{' '}
            {d.data.label}
          </p>
        </div>
        <div className="row">
          <Link className="btn" href={`/analyse?event=${encodeURIComponent(p.proposition_id)}`}>
            Analyse
          </Link>
          <WatchToggle propositionId={p.proposition_id} watched={p.watched} />
        </div>
      </div>
      <ExperimentalNotice />
      {!online && (
        <p className="notice notice-error small" data-testid="detail-not-current">
          Offline: this page was loaded earlier and is not current.
        </p>
      )}

      <div className="split">
        <div className="stack">
          <EstimatePanel signals={signals} listings={listings} />
          {chart && (
            <section className="card">
              <PriceChart marketId={chart.marketId} />
              <p className="small muted">{VENUE_LABEL[chart.venueId] ?? chart.venueId}</p>
            </section>
          )}
          <section className="card" aria-labelledby="venues-h">
            <h2 id="venues-h">Venue comparison</h2>
            <p className="small muted">
              Each listing is matched against the event’s exact terms. Activity is shown only where
              that venue’s data may currently be displayed.
            </p>
            {listings.length === 0 ? (
              <EmptyState>No venue lists this event.</EmptyState>
            ) : (
              <TableScroll label="Venue comparison" records>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Venue</th>
                      <th scope="col">Listing (latest version)</th>
                      <th scope="col">Match</th>
                      <th scope="col">Best bid / ask (YES)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {listings.map((l) => {
                      const v = l.versions[0];
                      return (
                        <tr key={l.listingId} data-testid={`listing-${l.venueId}`}>
                          <td className="cell-key">{VENUE_LABEL[l.venueId] ?? l.venueId}</td>
                          <td className="cell-wide">
                            {v?.wording ?? '—'}
                            <div className="small muted">
                              v{v?.version ?? '?'} ·{' '}
                              {v?.status === 'DELISTED' ? 'delisted' : 'listed'}
                              {l.versions.length > 1 &&
                                ` · ${count(l.versions.length - 1, 'earlier version')} kept`}
                            </div>
                          </td>
                          <td className="cell-wide">
                            {l.match ? (
                              <Tag value={l.match.grade} />
                            ) : (
                              <span className="muted">—</span>
                            )}
                            {l.match?.result?.reasons?.length ? (
                              <ReasonList codes={l.match.result.reasons} max={3} />
                            ) : null}
                          </td>
                          <td>
                            {l.activityWithheld ? (
                              <span className="small muted">Withheld (venue display rights)</span>
                            ) : l.activity ? (
                              <>
                                {fmt(l.activity.bid)} / {fmt(l.activity.ask)}
                                <div className="small muted">
                                  as of {dateTime(l.activity.receivedAt)}
                                </div>
                              </>
                            ) : (
                              <span className="small muted">No snapshot yet</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </section>
          {underlying.length > 0 && (
            <section className="card" aria-labelledby="und-h">
              <h2 id="und-h">Underlying market context</h2>
              <TableScroll label="Underlying market context" records>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Instrument</th>
                      <th scope="col">Data quality</th>
                      <th scope="col">Last close</th>
                      <th scope="col">Window return</th>
                    </tr>
                  </thead>
                  <tbody>
                    {underlying.map((u) => (
                      <tr key={u.instrumentId} data-testid={`underlying-${u.instrumentId}`}>
                        <td className="cell-key">
                          {u.instrumentId}
                          <div className="small muted">
                            {u.kind.toLowerCase()} · {u.exchange}
                          </div>
                        </td>
                        {u.rights === 'DENY' ? (
                          <td colSpan={3} className="small muted">
                            Withheld: display rights for this source are not granted (
                            {u.rightsReasonCodes.join(', ') || 'no policy'}).
                          </td>
                        ) : u.snapshot ? (
                          <>
                            <td>
                              <Tag value={u.snapshot.stale ? 'STALE' : u.snapshot.quality} />
                              {u.snapshot.issues.length > 0 && (
                                <div className="small muted">{u.snapshot.issues.join(', ')}</div>
                              )}
                              <div className="small muted">as of {dateTime(u.snapshot.asOf)}</div>
                            </td>
                            <td>{fmt(u.snapshot.lastClose)}</td>
                            <td>{pct(u.snapshot.windowReturn, 2)}</td>
                          </>
                        ) : (
                          <td colSpan={3} className="small muted">
                            No feature snapshot yet.
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </section>
          )}
        </div>
        <div className="stack">
          <section className="card" aria-labelledby="res-h">
            <h2 id="res-h">Expiry and resolution</h2>
            <KV
              items={[
                ['Status', <Tag key="s" value={p.status} />],
                [
                  p.kind === 'BINARY_EVENT' ? 'Resolves' : 'Observed at',
                  `${dateTime(p.observe_at)} (${timeLeft(p.observe_at)})`,
                ],
                ...(p.kind === 'THRESHOLD'
                  ? ([
                      [
                        'Condition',
                        `${String(terms.referenceId)} ${terms.comparator === 'LT' ? '<' : '≥'} ${String(terms.threshold)}`,
                      ],
                      ['Oracle', String(terms.oracle ?? '—')],
                    ] as [string, string][])
                  : ([
                      ['Event', String(terms.event ?? '—')],
                      ['Resolution source', String(terms.resolutionSource ?? '—')],
                      ['If cancelled', String(terms.cancellationRule ?? '—')],
                    ] as [string, string][])),
                [
                  'Resolution',
                  p.resolution
                    ? `${p.resolution}${p.observed_value ? ` (observed ${fmt(p.observed_value)})` : p.observed_value_withheld ? ' (observed value withheld: no current display rights)' : ''} · ${p.resolution_method ?? ''} · synthetic`
                    : p.status === 'DISPUTED'
                      ? 'Disputed — no outcome is recorded until the dispute is settled'
                      : 'Not resolved',
                ],
              ]}
            />
          </section>
          <section className="card" aria-labelledby="sig-h">
            <h2 id="sig-h">Current signals</h2>
            {signals.length === 0 ? (
              <EmptyState>No current signals for this event.</EmptyState>
            ) : (
              <ul className="plain-list">
                {signals.map((s) => (
                  <li key={s.signalId} className="row wrap" data-testid="proposition-signal">
                    <Tag value={s.state} />
                    <Link href={`/signals/${s.signalId}?v=${s.version}`}>
                      {STRATEGY_LABEL[s.strategy] ?? s.strategy} · {s.outcomeId.toUpperCase()}
                    </Link>
                    {s.withheld ? (
                      <span className="small muted">Withheld (display rights)</span>
                    ) : s.modelProbability ? (
                      <span className="small">
                        estimate {pct(s.modelProbability.pYes)} YES (experimental)
                      </span>
                    ) : null}
                    {s.expiresAt && <span className="small muted">{timeLeft(s.expiresAt)}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {chart && p.status === 'ACTIVE' && (
            <section className="card" aria-labelledby="own-h">
              <h2 id="own-h">Your own view</h2>
              <p className="small muted">
                Record a forecast. It is locked when saved and scored when the market resolves.
              </p>
              <Link
                className="btn btn-secondary"
                href={`/probability?marketId=${encodeURIComponent(chart.marketId)}`}
              >
                Record a forecast
              </Link>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
