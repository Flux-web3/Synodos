'use client';

import { useState } from 'react';
import { EmptyState, ErrorNotice } from '@/components/ui';
import { LoadMore, SkeletonList, useDebounced } from '@/components/Paging';
import { ExperimentalNotice, SignalCard } from '@/components/Signals';
import { dateTime } from '@/lib/format';
import { CATEGORIES, GRADES, HORIZONS, qs, VENUE_LABEL, type SignalListItem } from '@/lib/intel';
import { useOnline } from '@/lib/online';
import { usePaged } from '@/lib/usePaged';

const FILTERS = [
  { key: 'actionable', label: 'Entry triggered', state: 'ENTRY_TRIGGERED', live: 'true' },
  { key: 'watch', label: 'Watching', state: 'WATCH', live: 'true' },
  { key: 'all', label: 'All live', state: undefined, live: 'true' },
  { key: 'notrade', label: 'No trade', state: 'NO_TRADE', live: 'true' },
  { key: 'history', label: 'History', state: undefined, live: 'false' },
] as const;

export default function SignalsPage() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('actionable');
  const [strategy, setStrategy] = useState('');
  const [category, setCategory] = useState('');
  const [venue, setVenue] = useState('');
  const [grade, setGrade] = useState('');
  const [horizon, setHorizon] = useState('');
  const [quality, setQuality] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 300);
  const f = FILTERS.find((x) => x.key === filter)!;
  const list = usePaged<SignalListItem>(
    `/signals${qs({ state: f.state, live: f.live, strategy, category, venue, grade, horizon, quality, q: q || undefined, limit: '20' })}`,
    (s) => s.signalId,
  );
  const online = useOnline();
  const sel = (label: string, v: string, set: (x: string) => void, opts: [string, string][]) => (
    <label className="small">
      {label}{' '}
      <select value={v} onChange={(e) => set(e.target.value)} aria-label={label}>
        <option value="">All</option>
        {opts.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Signals</h1>
          <p className="muted">
            Research signals with an explicit entry, exit, invalidation, maximum hold and expiry,
            each evaluated separately on every matched venue.
          </p>
        </div>
      </div>
      <ExperimentalNotice />
      {list.meta.killSwitchEngaged === true && (
        <div className="notice notice-error" role="alert" data-testid="kill-switch-banner">
          <strong>Kill switch engaged.</strong> No new actionable signals or paper entries until an
          operator releases it.
        </div>
      )}
      <div className="row filter-row" role="tablist" aria-label="Signal filter">
        {FILTERS.map((x) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            aria-selected={filter === x.key}
            className={`btn ${filter === x.key ? '' : 'btn-secondary'}`}
            onClick={() => setFilter(x.key)}
          >
            {x.label}
          </button>
        ))}
      </div>
      <form className="filters card" role="search" onSubmit={(e) => e.preventDefault()}>
        <label className="grow">
          <span className="small">Search</span>
          <input
            type="search"
            value={search}
            maxLength={120}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Asset, event…"
          />
        </label>
        {sel('Strategy', strategy, setStrategy, [
          ['PROBABILITY_VALUE', 'Probability / value'],
          ['PRICE_SCALP', 'Price scalp'],
        ])}
        {sel(
          'Category',
          category,
          setCategory,
          CATEGORIES.map((c) => [c, c]),
        )}
        {sel('Venue', venue, setVenue, Object.entries(VENUE_LABEL))}
        {sel(
          'Match grade',
          grade,
          setGrade,
          GRADES.map((g) => [g, g]),
        )}
        {sel(
          'Horizon',
          horizon,
          setHorizon,
          HORIZONS.map((h) => [h, h]),
        )}
        {sel('Data quality', quality, setQuality, [
          ['OK', 'OK'],
          ['DEGRADED', 'Degraded'],
          ['UNUSABLE', 'Unusable'],
        ])}
      </form>
      {!online && list.loadedAt && (
        <p className="notice notice-error small" data-testid="signals-not-current">
          Offline: these signals were loaded at {dateTime(new Date(list.loadedAt).toISOString())}{' '}
          and are not current. States, prices and expiries may have changed.
        </p>
      )}
      <ErrorNotice error={list.error} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={5} label="Loading signals" />
      ) : list.items.length === 0 ? (
        <EmptyState>
          No signals match this filter right now. Signals are regenerated every minute from the
          synthetic data feed.
        </EmptyState>
      ) : (
        <div className={`signal-list${online ? '' : ' not-current'}`}>
          {list.items.map((s) => (
            <SignalCard key={s.signalId} s={s} />
          ))}
        </div>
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
