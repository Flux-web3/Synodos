'use client';

import { dec } from '@synodos/domain/decimal';
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { dateTime, fmt, pct } from '@/lib/format';
import { useApi } from '@/lib/useApi';
import { EmptyState, ErrorNotice, Loading, TableScroll } from './ui';

interface HistoryPoint {
  timestamp: string;
  bestBid: string | null;
  bestAsk: string | null;
}
interface History {
  dataClass: string;
  points: HistoryPoint[];
}

const RANGES: [string, string][] = [
  ['360', '6 hours'],
  ['1440', '24 hours'],
  ['10080', '7 days'],
];
const H = 220;
const PAD = { top: 10, right: 8, bottom: 26, left: 44 };

/**
 * YES price history: midpoint line inside the bid–ask spread. Numbers become JS floats only to place
 * pixels; every value shown as text is formatted from the API's decimal strings.
 */
export function PriceChart({
  marketId,
  outcomeId = 'yes',
}: {
  marketId: string;
  outcomeId?: string;
}) {
  const [minutes, setMinutes] = useState('1440');
  const { data, error, loading } = useApi<History>(
    `/markets/${encodeURIComponent(marketId)}/history?outcomeId=${encodeURIComponent(outcomeId)}&minutes=${minutes}`,
  );
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(
      ([e]) => e && setWidth(Math.max(240, Math.round(e.contentRect.width))),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = useMemo(
    () =>
      (data?.points ?? []).flatMap((p) =>
        p.bestBid && p.bestAsk
          ? [
              {
                at: p.timestamp,
                t: Date.parse(p.timestamp),
                bid: p.bestBid,
                ask: p.bestAsk,
                mid: dec(p.bestBid).plus(dec(p.bestAsk)).div(2).toFixed(4),
              },
            ]
          : [],
      ),
    [data],
  );
  const g = useMemo(() => {
    if (pts.length < 2) return null;
    const step = 0.05;
    const lo = Math.max(
      0,
      Math.floor(Math.min(...pts.map((p) => Number(p.bid))) / step - 0.2) * step,
    );
    const hi = Math.min(
      1,
      Math.ceil(Math.max(...pts.map((p) => Number(p.ask))) / step + 0.2) * step,
    );
    const t0 = pts[0]!.t;
    const t1 = pts[pts.length - 1]!.t;
    const x = (t: number) => PAD.left + ((t - t0) / (t1 - t0)) * (width - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + ((hi - v) / (hi - lo)) * (H - PAD.top - PAD.bottom);
    const at = (t: number, v: string) => `${x(t).toFixed(1)},${y(Number(v)).toFixed(1)}`;
    const every = Math.max(1, Math.ceil((hi - lo) / step / 4));
    const ticks: number[] = [];
    for (let i = 0; lo + i * step <= hi + 1e-9; i += every) ticks.push(lo + i * step);
    return {
      x,
      y,
      ticks,
      t0,
      t1,
      line: pts.map((p) => at(p.t, p.mid)).join(' '),
      area: [
        ...pts.map((p) => at(p.t, p.ask)),
        ...[...pts].reverse().map((p) => at(p.t, p.bid)),
      ].join(' '),
    };
  }, [pts, width]);

  function move(e: PointerEvent<SVGSVGElement>) {
    if (!g) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    pts.forEach((p, i) => {
      if (Math.abs(g.x(p.t) - px) < Math.abs(g.x(pts[best]!.t) - px)) best = i;
    });
    setActive(best);
  }
  const shown = pts[active ?? pts.length - 1];
  const first = pts[0];
  const last = pts[pts.length - 1];
  const rows = pts.filter((_, i) => i % Math.max(1, Math.ceil(pts.length / 24)) === 0);
  const short = (iso: string) =>
    minutes === '360'
      ? dateTime(iso).split(', ').at(-1)!
      : dateTime(iso)
          .replace(/, \d{4}/, '')
          .replace(width < 340 ? /, .*$/ : '', ''); // narrow: the day alone, times are in the readout

  return (
    <div ref={box}>
      <div className="panel-head">
        <h2>Price history, {outcomeId.toUpperCase()}</h2>
        <div className="tabs" role="group" aria-label="Chart range">
          {RANGES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className="tab"
              aria-pressed={minutes === v}
              onClick={() => {
                setMinutes(v);
                setActive(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNotice error={error} />
      {loading && !data ? (
        <Loading label="Loading price history…" />
      ) : g && shown && first && last ? (
        <figure className="chart">
          <p className="chart-readout small">
            {dateTime(shown.at)}: mid {pct(shown.mid)}{' '}
            <span className="muted">
              (bid {fmt(shown.bid)}, ask {fmt(shown.ask)})
            </span>
          </p>
          <svg
            viewBox={`0 0 ${width} ${H}`}
            role="img"
            aria-label={`Midpoint price moved from ${pct(first.mid)} to ${pct(last.mid)} over the period shown.`}
            onPointerMove={move}
            onPointerLeave={() => setActive(null)}
          >
            {g.ticks.map((t) => (
              <g key={t}>
                <line
                  className="chart-grid"
                  x1={PAD.left}
                  x2={width - PAD.right}
                  y1={g.y(t)}
                  y2={g.y(t)}
                />
                <text x={PAD.left - 8} y={g.y(t) + 4} textAnchor="end">
                  {Math.round(t * 100)}%
                </text>
              </g>
            ))}
            <polygon className="chart-area" points={g.area} />
            <polyline className="chart-line" points={g.line} />
            <text x={PAD.left} y={H - 6}>
              {short(first.at)}
            </text>
            <text x={width - PAD.right} y={H - 6} textAnchor="end">
              {short(last.at)}
            </text>
            {active !== null && (
              <>
                <line
                  className="chart-cross"
                  x1={g.x(shown.t)}
                  x2={g.x(shown.t)}
                  y1={PAD.top}
                  y2={H - PAD.bottom}
                />
                <circle
                  className="chart-dot"
                  cx={g.x(shown.t)}
                  cy={g.y(Number(shown.mid))}
                  r="4.5"
                />
              </>
            )}
          </svg>
          <figcaption className="small muted">
            Line: bid–ask midpoint. Shading: the spread. {data?.dataClass} data.
          </figcaption>
          <details>
            <summary>Show as a table</summary>
            <TableScroll label="Price history">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col" className="num">
                      Bid
                    </th>
                    <th scope="col" className="num">
                      Ask
                    </th>
                    <th scope="col" className="num">
                      Mid
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.at}>
                      <td>{dateTime(p.at)}</td>
                      <td className="num">{fmt(p.bid)}</td>
                      <td className="num">{fmt(p.ask)}</td>
                      <td className="num">{pct(p.mid)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            {rows.length < pts.length && (
              <p className="small muted">
                {rows.length} evenly spaced rows of {pts.length} points.
              </p>
            )}
          </details>
        </figure>
      ) : (
        !error && <EmptyState>No price history for this period.</EmptyState>
      )}
    </div>
  );
}
