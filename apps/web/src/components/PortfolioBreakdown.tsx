'use client';

import { useState } from 'react';
import { EmptyState, TableScroll } from '@/components/ui';
import { money, signClass } from '@/lib/format';
import { totalText } from '@/lib/portfolio';
import type { Portfolio, PortfolioGroup } from '@/lib/types';

const VIEWS = [
  ['venue', 'Venue'],
  ['market', 'Market'],
  ['strategy', 'Strategy'],
  ['executionModel', 'Simulator version'],
] as const;

/** Results of old and new simulator versions in one figure. */
const mixed = (g: PortfolioGroup) =>
  g.executionModels.length > 1 && (
    <div className="small muted">{g.executionModels.length} simulator versions</div>
  );

function Cells({ g }: { g: PortfolioGroup }) {
  return (
    <>
      <td className={`num ${signClass(g.netPnl)}`}>{totalText(g.netPnl)}</td>
      <td className={`num ${signClass(g.realizedPnl)}`}>{money(g.realizedPnl)}</td>
      <td className={`num ${signClass(g.unrealizedPnl)}`}>
        {totalText(g.unrealizedPnl)}
        {g.unpricedPositions > 0 && (
          <div className="small muted">
            {g.unpricedPositions} of {g.openPositions} without a price
          </div>
        )}
        {g.unpricedPositions === 0 && g.partiallyPricedPositions > 0 && (
          <div className="small muted">Partial valuation</div>
        )}
      </td>
      <td className="num">{g.reports}</td>
      <td className="num">{g.openPositions}</td>
      <td className="num">{money(g.feesPaid)}</td>
      <td className={`num ${signClass(g.corrections)}`}>{money(g.corrections)}</td>
    </>
  );
}

export function PortfolioBreakdown({ p }: { p: Portfolio }) {
  const [view, setView] = useState<(typeof VIEWS)[number][0]>('venue');
  const [open, setOpen] = useState<string | null>(null);
  if (!p.breakdown) return null;
  const label = VIEWS.find(([v]) => v === view)![1];
  const rows = p.breakdown[view];
  return (
    <section className="card" aria-labelledby="breakdown-h">
      <h2 id="breakdown-h">Profit and loss by {label.toLowerCase()}</h2>
      <div className="row breakdown-nav" role="group" aria-label="Group profit and loss by">
        {VIEWS.map(([v, text]) => (
          <button
            key={v}
            type="button"
            className={`btn ${v === view ? '' : 'btn-secondary'}`}
            aria-pressed={v === view}
            onClick={() => setView(v)}
          >
            {text}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <EmptyState>No trades yet.</EmptyState>
      ) : (
        <TableScroll label={`Profit and loss by ${label.toLowerCase()}`} records>
          <table>
            <thead>
              <tr>
                <th scope="col">{label}</th>
                <th scope="col" className="num">
                  Net P&amp;L
                </th>
                <th scope="col" className="num">
                  Realized
                </th>
                <th scope="col" className="num">
                  Unrealized*
                </th>
                <th scope="col" className="num">
                  Trades
                </th>
                <th scope="col" className="num">
                  Open
                </th>
                <th scope="col" className="num">
                  Fees (included)
                </th>
                <th scope="col" className="num">
                  Corrections (included)
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.flatMap((g) => {
                const id = g.key ?? '';
                const versions =
                  view === 'strategy'
                    ? (g as PortfolioGroup & { versions: PortfolioGroup[] }).versions
                    : null;
                const expanded = versions !== null && open === id;
                return [
                  <tr key={`g:${id}`}>
                    <td className="cell-title">
                      {g.label}
                      {view === 'executionModel' && g.key === p.executionModels.current && (
                        <div className="small muted">Used for new trades</div>
                      )}
                      {view !== 'executionModel' && mixed(g)}
                      {versions && (
                        <div>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            aria-expanded={expanded}
                            aria-label={`${expanded ? 'Hide' : 'Show'} versions of ${g.label}`}
                            onClick={() => setOpen(expanded ? null : id)}
                          >
                            {expanded ? 'Hide versions' : `Versions (${versions.length})`}
                          </button>
                        </div>
                      )}
                    </td>
                    <Cells g={g} />
                  </tr>,
                  ...(expanded ? versions : []).map((v) => (
                    <tr key={`v:${id}:${v.key ?? ''}`}>
                      <td className="cell-title muted">
                        {v.key === null ? 'Unknown version' : `Version ${v.label}`}
                        {mixed(v)}
                      </td>
                      <Cells g={v} />
                    </tr>
                  )),
                ];
              })}
            </tbody>
            <tfoot>
              <tr>
                <td className="cell-title">
                  <strong>Portfolio</strong>
                </td>
                <Cells
                  g={{
                    key: null,
                    label: 'Portfolio',
                    executionModels: p.executionModels.models,
                    reports: rows.reduce((n, g) => n + g.reports, 0),
                    openPositions: p.unrealizedPnl.openPositions,
                    unpricedPositions: p.unrealizedPnl.unpricedPositions,
                    partiallyPricedPositions: p.unrealizedPnl.partiallyPricedPositions,
                    realizedPnl: p.realizedPnl,
                    unrealizedPnl: p.unrealizedPnl.value,
                    netPnl: p.netPnl,
                    feesPaid: p.feesPaid,
                    corrections: p.corrections,
                    openCostBasis: '0',
                  }}
                />
              </tr>
            </tfoot>
          </table>
        </TableScroll>
      )}
      <p className="small muted">
        Net P&amp;L = realized + unrealized. Fees and settlement corrections are already inside
        these figures. If one open position has no price, its group and the portfolio show no
        unrealized or net figure.
      </p>
    </section>
  );
}
