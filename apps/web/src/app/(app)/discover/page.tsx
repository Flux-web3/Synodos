'use client';

import Link from 'next/link';
import { useState } from 'react';
import { EmptyState, ErrorNotice } from '@/components/ui';
import { LoadMore, SkeletonList, useDebounced } from '@/components/Paging';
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
      <ErrorNotice error={list.error} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={6} label="Loading propositions" />
      ) : list.items.length === 0 ? (
        <EmptyState>No propositions match these filters.</EmptyState>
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
                    <Link href={`/discover/${encodeURIComponent(p.propositionId)}`}>{p.title}</Link>
                  </h2>
                  <p className="small muted">
                    {p.category} · {p.kind === 'BINARY_EVENT' ? 'binary event' : 'price threshold'}{' '}
                    · {p.kind === 'BINARY_EVENT' ? 'resolves' : 'observed'} {dateTime(p.observeAt)}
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
