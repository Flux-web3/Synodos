'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import { ExitForm } from '@/components/ExitForm';
import { PortfolioBreakdown } from '@/components/PortfolioBreakdown';
import {
  EmptyState,
  ErrorNotice,
  ExecutionModelsNotice,
  Kpi,
  Loading,
  TableScroll,
} from '@/components/ui';
import { dateTime, fmt, money, signClass } from '@/lib/format';
import { coverageText, totalText, unpricedText } from '@/lib/portfolio';
import { label } from '@/lib/labels';
import type { Portfolio } from '@/lib/types';
import { useApi } from '@/lib/useApi';

export default function PortfolioPage() {
  const { data: p, error, loading, reload } = useApi<Portfolio>('/portfolio?breakdown=true');
  const [exiting, setExiting] = useState<string | null>(null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Portfolio</h1>
          <p className="muted">
            Simulated paper capital. Realized figures come from fills; unrealized figures are
            estimates.
          </p>
        </div>
        <Link className="btn btn-secondary" href="/probability">
          New paper trade
        </Link>
      </div>
      <ErrorNotice error={error} onRetry={reload} />
      {loading && !p ? (
        <Loading />
      ) : p ? (
        <>
          <ExecutionModelsNotice m={p.executionModels}>
            “Simulator version” below shows each on its own.
          </ExecutionModelsNotice>
          <div className="figures">
            <Kpi label="Paper cash" value={money(p.cash)} />
            <Kpi
              label="Net P&L (estimate)"
              value={totalText(p.netPnl)}
              tone={signClass(p.netPnl)}
              hint="Realized + unrealized"
            />
            <Kpi
              label="Realized P&L"
              value={money(p.realizedPnl)}
              tone={signClass(p.realizedPnl)}
              hint={`After ${money(p.feesPaid)} in fees`}
            />
            <Kpi
              label="Unrealized P&L (estimate)"
              value={totalText(p.unrealizedPnl.value)}
              tone={signClass(p.unrealizedPnl.value)}
              hint={coverageText(p.unrealizedPnl) ?? 'If sold into current bids, after exit fees'}
            />
          </div>
          <PortfolioBreakdown p={p} />
          <section className="card" aria-labelledby="positions-h">
            <h2 id="positions-h">Open positions</h2>
            {p.positions.length === 0 ? (
              <>
                <EmptyState>No open positions.</EmptyState>
                <p>
                  Open one from a <Link href="/signals">signal</Link>, or from your own estimate in
                  the <Link href="/probability">probability workspace</Link>.
                </p>
              </>
            ) : (
              <TableScroll label="Open positions" records>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Market</th>
                      <th scope="col">Outcome</th>
                      <th scope="col" className="num">
                        Qty
                      </th>
                      <th scope="col" className="num">
                        Cost basis
                      </th>
                      <th scope="col" className="num">
                        Value if sold now*
                      </th>
                      <th scope="col" className="num">
                        Unrealized*
                      </th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.positions.map((pos) => (
                      <Fragment key={pos.id}>
                        <tr>
                          <td className="cell-title">
                            <Link href={`/reports/${pos.report_id}`}>{pos.question}</Link>
                            <div className="small muted">
                              {label(pos.trade_type)} · opened {dateTime(pos.opened_at)}
                            </div>
                          </td>
                          <td>{pos.outcome_id.toUpperCase()}</td>
                          <td className="num">{fmt(pos.quantity, 0)}</td>
                          <td className="num">{money(pos.cost_basis)}</td>
                          <td className="num">
                            {pos.mark.kind === 'UNAVAILABLE' ? (
                              <>
                                Unavailable
                                <div className="small muted">{unpricedText(pos.mark.reason)}</div>
                              </>
                            ) : (
                              money(pos.mark.liquidationValue)
                            )}
                            {pos.mark.fullyLiquidatable === false && (
                              <div className="small muted">Partial valuation</div>
                            )}
                          </td>
                          <td className={`num ${signClass(pos.mark.unrealizedPnl)}`}>
                            {money(pos.mark.unrealizedPnl)}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              onClick={() =>
                                setExiting(exiting === pos.report_id ? null : pos.report_id)
                              }
                              aria-expanded={exiting === pos.report_id}
                            >
                              {exiting === pos.report_id ? 'Cancel' : 'Exit'}
                            </button>
                          </td>
                        </tr>
                        {exiting === pos.report_id && (
                          <tr>
                            <td colSpan={7}>
                              <ExitForm
                                reportId={pos.report_id}
                                openQuantity={fmt(pos.quantity, 0)}
                                bestBid={null}
                                onDone={() => {
                                  setExiting(null);
                                  reload();
                                }}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
            <p className="small muted">
              * Estimate: what selling into current executable bids would return after exit fees.
              Not a fill. All paper portfolios of all users share the same buyers, so each bid is
              counted once. When buyers want less than you hold, the rest is counted as $0 and
              marked as a partial valuation. As of {dateTime(p.snapshotAt)}.
            </p>
          </section>
          <section className="card" aria-labelledby="ledger-h">
            <h2 id="ledger-h">Recent ledger entries</h2>
            <TableScroll label="Recent ledger entries" records>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Type</th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                    <th scope="col" className="num">
                      Realized
                    </th>
                    <th scope="col">Memo</th>
                  </tr>
                </thead>
                <tbody>
                  {p.recentLedger.map((l) => (
                    <tr key={l.id}>
                      <td>{dateTime(l.created_at)}</td>
                      <td>{label(l.fee_type ?? l.entry_type)}</td>
                      <td className={`num ${signClass(l.amount)}`}>{money(l.amount)}</td>
                      <td className={`num ${signClass(l.realized_pnl)}`}>
                        {money(l.realized_pnl)}
                      </td>
                      <td className="small cell-wide">{l.memo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </section>
        </>
      ) : null}
    </>
  );
}
