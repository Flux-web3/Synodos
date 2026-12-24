'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Filters, FilterSelect } from '@/components/Filters';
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
  timeLeft,
  VENUE_LABEL,
  type CatalogItem,
} from '@/lib/intel';
import { label, count } from '@/lib/labels';
import { usePaged } from '@/lib/usePaged';

const same = (xs: string[]): [string, string][] => xs.map((x) => [x, label(x)]);

function Discover() {
  const asked = useSearchParams().get('q') ?? '';
  const [search, setSearch] = useState(asked);
  useEffect(() => setSearch(asked), [asked]); // a header search while already on this page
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
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Discover</h1>
          <p className="muted">
            Events in the research catalogue, soonest first. Each venue listing is checked against
            the event’s exact terms.
          </p>
        </div>
      </div>
      <ExperimentalNotice />
      <Filters
        search={search}
        onSearch={setSearch}
        placeholder="Asset, event, category…"
        testId="discover-search"
        active={
          [category, venue, grade, horizon, liveOnly, status !== 'ACTIVE'].filter(Boolean).length
        }
      >
        <FilterSelect
          label="Category"
          value={category}
          onChange={setCategory}
          options={same(CATEGORIES)}
        />
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          any={null}
          options={PROPOSITION_STATUSES.map((o) => [o, o === 'ALL' ? 'All' : label(o)])}
        />
        <FilterSelect
          label="Venue"
          value={venue}
          onChange={setVenue}
          options={Object.entries(VENUE_LABEL)}
        />
        <FilterSelect
          label="Match grade"
          value={grade}
          onChange={setGrade}
          options={same(GRADES)}
        />
        <FilterSelect
          label="Horizon"
          value={horizon}
          onChange={setHorizon}
          options={same(HORIZONS)}
        />
        <label className="row">
          <input
            type="checkbox"
            checked={liveOnly}
            onChange={(e) => setLiveOnly(e.target.checked)}
          />
          With current signals
        </label>
      </Filters>
      <ErrorNotice error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={6} label="Loading events" />
      ) : list.items.length === 0 ? (
        <EmptyState unless={list.error}>
          No events match. Clear a filter, or <Link href="/analyse">analyse your own event</Link>.
        </EmptyState>
      ) : (
        <ul className="catalog" aria-label="Events">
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
              <div className="row small">
                <Tag value={p.status} />
                {p.resolution && (
                  <Tag value={`RESOLVED_${p.resolution}`} label={`Resolved ${p.resolution}`} />
                )}
                {p.entryTriggered > 0 && (
                  <Tag value="ENTRY_TRIGGERED" label={`${p.entryTriggered} entry triggered`} />
                )}
                <span className="muted">
                  {timeLeft(p.observeAt)}, {count(p.liveSignals, 'current signal')}
                </span>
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

export default function DiscoverPage() {
  return (
    <Suspense>
      <Discover />
    </Suspense>
  );
}
