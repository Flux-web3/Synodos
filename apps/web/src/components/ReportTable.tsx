import Link from 'next/link';
import { dateTime, fmt, money, signClass } from '@/lib/format';
import { RESULT_TEXT } from '@/lib/history';
import type { ReportListItem } from '@/lib/types';
import { StatusBadge, TableScroll } from './ui';

export function ReportTable({ items }: { items: ReportListItem[] }) {
  return (
    <TableScroll label="Trade reports">
      <table aria-label="Trade reports">
        <thead>
          <tr>
            <th scope="col">Opened</th>
            <th scope="col">Market</th>
            <th scope="col">Engine / type</th>
            <th scope="col">Venue / category</th>
            <th scope="col">Strategy</th>
            <th scope="col">Status</th>
            <th scope="col">Result</th>
            <th scope="col" className="num">
              Entry filled
            </th>
            <th scope="col" className="num">
              Open qty
            </th>
            <th scope="col" className="num">
              Realized P&L
            </th>
            <th scope="col" className="num">
              Fees
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.reportId}>
              <td>{dateTime(r.createdAt)}</td>
              <td>
                <Link href={`/reports/${r.reportId}`}>{r.question}</Link>
                <div className="small muted">
                  {r.outcomeId.toUpperCase()} · <span className="badge badge-paper">PAPER</span>
                </div>
              </td>
              <td>
                {r.engine}
                <div className="small muted">{r.tradeType}</div>
              </td>
              <td>
                {r.venue}
                <div className="small muted">{r.category ?? 'Unattributed'}</div>
              </td>
              <td>
                {r.strategyId ?? 'Unattributed'}
                <div className="small muted">{r.strategyVersion && `v${r.strategyVersion}`}</div>
              </td>
              <td>
                <StatusBadge status={r.status} />
              </td>
              <td>{RESULT_TEXT[r.result] ?? r.result}</td>
              <td className="num">{fmt(r.entryFilledQuantity, 0)}</td>
              <td className="num">{fmt(r.openQuantity, 0)}</td>
              <td className={`num ${signClass(r.realizedPnl)}`}>
                {money(r.realizedPnl)}
                {r.corrections !== '0' && (
                  <div className="small muted">corrected by {money(r.corrections)}</div>
                )}
                {!r.executionModelIsCurrent && r.result !== 'NO_FILL' && r.result !== 'PENDING' && (
                  <div className="small muted">older simulator</div>
                )}
              </td>
              <td className="num">{money(r.feesPaid)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}
