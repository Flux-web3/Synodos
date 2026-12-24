'use client';

import { useState } from 'react';
import { Filters, FilterSelect } from '@/components/Filters';
import { EmptyState, ErrorNotice } from '@/components/ui';
import { LoadMore, SkeletonList, useDebounced } from '@/components/Paging';
import { ExperimentalNotice, SignalCard } from '@/components/Signals';
import { dateTime } from '@/lib/format';
import {
  CATEGORIES,
  GRADES,
  HORIZONS,
  qs,
  STRATEGY_LABEL,
  VENUE_LABEL,
  type SignalListItem,
} from '@/lib/intel';
import { useOnline } from '@/lib/online';
import { label } from '@/lib/labels';
import { usePaged } from '@/lib/usePaged';

const FILTERS = [
  { key: 'actionable', label: 'Entry triggered', state: 'ENTRY_TRIGGERED', live: 'true' },
  { key: 'watch', label: 'Watching', state: 'WATCH', live: 'true' },
  { key: 'all', label: 'All current', state: undefined, live: 'true' },
  { key: 'notrade', label: 'No trade', state: 'NO_TRADE', live: 'true' },
  { key: 'history', label: 'History', state: undefined, live: 'false' },
] as const;

const same = (xs: string[]): [string, string][] => xs.map((x) => [x, label(x)]);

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
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Signals</h1>
          <p className="muted">
            Where the engine’s estimate or a price path meets explicit entry rules, checked venue by
            venue. Each signal states its exit, invalidation and expiry.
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
      <div className="tabs" role="tablist" aria-label="Signal filter">
        {FILTERS.map((x) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            aria-selected={filter === x.key}
            className="tab"
            onClick={() => setFilter(x.key)}
          >
            {x.label}
          </button>
        ))}
      </div>
      <Filters
        search={search}
        onSearch={setSearch}
        placeholder="Asset, event…"
        active={[strategy, category, venue, grade, horizon, quality].filter(Boolean).length}
      >
        <FilterSelect
          label="Strategy"
          value={strategy}
          onChange={setStrategy}
          any="All"
          options={Object.entries(STRATEGY_LABEL)}
        />
        <FilterSelect
          label="Category"
          value={category}
          onChange={setCategory}
          any="All"
          options={same(CATEGORIES)}
        />
        <FilterSelect
          label="Venue"
          value={venue}
          onChange={setVenue}
          any="All"
          options={Object.entries(VENUE_LABEL)}
        />
        <FilterSelect
          label="Match grade"
          value={grade}
          onChange={setGrade}
          any="All"
          options={same(GRADES)}
        />
        <FilterSelect
          label="Horizon"
          value={horizon}
          onChange={setHorizon}
          any="All"
          options={same(HORIZONS)}
        />
        <FilterSelect
          label="Data quality"
          value={quality}
          onChange={setQuality}
          any="All"
          options={[
            ['OK', 'OK'],
            ['DEGRADED', 'Degraded'],
            ['UNUSABLE', 'Unusable'],
          ]}
        />
      </Filters>
      {!online && list.loadedAt && (
        <p className="notice notice-error small" data-testid="signals-not-current">
          Offline: these signals were loaded at {dateTime(new Date(list.loadedAt).toISOString())}{' '}
          and are not current. States, prices and expiries may have changed.
        </p>
      )}
      <ErrorNotice error={list.error} onRetry={list.reload} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={5} label="Loading signals" />
      ) : list.items.length === 0 ? (
        <EmptyState unless={list.error}>
          No signals match right now. They are recalculated every minute from the synthetic feed;
          “All current” shows everything the engine is tracking.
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
