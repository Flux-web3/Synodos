'use client';

import { useState } from 'react';
import { EmptyState, ErrorNotice, Loading } from '@/components/ui';
import { ExperimentalNotice, SignalCard } from '@/components/Signals';
import type { SignalListItem } from '@/lib/intel';
import { useApi } from '@/lib/useApi';

const FILTERS = [
  { key: 'actionable', label: 'Entry triggered', query: '?state=ENTRY_TRIGGERED' },
  { key: 'watch', label: 'Watching', query: '?state=WATCH' },
  { key: 'all', label: 'All live', query: '' },
  { key: 'notrade', label: 'No trade', query: '?state=NO_TRADE' },
] as const;

export default function SignalsPage() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('actionable');
  const [strategy, setStrategy] = useState<'' | 'PROBABILITY_VALUE' | 'PRICE_SCALP'>('');
  const base = FILTERS.find((f) => f.key === filter)!.query;
  const sep = base ? '&' : '?';
  const list = useApi<{ items: SignalListItem[]; killSwitchEngaged: boolean }>(
    `/signals${base}${strategy ? `${sep}strategy=${strategy}` : ''}`,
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
      {list.data?.killSwitchEngaged && (
        <div className="notice notice-error" role="alert" data-testid="kill-switch-banner">
          <strong>Kill switch engaged.</strong> No new actionable signals or paper entries until an
          operator releases it.
        </div>
      )}
      <div className="row filter-row" role="tablist" aria-label="Signal filter">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            className={`btn ${filter === f.key ? '' : 'btn-secondary'}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
        <label className="small">
          Strategy{' '}
          <select value={strategy} onChange={(e) => setStrategy(e.target.value as typeof strategy)}>
            <option value="">All</option>
            <option value="PROBABILITY_VALUE">Probability / value</option>
            <option value="PRICE_SCALP">Price scalp</option>
          </select>
        </label>
      </div>
      <ErrorNotice error={list.error} />
      {list.loading && !list.data ? (
        <Loading />
      ) : list.data && list.data.items.length === 0 ? (
        <EmptyState>
          No signals match this filter right now. Signals are regenerated every minute from the
          synthetic data feed.
        </EmptyState>
      ) : (
        <div className="signal-list">
          {list.data?.items.map((s) => (
            <SignalCard key={s.signalId} s={s} />
          ))}
        </div>
      )}
    </>
  );
}
