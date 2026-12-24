'use client';

import Link from 'next/link';
import { useMemo, useState, type FormEvent } from 'react';
import { ReportTable } from '@/components/ReportTable';
import { EmptyState, ErrorNotice, Loading } from '@/components/ui';
import { label } from '@/lib/labels';
import type { ReportListItem } from '@/lib/types';
import { useApi } from '@/lib/useApi';

const STATUSES = [
  'OPEN',
  'CLOSING',
  'CLOSED',
  'SETTLED',
  'UNFILLED',
  'CANCELLED',
  'FAILED',
  'RECONCILIATION_REQUIRED',
  'PENDING_EXECUTION',
];
const TYPES = [
  'PROBABILITY_VALUE',
  'SCALP_MOMENTUM',
  'ORDER_BOOK_IMBALANCE',
  'VOLATILITY_BREAKOUT',
  'LOW_PRICE_MOMENTUM_SCALP',
  'LOW_PRICE_MEAN_REVERSION_SCALP',
];

export default function ReportsPage() {
  const [filters, setFilters] = useState({
    status: '',
    engine: '',
    tradeType: '',
    from: '',
    to: '',
  });
  const [applied, setApplied] = useState(filters);
  const query = useMemo(() => {
    const q = new URLSearchParams({ limit: '200' });
    if (applied.status) q.set('status', applied.status);
    if (applied.engine) q.set('engine', applied.engine);
    if (applied.tradeType) q.set('tradeType', applied.tradeType);
    if (applied.from) q.set('from', new Date(`${applied.from}T00:00:00`).toISOString());
    if (applied.to) q.set('to', new Date(`${applied.to}T23:59:59`).toISOString());
    return `/reports?${q.toString()}`;
  }, [applied]);
  const { data, error, loading, reload } = useApi<{ items: ReportListItem[] }>(query);
  const set = (k: keyof typeof filters) => (e: { target: { value: string } }) =>
    setFilters({ ...filters, [k]: e.target.value });

  function apply(e: FormEvent) {
    e.preventDefault();
    setApplied(filters);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Trade reports</h1>
          <p className="muted">
            Every paper trade has an immutable report frozen before its order was submitted.
          </p>
        </div>
        <a className="btn btn-secondary" href="/api/reports/export.csv">
          Export history (CSV)
        </a>
      </div>
      <form className="card" onSubmit={apply} aria-label="Filter reports">
        <div className="filters-more">
          <div className="field field-inline">
            <label htmlFor="f-status">Status</label>
            <select id="f-status" value={filters.status} onChange={set('status')}>
              <option value="">All</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </select>
          </div>
          <div className="field field-inline">
            <label htmlFor="f-engine">Engine</label>
            <select id="f-engine" value={filters.engine} onChange={set('engine')}>
              <option value="">All</option>
              <option value="PROBABILITY">Probability</option>
              <option value="SCALP">Scalp</option>
            </select>
          </div>
          <div className="field field-inline">
            <label htmlFor="f-type">Trade type</label>
            <select id="f-type" value={filters.tradeType} onChange={set('tradeType')}>
              <option value="">All</option>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {label(t)}
                </option>
              ))}
            </select>
          </div>
          <div className="field field-inline">
            <label htmlFor="f-from">From</label>
            <input id="f-from" type="date" value={filters.from} onChange={set('from')} />
          </div>
          <div className="field field-inline">
            <label htmlFor="f-to">To</label>
            <input id="f-to" type="date" value={filters.to} onChange={set('to')} />
          </div>
          <button className="btn btn-secondary" type="submit">
            Apply
          </button>
        </div>
      </form>
      <ErrorNotice error={error} onRetry={reload} />
      <section className="card">
        {loading && !data ? (
          <Loading />
        ) : data?.items.length ? (
          <ReportTable items={data.items} />
        ) : (
          <EmptyState unless={error}>
            {Object.values(applied).some(Boolean) ? (
              'No reports match these filters.'
            ) : (
              <>
                No reports yet. One is created with every paper trade.{' '}
                <Link href="/probability">Open the probability workspace</Link>.
              </>
            )}
          </EmptyState>
        )}
      </section>
    </>
  );
}
