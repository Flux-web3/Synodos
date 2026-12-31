'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { EmptyState, ErrorNotice, KV, Loading, TableScroll } from '@/components/ui';
import { ExperimentalNotice, ReasonList, Tag, WatchToggle } from '@/components/Signals';
import { dateTime, fmt } from '@/lib/format';
import { useOnline } from '@/lib/online';
import { STRATEGY_LABEL, timeLeft, VENUE_LABEL } from '@/lib/intel';
import { useApi } from '@/lib/useApi';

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

export default function PropositionPage() {
  const { propositionId } = useParams<{ propositionId: string }>();
  const id = decodeURIComponent(propositionId);
  const d = useApi<Detail>(`/propositions/${encodeURIComponent(id)}`);
  const online = useOnline();
  if (d.loading && !d.data)
    return (
      <>
        <h1>Proposition</h1>
        <Loading />
      </>
    );
  if (d.error)
    return (
      <>
        <h1>Proposition</h1>
        <ErrorNotice error={d.error} />
      </>
    );
  if (!d.data) return null;
  const { proposition: p, listings, underlying, signals } = d.data;
  const terms = p.terms;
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
        <WatchToggle propositionId={p.proposition_id} watched={p.watched} />
      </div>
      <ExperimentalNotice />
      {!online && (
        <p className="notice notice-error small" data-testid="detail-not-current">
          Offline: this page was loaded earlier and is not current.
        </p>
      )}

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

      <section className="card" aria-labelledby="venues-h">
        <h2 id="venues-h">Venue comparison</h2>
        <p className="small muted">
          Each listing is matched against the canonical terms. Activity is shown only where that
          venue’s data may currently be displayed.
        </p>
        {listings.length === 0 ? (
          <EmptyState>No venue lists this proposition.</EmptyState>
        ) : (
          <TableScroll label="Venue comparison">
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
                      <td>{VENUE_LABEL[l.venueId] ?? l.venueId}</td>
                      <td>
                        {v?.wording ?? '—'}
                        <div className="small muted">
                          v{v?.version ?? '?'} · {v?.status === 'DELISTED' ? 'delisted' : 'listed'}
                          {l.versions.length > 1 &&
                            ` · ${l.versions.length - 1} earlier version(s) kept`}
                        </div>
                      </td>
                      <td>
                        {l.match ? <Tag value={l.match.grade} /> : <span className="muted">—</span>}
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

      <section className="card" aria-labelledby="sig-h">
        <h2 id="sig-h">Live signals</h2>
        {signals.length === 0 ? (
          <EmptyState>No live signals for this proposition right now.</EmptyState>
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
                    model P(YES) {s.modelProbability.pYes} [{s.modelProbability.low}–
                    {s.modelProbability.high}] (experimental)
                  </span>
                ) : null}
                {s.expiresAt && <span className="small muted">{timeLeft(s.expiresAt)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {underlying.length > 0 && (
        <section className="card" aria-labelledby="und-h">
          <h2 id="und-h">Underlying market context</h2>
          <TableScroll label="Underlying market context">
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
                    <td>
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
                        <td>{u.snapshot.windowReturn ?? '—'}</td>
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
    </>
  );
}
