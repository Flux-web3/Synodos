'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  EmptyState,
  ErrorNotice,
  Loading,
  StatusBadge,
  SyntheticDataNotice,
  TableScroll,
} from '@/components/ui';
import { dateTime, fmt } from '@/lib/format';
import type { MarketListItem } from '@/lib/types';
import { useApi } from '@/lib/useApi';

export default function MarketsPage() {
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (category) q.set('category', category);
    if (status) q.set('status', status);
    if (submittedSearch) q.set('search', submittedSearch);
    const s = q.toString();
    return `/markets${s ? `?${s}` : ''}`;
  }, [category, status, submittedSearch]);
  const { data, error, loading } = useApi<{ items: MarketListItem[] }>(query);
  const all = useApi<{ items: MarketListItem[] }>('/markets');
  const categories = [
    ...new Set((all.data?.items ?? []).map((m) => m.category).filter(Boolean)),
  ] as string[];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Market discovery</h1>
          <p className="muted">Browse markets, inspect executable prices and open a workspace.</p>
        </div>
      </div>
      <SyntheticDataNotice />
      <form
        className="card row"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmittedSearch(search.trim());
        }}
      >
        <div className="field">
          <label htmlFor="search">Search</label>
          <input
            id="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Question text"
          />
        </div>
        <div className="field">
          <label htmlFor="category">Category</label>
          <select id="category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="status">Status</label>
          <select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {['OPEN', 'HALTED', 'CLOSED', 'RESOLVED'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
        <button className="btn btn-secondary" type="submit">
          Apply
        </button>
      </form>
      <ErrorNotice error={error} />
      <section className="card">
        {loading && !data ? (
          <Loading />
        ) : data?.items.length ? (
          <TableScroll label="Markets">
            <table aria-label="Markets">
              <thead>
                <tr>
                  <th scope="col">Market</th>
                  <th scope="col">Category</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">
                    YES bid
                  </th>
                  <th scope="col" className="num">
                    YES ask
                  </th>
                  <th scope="col" className="num">
                    Spread
                  </th>
                  <th scope="col">Closes</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((m) =>
                  m.displayPermission !== 'ALLOW' ? (
                    <tr key={m.marketId}>
                      <td colSpan={7}>
                        <span className="badge badge-neutral">Data permission pending</span>{' '}
                        {m.venue} market — display requires a written data-use grant for this venue.
                        This does not mean the market is unavailable.
                      </td>
                    </tr>
                  ) : (
                    <tr key={m.marketId}>
                      <td>
                        <Link href={`/markets/${m.marketId}`}>{m.question}</Link>
                        <div className="small muted">
                          {m.instrumentFamily} · {m.dataClass}
                        </div>
                      </td>
                      <td>{m.category}</td>
                      <td>
                        <StatusBadge status={m.status ?? 'UNKNOWN'} />
                      </td>
                      <td className="num">{fmt(m.quote?.bestBid)}</td>
                      <td className="num">{fmt(m.quote?.bestAsk)}</td>
                      <td className="num">{fmt(m.quote?.spread)}</td>
                      <td>{dateTime(m.closeTime)}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </TableScroll>
        ) : (
          <EmptyState>No markets match these filters.</EmptyState>
        )}
      </section>
    </>
  );
}
