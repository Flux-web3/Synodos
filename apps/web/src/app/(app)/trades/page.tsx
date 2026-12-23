'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useState } from 'react';
import { LoadMore } from '@/components/Paging';
import { TradeHistory } from '@/components/TradeHistory';
import { EmptyState, ErrorNotice, Loading, StatusBadge, TableScroll } from '@/components/ui';
import { REASON_TEXT } from '@/lib/api';
import { dateTime } from '@/lib/format';
import type { DecisionItem } from '@/lib/types';
import { usePaged } from '@/lib/usePaged';

function DecisionLog() {
  const { items, hasMore, loading, error, loadMore } = usePaged<DecisionItem>(
    '/decisions?limit=50',
    useCallback((d: DecisionItem) => d.decisionId, []),
  );
  return (
    <section className="card" role="tabpanel" aria-label="Decision log">
      <p className="small muted">
        Rejected candidates are decisions, not trades: no order was created for them.
      </p>
      <ErrorNotice error={error} />
      {loading && !items.length ? (
        <Loading />
      ) : items.length ? (
        <>
          <TableScroll label="Decision log">
            <table aria-label="Decision log">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Decision</th>
                  <th scope="col">Purpose</th>
                  <th scope="col">Market</th>
                  <th scope="col">Reasons</th>
                  <th scope="col">Report</th>
                </tr>
              </thead>
              <tbody>
                {items.map((d) => (
                  <tr key={d.decisionId}>
                    <td>
                      <Link href={`/decisions/${d.decisionId}`}>{dateTime(d.createdAt)}</Link>
                    </td>
                    <td>
                      <StatusBadge status={d.classification} />
                    </td>
                    <td>
                      {d.purpose} · {d.engine}
                    </td>
                    <td className="small">
                      {d.marketId} / {d.outcomeId}
                    </td>
                    <td className="small">
                      {d.reasonCodes.length
                        ? d.reasonCodes.map((c) => <div key={c}>{REASON_TEXT[c] ?? c}</div>)
                        : '—'}
                      <div className="muted">Risk policy v{d.riskPolicyVersion}</div>
                    </td>
                    <td>{d.reportId ? <Link href={`/reports/${d.reportId}`}>Open</Link> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          <LoadMore hasMore={hasMore} loading={loading} onMore={loadMore} count={items.length} />
        </>
      ) : (
        !error && <EmptyState>No decisions yet.</EmptyState>
      )}
    </section>
  );
}

function Trades() {
  const params = useSearchParams();
  const [tab, setTab] = useState<'trades' | 'decisions'>(
    params.get('tab') === 'decisions' ? 'decisions' : 'trades',
  );
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Trade history</h1>
          <p className="muted">
            Executed paper trades, and every risk decision including rejected candidates.
          </p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === 'trades'}
          onClick={() => setTab('trades')}
        >
          Trades
        </button>
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === 'decisions'}
          onClick={() => setTab('decisions')}
        >
          Decision log
        </button>
      </div>
      {tab === 'trades' ? (
        <div role="tabpanel" aria-label="Trades">
          <TradeHistory />
        </div>
      ) : (
        <DecisionLog />
      )}
    </>
  );
}

export default function TradesPage() {
  return (
    <Suspense>
      <Trades />
    </Suspense>
  );
}
