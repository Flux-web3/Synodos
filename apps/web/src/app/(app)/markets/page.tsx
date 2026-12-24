'use client';

import { dec } from '@synodos/domain/decimal';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Filters, FilterSelect } from '@/components/Filters';
import { useDebounced } from '@/components/Paging';
import {
  EmptyState,
  ErrorNotice,
  Loading,
  StatusBadge,
  SyntheticDataNotice,
  TableScroll,
} from '@/components/ui';
import { dateTime, fmt } from '@/lib/format';
import { qs, VENUE_LABEL } from '@/lib/intel';
import { label } from '@/lib/labels';
import type { MarketListItem } from '@/lib/types';
import { useApi } from '@/lib/useApi';

type SortKey = 'question' | 'bestBid' | 'bestAsk' | 'spread' | 'closeTime';
const COLUMNS: [SortKey, string, boolean][] = [
  ['bestBid', 'YES bid', true],
  ['bestAsk', 'YES ask', true],
  ['spread', 'Spread', true],
  ['closeTime', 'Closes', false],
];

/** Missing values always sort last, in either direction. */
function sorted(items: MarketListItem[], key: SortKey, asc: boolean): MarketListItem[] {
  const value = (m: MarketListItem) =>
    key === 'question' || key === 'closeTime' ? (m[key] ?? null) : (m.quote?.[key] ?? null);
  const compare = (a: string, b: string) =>
    key === 'question' || key === 'closeTime' ? a.localeCompare(b) : dec(a).comparedTo(dec(b));
  return [...items].sort((x, y) => {
    const [a, b] = [value(x), value(y)];
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    return asc ? compare(a, b) : compare(b, a);
  });
}

export default function MarketsPage() {
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean } | null>(null);
  const q = useDebounced(search.trim(), 300);
  const { data, error, loading, reload } = useApi<{ items: MarketListItem[] }>(
    `/markets${qs({ category, status, search: q })}`,
  );
  const all = useApi<{ items: MarketListItem[] }>('/markets');
  const categories = [
    ...new Set((all.data?.items ?? []).map((m) => m.category).filter(Boolean)),
  ] as string[];
  const items = useMemo(
    () => (data ? (sort ? sorted(data.items, sort.key, sort.asc) : data.items) : []),
    [data, sort],
  );
  const labelOf = (key: SortKey) => COLUMNS.find(([k]) => k === key)?.[1] ?? 'Market';
  const header = (key: SortKey, label: string, num: boolean) => (
    <th
      key={key}
      scope="col"
      className={num ? 'num' : undefined}
      aria-sort={sort?.key === key ? (sort.asc ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        className="sort"
        onClick={() => setSort({ key, asc: sort?.key === key ? !sort.asc : true })}
      >
        {label}
        <span aria-hidden="true">{sort?.key === key ? (sort.asc ? ' ↑' : ' ↓') : ''}</span>
      </button>
    </th>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Markets</h1>
          <p className="muted">
            Individual venue listings with their own order book. One event can have several.
          </p>
        </div>
      </div>
      <SyntheticDataNotice />
      <Filters
        search={search}
        onSearch={setSearch}
        placeholder="Question text"
        active={[category, status].filter(Boolean).length}
      >
        <FilterSelect
          label="Category"
          value={category}
          onChange={setCategory}
          any="All"
          options={categories.map((c) => [c, c])}
        />
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          any="All"
          options={['OPEN', 'HALTED', 'CLOSED', 'RESOLVED'].map((x) => [x, x.toLowerCase()])}
        />
      </Filters>
      <ErrorNotice error={error} onRetry={reload} />
      <section className="card">
        {loading && !data ? (
          <Loading />
        ) : items.length ? (
          <>
            {/* The sortable headers are not shown on phones, so sorting gets its own control there. */}
            <div className="phone-only">
              <div className="field">
                <label htmlFor="sort-markets">Sort by</label>
                <select
                  id="sort-markets"
                  value={sort ? `${sort.key}:${sort.asc}` : ''}
                  onChange={(e) => {
                    const [key, asc] = e.target.value.split(':');
                    setSort(key ? { key: key as SortKey, asc: asc === 'true' } : null);
                  }}
                >
                  <option value="">Default order</option>
                  {(['question', ...COLUMNS.map(([k]) => k)] as SortKey[]).flatMap((k) => [
                    <option key={`${k}a`} value={`${k}:true`}>
                      {labelOf(k)},{' '}
                      {k === 'question'
                        ? 'A to Z'
                        : k === 'closeTime'
                          ? 'soonest first'
                          : 'lowest first'}
                    </option>,
                    <option key={`${k}d`} value={`${k}:false`}>
                      {labelOf(k)},{' '}
                      {k === 'question'
                        ? 'Z to A'
                        : k === 'closeTime'
                          ? 'latest first'
                          : 'highest first'}
                    </option>,
                  ])}
                </select>
              </div>
            </div>
            <TableScroll label="Markets" records>
              <table aria-label="Markets">
                <thead>
                  <tr>
                    {header('question', 'Market', false)}
                    {COLUMNS.map((c) => header(...c))}
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((m) =>
                    m.displayPermission !== 'ALLOW' ? (
                      <tr key={m.marketId}>
                        <td colSpan={6}>
                          <span className="badge badge-neutral">Data permission pending</span>{' '}
                          {m.venue} market. Showing it requires a written data-use grant for this
                          venue. This does not mean the market is unavailable.
                        </td>
                      </tr>
                    ) : (
                      <tr key={m.marketId}>
                        <td className="cell-title">
                          <Link href={`/markets/${m.marketId}`}>{m.question}</Link>
                          <div className="small muted">
                            {m.category} · {VENUE_LABEL[m.venue] ?? m.venue}
                            {m.instrumentFamily !== 'BINARY_OUTCOME' &&
                              ` · ${label(m.instrumentFamily)}`}
                          </div>
                        </td>
                        <td className="num">{fmt(m.quote?.bestBid)}</td>
                        <td className="num">{fmt(m.quote?.bestAsk)}</td>
                        <td className="num">{fmt(m.quote?.spread)}</td>
                        <td className="nowrap">{dateTime(m.closeTime)}</td>
                        <td>
                          <StatusBadge status={m.status ?? 'UNKNOWN'} />
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </TableScroll>
          </>
        ) : (
          !error && <EmptyState>No markets match these filters.</EmptyState>
        )}
      </section>
    </>
  );
}
