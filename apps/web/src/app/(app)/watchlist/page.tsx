'use client';

import Link from 'next/link';
import { EmptyState, ErrorNotice, TableScroll } from '@/components/ui';
import { LoadMore, SkeletonList } from '@/components/Paging';
import { ExperimentalNotice, Tag, WatchToggle } from '@/components/Signals';
import { dateTime } from '@/lib/format';
import { timeLeft, VENUE_LABEL, type CatalogItem } from '@/lib/intel';
import { usePaged } from '@/lib/usePaged';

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
      <ErrorNotice error={list.error} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={3} label="Loading watchlist" />
      ) : list.items.length === 0 ? (
        <EmptyState>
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
                  {p.resolution ? ` · resolved ${p.resolution} (synthetic)` : ''} · {p.liveSignals}{' '}
                  live signal(s)
                </p>
              </div>
              <WatchToggle propositionId={p.propositionId} watched={p.watched} />
            </div>
            <TableScroll label={`Listings for ${p.title}`}>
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
                      <td>{VENUE_LABEL[l.venueId] ?? l.venueId}</td>
                      <td>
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
