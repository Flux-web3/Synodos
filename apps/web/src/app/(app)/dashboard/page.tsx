'use client';

import Link from 'next/link';
import {
  EmptyState,
  ErrorNotice,
  ExecutionModelsNotice,
  Kpi,
  Loading,
  StatusBadge,
  SyntheticDataNotice,
  TableScroll,
} from '@/components/ui';
import { dateTime, money, signClass } from '@/lib/format';
import { coverageText, totalText } from '@/lib/portfolio';
import type { DecisionItem, Portfolio, ReportListItem } from '@/lib/types';
import { useApi } from '@/lib/useApi';

export default function DashboardPage() {
  const portfolio = useApi<Portfolio>('/portfolio');
  const reports = useApi<{ items: ReportListItem[] }>('/reports?limit=5');
  const decisions = useApi<{ items: DecisionItem[] }>('/decisions?limit=5');
  const signals = useApi<{ items: { signalId: string }[]; killSwitchEngaged: boolean }>(
    '/signals?state=ENTRY_TRIGGERED',
  );
  const alerts = useApi<{ unreadCount: number }>('/alerts?unread=true');
  const p = portfolio.data;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">
            Paper portfolio overview, recent trade reports and risk decisions.
          </p>
        </div>
      </div>
      <SyntheticDataNotice />
      <section className="card" data-testid="dashboard-signals">
        <h2>Signals</h2>
        <p>
          <strong>{signals.data ? signals.data.items.length : '…'}</strong> signal(s) with entry
          conditions met · <strong>{alerts.data ? alerts.data.unreadCount : '…'}</strong> unread
          alert(s){signals.data?.killSwitchEngaged ? ' · kill switch ENGAGED' : ''}.{' '}
          <Link href="/signals">Open signals</Link> · <Link href="/alerts">Alerts</Link>
        </p>
        <p className="small muted">Experimental signals on synthetic data; paper entries only.</p>
      </section>
      <ErrorNotice error={portfolio.error} />
      {portfolio.loading && !p ? (
        <Loading />
      ) : p ? (
        <>
          <ExecutionModelsNotice m={p.executionModels}>
            The <Link href="/portfolio">portfolio</Link> shows each version on its own.
          </ExecutionModelsNotice>
          <div className="grid grid-4">
            <Kpi
              label="Paper cash"
              value={money(p.cash)}
              hint={`Started with ${money(p.startingCash)} (simulated)`}
            />
            <Kpi
              label="Realized P&L (net of fees)"
              value={money(p.realizedPnl)}
              tone={signClass(p.realizedPnl)}
            />
            <Kpi
              label="Unrealized P&L (estimate)"
              value={totalText(p.unrealizedPnl.value)}
              tone={signClass(p.unrealizedPnl.value)}
              hint={coverageText(p.unrealizedPnl) ?? 'Executable-bid mark, net of exit fees'}
            />
            <Kpi
              label="Open positions"
              value={String(p.positions.length)}
              hint={`Fees paid ${money(p.feesPaid)}`}
            />
          </div>
        </>
      ) : null}

      <div className="grid grid-2">
        <section className="card" aria-labelledby="recent-reports">
          <div className="page-head">
            <h2 id="recent-reports">Recent trade reports</h2>
            <Link href="/reports">All reports</Link>
          </div>
          {reports.loading && !reports.data ? (
            <Loading />
          ) : reports.data?.items.length ? (
            <TableScroll label="Recent trade reports">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Market</th>
                    <th scope="col">Engine</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="num">
                      Realized
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {reports.data.items.map((r) => (
                    <tr key={r.reportId}>
                      <td>
                        <Link href={`/reports/${r.reportId}`}>{r.question}</Link>
                        <div className="small muted">{dateTime(r.createdAt)}</div>
                      </td>
                      <td>{r.engine}</td>
                      <td>
                        <StatusBadge status={r.status} />
                      </td>
                      <td className={`num ${signClass(r.realizedPnl)}`}>{money(r.realizedPnl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          ) : (
            <EmptyState>
              No paper trades yet. Start in the{' '}
              <Link href="/probability">Probability workspace</Link>.
            </EmptyState>
          )}
        </section>

        <section className="card" aria-labelledby="recent-decisions">
          <div className="page-head">
            <h2 id="recent-decisions">Recent risk decisions</h2>
            <Link href="/trades?tab=decisions">Decision log</Link>
          </div>
          {decisions.data?.items.length ? (
            <ul className="stack">
              {decisions.data.items.map((d) => (
                <li key={d.decisionId} className="row">
                  <StatusBadge status={d.decision} />
                  <span>
                    <Link href={`/decisions/${d.decisionId}`}>
                      {d.purpose} · {d.engine} · {d.marketId}
                    </Link>
                  </span>
                  {d.reasonCodes.length > 0 && (
                    <span className="small muted">{d.reasonCodes.join(', ')}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState>No decisions yet.</EmptyState>
          )}
        </section>
      </div>

      <section className="card" aria-labelledby="system-status">
        <h2 id="system-status">System status</h2>
        <dl className="kv">
          <div className="sr-contents">
            <dt>Execution mode</dt>
            <dd>PAPER only — no real-money execution path exists in this release</dd>
          </div>
          <div className="sr-contents">
            <dt>Market data</dt>
            <dd>Synthetic mock adapter (fictional markets)</dd>
          </div>
          <div className="sr-contents">
            <dt>Venue integrations</dt>
            <dd>
              None approved. Commercial data rights are pending for every venue — see{' '}
              <Link href="/settings#venues">venue permissions</Link>.
            </dd>
          </div>
          <div className="sr-contents">
            <dt>Research / AI</dt>
            <dd>Not integrated. Probabilities are user estimates and are labelled as such.</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
