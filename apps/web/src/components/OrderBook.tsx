import { fmt } from '@/lib/format';
import type { Level } from '@/lib/types';

export function OrderBook({
  title,
  bids,
  asks,
  caption,
}: {
  title: string;
  bids: Level[];
  asks: Level[];
  caption?: string;
}) {
  const rows = Math.max(bids.length, asks.length);
  return (
    <div>
      <h3>{title}</h3>
      <div className="table-wrap">
        <table aria-label={`${title} order book`}>
          <thead>
            <tr>
              <th scope="col" className="num">
                Bid size
              </th>
              <th scope="col" className="num">
                Bid
              </th>
              <th scope="col" className="num">
                Ask
              </th>
              <th scope="col" className="num">
                Ask size
              </th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, i) => (
              <tr key={i}>
                <td className="num">{fmt(bids[i]?.quantity, 0)}</td>
                <td className="num pos">{fmt(bids[i]?.price)}</td>
                <td className="num neg">{fmt(asks[i]?.price)}</td>
                <td className="num">{fmt(asks[i]?.quantity, 0)}</td>
              </tr>
            ))}
            {rows === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  Empty book
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {caption && <p className="small muted">{caption}</p>}
    </div>
  );
}
