'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useState } from 'react';
import { LoadMore } from '@/components/Paging';
import { TradeHistory } from '@/components/TradeHistory';
import { EmptyState, ErrorNotice, Loading, StatusBadge, TableScroll } from '@/components/ui';
import { REASON_TEXT } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { label } from '@/lib/labels';
import type { DecisionItem } from '@/lib/types';
import { usePaged } from '@/lib/usePaged';

function DecisionLog() {
  const { items, hasMore, loading, error, loadMore, reload } = usePaged<DecisionItem>(
    '/decisions?limit=50',
    useCallback((d: DecisionItem) => d.decisionId, []),
  );
  return (
    <section className="card" role="tabpanel" aria-label="Decision log">
      <p className="small muted">
        Rejected candidates are decisions, not trades: no order was created for them.
      </p>
      <ErrorNotice error={error} onRetry={reload} />
      {loading && !items.length ? (
        <Loading />
      ) : items.length ? (
        <>
          <TableScroll label="Decision log" records>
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
                      {label(d.purpose)}, {label(d.engine).toLowerCase()}
                    </td>
                    <td className="cell-key">
                      <Link href={`/markets/${encodeURIComponent(d.marketId)}`}>{d.marketId}</Link>,{' '}
                      {d.outcomeId.toUpperCase()}
                    </td>
                    <td className="small cell-wide">
                      {d.reasonCodes.length
                        ? d.reasonCodes.map((c) => <div key={c}>{REASON_TEXT[c] ?? label(c)}</div>)
                        : 'All checks passed'}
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
        <EmptyState unless={error}>
          No decisions yet. Each paper entry or exit you submit is logged here.
        </EmptyState>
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
