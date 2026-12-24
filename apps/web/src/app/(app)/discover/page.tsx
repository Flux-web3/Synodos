'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { EmptyState } from '@/components/ui';
import { LoadFailure, LoadMore, SkeletonList, useDebounced } from '@/components/Paging';
import { ExperimentalNotice, Tag, WatchToggle } from '@/components/Signals';
import { dateTime } from '@/lib/format';
import {
  CATEGORIES,
  GRADES,
  HORIZONS,
  PROPOSITION_STATUSES,
  qs,
  VENUE_LABEL,
  type CatalogItem,
} from '@/lib/intel';
import { usePaged } from '@/lib/usePaged';

export default function DiscoverPage() {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [venue, setVenue] = useState('');
  const [grade, setGrade] = useState('');
  const [horizon, setHorizon] = useState('');
  const [liveOnly, setLiveOnly] = useState(false);
  const q = useDebounced(search.trim(), 300);
  const path = `/propositions${qs({
    q: q || undefined,
    category,
    status,
    venue,
    grade,
    horizon,
    signals: liveOnly ? 'live' : undefined,
    limit: '20',
  })}`;
  const list = usePaged<CatalogItem>(path, (p) => p.propositionId);
  // Items of other filters must not stand below the new ones as if they were the answer.
  const failed = list.error !== null && !list.current;
  const results = useRef<HTMLElement>(null);
  const retried = useRef(false);
  const retry = (load: () => void) => () => {
    retried.current = true;
    load();
  };
  // After a successful retry its button is gone: whoever used the keyboard continues at the results.
  useEffect(() => {
    if (list.error || !retried.current) return;
    retried.current = false;
    if (document.activeElement === document.body) results.current?.focus();
  }, [list.error]);
  const select = (
    label: string,
    value: string,
    set: (v: string) => void,
    options: string[],
    any = 'Any',
    render: (o: string) => string = (o) => o,
  ) => (
    <label className="small">
      {label}{' '}
      <select value={value} onChange={(e) => set(e.target.value)} aria-label={label}>
        {any && <option value="">{any}</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {render(o)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Discover</h1>
          <p className="muted">
            Every canonical proposition in the synthetic research universe, with each venue listing
            matched against its terms. Only EXACT or reviewed EQUIVALENT listings can ever be
            actionable.
          </p>
        </div>
      </div>
      <ExperimentalNotice />
      <form className="filters card" role="search" onSubmit={(e) => e.preventDefault()}>
        <label className="grow">
          <span className="small">Search</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Asset, event, category…"
            maxLength={120}
            data-testid="discover-search"
          />
        </label>
        {select('Category', category, setCategory, CATEGORIES)}
        {select('Status', status, setStatus, PROPOSITION_STATUSES, '', (o) =>
          o === 'ALL' ? 'All' : o.toLowerCase(),
        )}
        {select('Venue', venue, setVenue, ['mock', 'mock_alt'], 'Any', (o) => VENUE_LABEL[o] ?? o)}
        {select('Match grade', grade, setGrade, GRADES)}
        {select('Horizon', horizon, setHorizon, HORIZONS)}
        <label className="row small">
          <input
            type="checkbox"
            checked={liveOnly}
            onChange={(e) => setLiveOnly(e.target.checked)}
          />
          With live signals
        </label>
      </form>
      <section ref={results} tabIndex={-1} aria-label="Results" aria-busy={list.loading}>
        {/* Loading, failed, empty, filled, and filled up to a point: never two of them at once. */}
        {failed ? (
          <LoadFailure error={list.error} loading={list.loading} onRetry={retry(list.reload)}>
            The propositions could not be loaded. This does not mean that there are none.
          </LoadFailure>
        ) : list.loading && list.items.length === 0 ? (
          <SkeletonList rows={6} label="Loading propositions" />
        ) : list.items.length === 0 ? (
          <div role="status">
            <EmptyState>No propositions match these filters.</EmptyState>
          </div>
        ) : (
          <ul className="catalog" aria-label="Propositions">
            {list.items.map((p) => (
              <li
                key={p.propositionId}
                className="card catalog-item"
                data-testid={`proposition-${p.propositionId}`}
              >
                <div className="signal-head">
                  <div>
                    <h2>
                      <Link href={`/discover/${encodeURIComponent(p.propositionId)}`}>
                        {p.title}
                      </Link>
                    </h2>
                    <p className="small muted">
                      {p.category} ·{' '}
                      {p.kind === 'BINARY_EVENT' ? 'binary event' : 'price threshold'} ·{' '}
                      {p.kind === 'BINARY_EVENT' ? 'resolves' : 'observed'} {dateTime(p.observeAt)}
                    </p>
                  </div>
                  <WatchToggle propositionId={p.propositionId} watched={p.watched} />
                </div>
                <div className="row wrap small">
                  <Tag value={p.status} />
                  {p.resolution && (
                    <Tag value={`RESOLVED_${p.resolution}`} label={`Resolved ${p.resolution}`} />
                  )}
                  {p.entryTriggered > 0 && (
                    <Tag value="ENTRY_TRIGGERED" label={`${p.entryTriggered} entry triggered`} />
                  )}
                  <span className="muted">{p.liveSignals} live signal(s)</span>
                  {p.listings.map((l) => (
                    <span key={l.listingId} className="listing-chip">
                      {VENUE_LABEL[l.venueId] ?? l.venueId}:{' '}
                      {l.status === 'DELISTED' ? 'delisted' : (l.grade ?? 'unmatched')}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!failed &&
          list.items.length > 0 &&
          (list.error ? (
            <LoadFailure error={list.error} loading={list.loading} onRetry={retry(list.loadMore)}>
              Only the first {list.items.length} propositions are shown. The next ones could not be
              loaded.
            </LoadFailure>
          ) : (
            <LoadMore
              hasMore={list.hasMore}
              loading={list.loading}
              onMore={list.loadMore}
              count={list.items.length}
            />
          ))}
      </section>
    </>
  );
}
