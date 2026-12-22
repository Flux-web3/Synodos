'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState, ErrorNotice, Kpi, Loading, TableScroll } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, fmt } from '@/lib/format';
import type { ForecastAnalytics, ScoreSummary } from '@/lib/types';
import { useApi } from '@/lib/useApi';

/**
 * Forecast analytics (SYN-24): Brier, log loss, base-rate skill, a reliability diagram and segments over
 * the user's own forecasts, scored against SIMULATED (synthetic fixture) outcomes only.
 */
const SOURCES = ['', 'PROBABILITY_WORKSPACE', 'PAPER_ENTRY', 'SIGNAL_ENTRY'] as const;
const HORIZONS = ['', '<1d', '1-7d', '7-30d', '>30d'] as const;
const label = (v: string) => (v ? v.replaceAll('_', ' ').toLowerCase() : 'all');

/** Reliability diagram: one series (observed frequency vs mean forecast) + the perfect-calibration line. */
function ReliabilityChart({ buckets }: { buckets: ScoreSummary['reliability'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 320;
  const H = 320;
  const P = 40; // plot inset for axes
  const x = (v: number) => P + v * (W - 2 * P);
  const y = (v: number) => H - P - v * (H - 2 * P);
  // Display geometry only (SVG coordinates); every value shown as text is the API's decimal string.
  const points = buckets
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.count > 0 && b.meanForecast !== null && b.observedFrequency !== null)
    .map(({ b, i }) => ({
      i,
      b,
      cx: x(Number(b.meanForecast)),
      cy: y(Number(b.observedFrequency)),
    }));
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const active = points.find((p) => p.i === hover) ?? null;
  return (
    <figure className="reliability" style={{ margin: 0, position: 'relative', maxWidth: W }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-labelledby="rel-title rel-desc"
        data-testid="reliability-chart"
      >
        <title id="rel-title">Reliability diagram</title>
        <desc id="rel-desc">
          Observed frequency of the forecast outcome against the mean forecast in each probability
          bucket. Points on the dashed diagonal are perfectly calibrated. The table below lists
          every value.
        </desc>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} />
            <text x={x(0) - 6} y={y(t) + 4} fontSize={10} textAnchor="end" fill="var(--muted)">
              {t}
            </text>
            <text x={x(t)} y={y(0) + 14} fontSize={10} textAnchor="middle" fill="var(--muted)">
              {t}
            </text>
          </g>
        ))}
        <line
          x1={x(0)}
          y1={y(0)}
          x2={x(1)}
          y2={y(1)}
          stroke="var(--muted)"
          strokeWidth={1}
          strokeDasharray="4 4"
        />
        <text x={x(0.98)} y={y(0.98) + 14} fontSize={10} textAnchor="end" fill="var(--muted)">
          perfect calibration
        </text>
        <text x={(x(0) + x(1)) / 2} y={H - 6} fontSize={11} textAnchor="middle" fill="var(--muted)">
          Mean forecast
        </text>
        <text
          x={12}
          y={(y(0) + y(1)) / 2}
          fontSize={11}
          textAnchor="middle"
          fill="var(--muted)"
          transform={`rotate(-90 12 ${(y(0) + y(1)) / 2})`}
        >
          Observed frequency
        </text>
        {points.length > 1 && (
          <polyline
            points={points.map((p) => `${p.cx},${p.cy}`).join(' ')}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2}
          />
        )}
        {points.map((p) => (
          <g key={p.i}>
            <circle
              cx={p.cx}
              cy={p.cy}
              r={5}
              fill="var(--accent)"
              stroke="var(--surface)"
              strokeWidth={2}
            />
            {/* Larger transparent hit target than the visible mark. */}
            <circle
              cx={p.cx}
              cy={p.cy}
              r={12}
              fill="transparent"
              tabIndex={0}
              aria-label={`Bucket ${p.b.lowerBound} to ${p.b.upperBound}: mean forecast ${p.b.meanForecast}, observed ${p.b.observedFrequency}, ${p.b.count} forecasts`}
              onMouseEnter={() => setHover(p.i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(p.i)}
              onBlur={() => setHover(null)}
            />
          </g>
        ))}
      </svg>
      {active && (
        <div
          role="status"
          className="card small"
          style={{
            position: 'absolute',
            left: `${(active.cx / W) * 100}%`,
            top: `${(active.cy / H) * 100}%`,
            transform: 'translate(8px, -110%)',
            padding: '6px 8px',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          {active.b.lowerBound}–{active.b.upperBound}: forecast {active.b.meanForecast} · observed{' '}
          {active.b.observedFrequency} · n={active.b.count}
          {active.b.smallSample ? ' (small sample)' : ''}
        </div>
      )}
    </figure>
  );
}

function SegmentTable({
  title,
  rows,
}: {
  title: string;
  rows: (ScoreSummary & { segment: string })[];
}) {
  return (
    <section className="card">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <EmptyState>No scored forecasts in this view.</EmptyState>
      ) : (
        <TableScroll label={title}>
          <table>
            <thead>
              <tr>
                <th scope="col">Segment</th>
                <th scope="col" className="num">
                  Scored
                </th>
                <th scope="col" className="num">
                  VOID
                </th>
                <th scope="col" className="num">
                  Brier
                </th>
                <th scope="col" className="num">
                  Log loss
                </th>
                <th scope="col" className="num">
                  Skill vs base rate
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.segment}>
                  <td>
                    {r.segment}
                    {r.smallSample && <span className="badge badge-warn"> small sample</span>}
                  </td>
                  <td className="num">{r.scored}</td>
                  <td className="num">{r.excludedVoid}</td>
                  <td className="num">{r.brier ?? '—'}</td>
                  <td className="num">{r.logLoss ?? '—'}</td>
                  <td className="num">{r.brierSkillScore ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </section>
  );
}

export default function ForecastAnalyticsPage() {
  const [source, setSource] = useState<string>('');
  const [horizon, setHorizon] = useState<string>('');
  const qs = new URLSearchParams({ limit: '25' });
  if (source) qs.set('source', source);
  if (horizon) qs.set('horizon', horizon);
  const path = `/analytics/forecasts?${qs.toString()}`;
  const { data, error, loading } = useApi<ForecastAnalytics>(path);
  const [more, setMore] = useState<{ items: ForecastAnalytics['items']; cursor: string | null }>({
    items: [],
    cursor: null,
  });
  const [moreError, setMoreError] = useState<unknown>(null);
  useEffect(() => {
    setMore({ items: [], cursor: data?.nextCursor ?? null });
  }, [data]);

  async function loadMore() {
    if (!more.cursor) return;
    try {
      const next = await api<ForecastAnalytics>(
        `${path}&cursor=${encodeURIComponent(more.cursor)}`,
      );
      setMore((m) => ({ items: [...m.items, ...next.items], cursor: next.nextCursor }));
    } catch (e) {
      setMoreError(e);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Forecast analytics</h1>
          <p className="muted">
            How well calibrated your recorded forecasts are, scored deterministically (Brier score,
            log loss and skill against the base rate) once their market resolves.
          </p>
        </div>
      </div>
      <div className="notice notice-warn" role="note" data-testid="simulated-outcomes">
        <strong>SIMULATED OUTCOMES.</strong> Every outcome here comes from a SYNTHETIC fixture
        resolution, not a real-world result. These scores say nothing about real forecasting skill
        and are not evidence of profitability.
      </div>

      <div className="row" role="group" aria-label="Filters">
        <div className="field">
          <label htmlFor="f-source">Source</label>
          <select id="f-source" value={source} onChange={(e) => setSource(e.target.value)}>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-horizon">Horizon at capture</label>
          <select id="f-horizon" value={horizon} onChange={(e) => setHorizon(e.target.value)}>
            {HORIZONS.map((h) => (
              <option key={h} value={h}>
                {h || 'all'}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading && !data && <Loading />}
      <ErrorNotice error={error} />
      {data && (
        <>
          <div className="grid grid-4" data-testid="analytics-kpis">
            <Kpi
              label="Scored forecasts"
              value={String(data.counts.scored)}
              hint={`${data.counts.total} total · ${data.counts.unresolved} unresolved · ${data.counts.void} void · ${data.counts.disputed} disputed`}
            />
            <Kpi
              label="Brier score (lower is better)"
              value={data.summary.brier ?? '—'}
              hint="0 is perfect; always 0.5 scores 0.25"
            />
            <Kpi label="Log loss (lower is better)" value={data.summary.logLoss ?? '—'} />
            <Kpi
              label="Skill vs base rate"
              value={data.summary.brierSkillScore ?? '—'}
              hint={
                data.summary.baseRate
                  ? `base rate ${fmt(data.summary.baseRate, 4)}; above 0 beats it`
                  : undefined
              }
            />
          </div>

          {data.warnings.length > 0 && (
            <section className="card" data-testid="analytics-warnings">
              <h2>Read these first</h2>
              <ul>
                {data.warnings.map((w) => (
                  <li key={w.code}>
                    <strong>{w.code.replaceAll('_', ' ').toLowerCase()}:</strong> {w.message}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {data.counts.total === 0 ? (
            <section className="card">
              <EmptyState>
                No forecasts yet. Record one in the{' '}
                <Link href="/probability">probability workspace</Link>; it is scored once its market
                resolves.
              </EmptyState>
            </section>
          ) : (
            <>
              <div className="grid grid-2">
                <section className="card">
                  <h2>Reliability</h2>
                  {data.summary.scored === 0 ? (
                    <EmptyState>
                      Nothing is scored yet: no forecast&apos;s market has resolved.
                    </EmptyState>
                  ) : (
                    <ReliabilityChart buckets={data.summary.reliability} />
                  )}
                </section>
                <section className="card">
                  <h2>Against the market</h2>
                  <p className="small muted">{data.baseline.marketImplied.description}</p>
                  <dl className="kv">
                    <dt>Scored with a market price</dt>
                    <dd>{data.baseline.marketImplied.scored}</dd>
                    <dt>Your Brier</dt>
                    <dd>{data.baseline.marketImplied.yourBrier ?? '—'}</dd>
                    <dt>Market Brier</dt>
                    <dd>{data.baseline.marketImplied.marketBrier ?? '—'}</dd>
                    <dt>Skill vs market</dt>
                    <dd>{data.baseline.marketImplied.skillVsMarket ?? '—'}</dd>
                  </dl>
                </section>
              </div>

              <section className="card">
                <h3>Reliability table</h3>
                <TableScroll label="Reliability buckets">
                  <table data-testid="reliability-table">
                    <thead>
                      <tr>
                        <th scope="col">Bucket</th>
                        <th scope="col" className="num">
                          Forecasts
                        </th>
                        <th scope="col" className="num">
                          Mean forecast
                        </th>
                        <th scope="col" className="num">
                          Observed frequency
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.summary.reliability.map((b) => (
                        <tr key={b.lowerBound}>
                          <td>
                            {b.lowerBound}–{b.upperBound}
                            {b.count > 0 && b.smallSample && (
                              <span className="badge badge-warn"> small sample</span>
                            )}
                          </td>
                          <td className="num">{b.count}</td>
                          <td className="num">{b.meanForecast ?? '—'}</td>
                          <td className="num">{b.observedFrequency ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </section>

              <div className="grid grid-2">
                <SegmentTable title="By model version" rows={data.segments.modelVersion} />
                <SegmentTable title="By category" rows={data.segments.category} />
                <SegmentTable title="By horizon at capture" rows={data.segments.horizon} />
                <SegmentTable title="By source" rows={data.segments.source} />
              </div>

              <section className="card">
                <h2>Your forecasts</h2>
                <TableScroll label="Forecasts">
                  <table data-testid="forecast-items">
                    <thead>
                      <tr>
                        <th scope="col">Recorded</th>
                        <th scope="col">Market</th>
                        <th scope="col">Outcome</th>
                        <th scope="col" className="num">
                          Probability
                        </th>
                        <th scope="col">Source</th>
                        <th scope="col">Resolution</th>
                        <th scope="col" className="num">
                          Brier
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...data.items, ...more.items].map((i) => (
                        <tr key={i.id}>
                          <td>{dateTime(i.createdAt)}</td>
                          <td className="small mono">{i.marketId}</td>
                          <td>{i.outcomeId}</td>
                          <td className="num">{i.probabilityYes}</td>
                          <td>
                            {label(i.source)}
                            {i.traded ? ' · traded' : ''}
                          </td>
                          <td>{i.resolution}</td>
                          <td className="num">{i.brier ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
                <ErrorNotice error={moreError} />
                {more.cursor && (
                  <button type="button" className="btn btn-secondary" onClick={loadMore}>
                    Load more
                  </button>
                )}
              </section>
              <p className="small muted">
                Methodology {data.methodology.version}: {data.methodology.eligibility}{' '}
                {data.methodology.void} {data.methodology.disputed} {data.methodology.metrics}
              </p>
            </>
          )}
        </>
      )}
    </>
  );
}
