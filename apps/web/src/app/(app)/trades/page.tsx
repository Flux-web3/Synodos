'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { TradeHistory } from '@/components/TradeHistory';
import { EmptyState, ErrorNotice, Loading, StatusBadge, TableScroll } from '@/components/ui';
import { REASON_TEXT } from '@/lib/api';
import { dateTime } from '@/lib/format';
import type { DecisionItem } from '@/lib/types';
import { useApi } from '@/lib/useApi';

function Trades() {
  const params = useSearchParams();
  const [tab, setTab] = useState<'trades' | 'decisions'>(
    params.get('tab') === 'decisions' ? 'decisions' : 'trades',
  );
  const decisions = useApi<{ items: DecisionItem[] }>(
    tab === 'decisions' ? '/decisions?limit=100' : null,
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
        <section className="card" role="tabpanel">
          <p className="small muted">
            Rejected candidates are decisions, not trades: no order was created for them.
            {decisions.data?.items.length === 100 && ' Only the latest 100 decisions are shown.'}
          </p>
          <ErrorNotice error={decisions.error} />
          {decisions.loading && !decisions.data ? (
            <Loading />
          ) : decisions.data?.items.length ? (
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
                  {decisions.data.items.map((d) => (
                    <tr key={d.decisionId}>
                      <td>{dateTime(d.createdAt)}</td>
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
                      <td>
                        {d.reportId ? <Link href={`/reports/${d.reportId}`}>Open</Link> : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          ) : (
            <EmptyState>No decisions yet.</EmptyState>
          )}
        </section>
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
