'use client';

import Link from 'next/link';
import { useCallback, useState, type FormEvent } from 'react';
import { LoadMore } from '@/components/Paging';
import { ReportTable } from '@/components/ReportTable';
import { EmptyState, ErrorNotice, ExecutionModelsNotice, Loading } from '@/components/ui';
import { money, signClass } from '@/lib/format';
import { label } from '@/lib/labels';
import { HISTORY_FILTERS, NO_FILTERS, RESULT_TEXT, historyQuery } from '@/lib/history';
import type { ExecutionModels, HistoryFacets, HistoryTotals, ReportListItem } from '@/lib/types';
import { useApi } from '@/lib/useApi';
import { usePaged } from '@/lib/usePaged';

const UNATTRIBUTED = '~unattributed';
const optionText = (v: string) => (v === UNATTRIBUTED ? 'Unattributed' : v);

function Select({
  id,
  text,
  value,
  options,
  names = {},
  disabled,
  onChange,
}: {
  id: string;
  text: string;
  value: string;
  options: readonly string[];
  names?: Record<string, string>;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div className="field field-inline">
      <label htmlFor={id}>{text}</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {names[o] ?? optionText(o)}
          </option>
        ))}
      </select>
    </div>
  );
}

function Totals({ t }: { t: HistoryTotals }) {
  return (
    <dl className="kv" aria-label="Totals of the matching trades">
      <dt>Matching trades</dt>
      <dd>{t.reports}</dd>
      <dt>Still open</dt>
      <dd>{t.openPositions}</dd>
      <dt>Realized P&L after fees</dt>
      <dd className={signClass(t.realizedPnl)}>{money(t.realizedPnl)}</dd>
      <dt>of which corrections</dt>
      <dd>{money(t.corrections)}</dd>
      <dt>Fees</dt>
      <dd>{money(t.feesPaid)}</dd>
    </dl>
  );
}

/** Mounted once per set of filters, so rows and totals never belong to different filters. */
function Results({ query }: { query: string }) {
  const { items, meta, hasMore, loading, error, loadMore, reload } = usePaged<ReportListItem>(
    `/reports?${query}`,
    useCallback((r: ReportListItem) => r.reportId, []),
  );
  const totals = meta.totals as HistoryTotals | undefined;
  return (
    <section className="card stack" aria-label="Matching trades">
      <ErrorNotice error={error} onRetry={reload} />
      <ExecutionModelsNotice m={meta.executionModels as ExecutionModels | undefined}>
        Filter by simulator version to see one at a time.
      </ExecutionModelsNotice>
      {totals && <Totals t={totals} />}
      {!totals ? (
        loading && <Loading />
      ) : items.length ? (
        <>
          <ReportTable items={items} />
          <LoadMore hasMore={hasMore} loading={loading} onMore={loadMore} count={items.length} />
        </>
      ) : (
        <EmptyState unless={error}>
          {query ? (
            'No trades match these filters.'
          ) : (
            <>
              No paper trades yet. Start from a <Link href="/signals">signal</Link> or your own
              estimate in the <Link href="/probability">probability workspace</Link>.
            </>
          )}
        </EmptyState>
      )}
    </section>
  );
}

export function TradeHistory() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [query, setQuery] = useState('');
  const facets = useApi<{ facets: HistoryFacets }>('/reports?limit=1&facets=true').data?.facets;
  const set = (k: keyof typeof NO_FILTERS) => (value: string) =>
    setFilters((f) => ({ ...f, [k]: value, ...(k === 'strategy' && { strategyVersion: '' }) }));

  function apply(e: FormEvent) {
    e.preventDefault();
    setQuery(historyQuery(filters));
  }

  return (
    <>
      <form className="card stack" onSubmit={apply} aria-label="Filter trades">
        <div className="filters-more">
          <Select
            id="f-result"
            text="Result"
            value={filters.result}
            options={Object.keys(RESULT_TEXT)}
            names={RESULT_TEXT}
            onChange={set('result')}
          />
          <Select
            id="f-venue"
            text="Venue"
            value={filters.venue}
            options={facets?.venue ?? []}
            onChange={set('venue')}
          />
          <Select
            id="f-category"
            text="Category at entry"
            value={filters.category}
            options={facets?.category ?? []}
            onChange={set('category')}
          />
          <Select
            id="f-strategy"
            text="Strategy"
            value={filters.strategy}
            options={facets?.strategy.map((s) => s.id) ?? []}
            onChange={set('strategy')}
          />
          <Select
            id="f-version"
            text="Strategy version"
            value={filters.strategyVersion}
            options={facets?.strategy.find((s) => s.id === filters.strategy)?.versions ?? []}
            disabled={!filters.strategy}
            onChange={set('strategyVersion')}
          />
          <Select
            id="f-model"
            text="Simulator version"
            value={filters.executionModel}
            options={facets?.executionModel ?? []}
            onChange={set('executionModel')}
          />
          {HISTORY_FILTERS.map(([k, text, options]) => (
            <Select
              key={k}
              id={`f-${k}`}
              text={text}
              value={filters[k]}
              options={options}
              names={Object.fromEntries(options.map((o) => [o, label(o)]))}
              onChange={set(k)}
            />
          ))}
          <div className="field field-inline">
            <label htmlFor="f-from">Opened from</label>
            <input
              id="f-from"
              type="date"
              value={filters.from}
              onChange={(e) => set('from')(e.target.value)}
            />
          </div>
          <div className="field field-inline">
            <label htmlFor="f-to">Opened up to</label>
            <input
              id="f-to"
              type="date"
              value={filters.to}
              onChange={(e) => set('to')(e.target.value)}
            />
          </div>
        </div>
        <div className="row">
          <button className="btn" type="submit">
            Apply
          </button>
          <a className="btn btn-secondary" href={`/api/reports/export.csv${query && `?${query}`}`}>
            {query ? 'Export matching trades (CSV)' : 'Export all trades (CSV)'}
          </a>
        </div>
        <p className="small muted">
          Paper trades only. Dates select trades by when they were opened; profit and loss covers
          the whole trade, including later settlement corrections. The export holds every matching
          trade, not only those shown.
        </p>
      </form>
      <Results key={query} query={query} />
    </>
  );
}
