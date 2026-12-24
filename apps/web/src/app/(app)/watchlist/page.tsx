'use client';

import Link from 'next/link';
import { EmptyState, ErrorNotice, TableScroll } from '@/components/ui';
import { LoadMore, SkeletonList } from '@/components/Paging';
import { ExperimentalNotice, SignalEstimate, Tag, WatchToggle } from '@/components/Signals';
import { dateTime } from '@/lib/format';
import { timeLeft, VENUE_LABEL, type CatalogItem, type SignalListItem } from '@/lib/intel';
import { count } from '@/lib/labels';
import { useApi } from '@/lib/useApi';
import { usePaged } from '@/lib/usePaged';

/** The event's current estimate against its price, from the same signal the event page reads. */
function WatchedEstimate({ propositionId }: { propositionId: string }) {
  const { data, error, loading } = useApi<{ items: SignalListItem[] }>(
    `/signals?proposition=${encodeURIComponent(propositionId)}&strategy=PROBABILITY_VALUE&limit=1`,
  );
  const s = data?.items[0];
  if (loading && !data) return <p className="small muted">Loading estimate…</p>;
  if (error) return <p className="small muted">The estimate could not be loaded.</p>;
  if (!s) return <p className="small muted">No current SYNODOS estimate.</p>;
  return <SignalEstimate s={s} />;
}

export default function WatchlistPage() {
  const list = usePaged<CatalogItem>(
    '/propositions?watched=true&status=ALL&limit=20',
    (p) => p.propositionId,
  );
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Watchlist</h1>
          <p className="muted">
            Events you follow, soonest first. Alerts cover only these events, and only once you{' '}
            <Link href="/alerts">turn them on</Link>.
          </p>
        </div>
      </div>
      <ExperimentalNotice />
      <ErrorNotice error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={3} label="Loading watchlist" />
      ) : list.items.length === 0 ? (
        <EmptyState unless={list.error}>
          You are not watching anything yet. <Link href="/discover">Find an event</Link> and choose
          ☆ Watch.
        </EmptyState>
      ) : (
        list.items.map((p) => (
          <article
            key={p.propositionId}
            className="card"
            data-testid={`proposition-${p.propositionId}`}
          >
            <div className="signal-head">
              <div>
                <h2>
                  <Link href={`/discover/${encodeURIComponent(p.propositionId)}`}>{p.title}</Link>
                </h2>
                <p className="small muted">
                  {p.kind === 'BINARY_EVENT' ? 'Resolves' : 'Observed'} {dateTime(p.observeAt)} (
                  {timeLeft(p.observeAt)})
                  {p.resolution ? ` · resolved ${p.resolution} (synthetic)` : ''} ·{' '}
                  {count(p.liveSignals, 'current signal')}
                </p>
              </div>
              <WatchToggle propositionId={p.propositionId} watched={p.watched} />
            </div>
            <div className="signal-body">
              <WatchedEstimate propositionId={p.propositionId} />
              <TableScroll label={`Listings for ${p.title}`} records>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Venue</th>
                      <th scope="col">Listing wording</th>
                      <th scope="col">Match</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.listings.map((l) => (
                      <tr key={l.listingId}>
                        <td className="cell-key">{VENUE_LABEL[l.venueId] ?? l.venueId}</td>
                        <td className="cell-wide">
                          {l.wording}
                          {l.status === 'DELISTED' && (
                            <span className="small muted"> (delisted)</span>
                          )}
                        </td>
                        <td>
                          {l.grade ? <Tag value={l.grade} /> : <span className="muted">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </div>
          </article>
        ))
      )}
      {list.items.length > 0 && (
        <LoadMore
          hasMore={list.hasMore}
          loading={list.loading}
          onMore={list.loadMore}
          count={list.items.length}
        />
      )}
    </>
  );
}
