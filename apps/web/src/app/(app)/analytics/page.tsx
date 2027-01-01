'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState, ErrorNotice, Kpi, Loading, TableScroll } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, fmt, pct } from '@/lib/format';
import { count, label } from '@/lib/labels';
import type { ForecastAnalytics, ScoreSummary } from '@/lib/types';
import { useApi } from '@/lib/useApi';

/**
 * Forecast analytics (SYN-24): Brier, log loss, base-rate skill, a reliability diagram and segments over
 * the user's own forecasts, scored against SIMULATED (synthetic fixture) outcomes only.
 */
const SOURCES = ['', 'PROBABILITY_WORKSPACE', 'PAPER_ENTRY', 'SIGNAL_ENTRY'] as const;
const HORIZONS = ['', '<1d', '1-7d', '7-30d', '>30d'] as const;
const HORIZON_TEXT: Record<string, string> = {
  '<1d': 'Under 1 day',
  '1-7d': '1 to 7 days',
  '7-30d': '7 to 30 days',
  '>30d': 'Over 30 days',
};
/** Segment names as the API groups them, in words. */
const segmentText = (s: string) =>
  HORIZON_TEXT[s] ?? (s.startsWith('user-estimate@') ? 'Your estimate' : label(s));

/** Reliability diagram: one series (observed frequency vs mean forecast) + the perfect-calibration line. */
function ReliabilityChart({ buckets }: { buckets: ScoreSummary['reliability'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 320;
  const H = 290;
  const TOP = 12;
  const P = 48; // plot inset for axes
  const x = (v: number) => P + v * (W - 2 * P);
  const y = (v: number) => H - P - v * (H - P - TOP);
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
    <figure className="chart reliability">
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
            <line x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} className="chart-grid" />
            <text x={x(0) - 6} y={y(t) + 4} textAnchor="end">
              {t * 100}%
            </text>
            <text x={x(t)} y={y(0) + 18} textAnchor="middle">
              {t * 100}%
            </text>
          </g>
        ))}
        <line
          x1={x(0)}
          y1={y(0)}
          x2={x(1)}
          y2={y(1)}
          className="chart-cross"
          strokeDasharray="4 4"
        />
        <text x={(x(0) + x(1)) / 2} y={H - 6} textAnchor="middle">
          Average forecast
        </text>
        <text
          x={10}
          y={(y(0) + y(1)) / 2}

          textAnchor="middle"

          transform={`rotate(-90 10 ${(y(0) + y(1)) / 2})`}
        >
          How often it happened
        </text>
        {points.length > 1 && (
          <polyline
            points={points.map((p) => `${p.cx},${p.cy}`).join(' ')}
            className="chart-line"
          />
        )}
        {points.map((p) => (
          <g key={p.i}>
            <circle cx={p.cx} cy={p.cy} r={5} className="chart-dot" />
            {/* Larger transparent hit target than the visible mark. */}
            <circle
              cx={p.cx}
              cy={p.cy}
              r={12}
              fill="transparent"
              tabIndex={0}
              aria-label={`${pct(p.b.lowerBound, 0)} to ${pct(p.b.upperBound, 0)}: average forecast ${pct(p.b.meanForecast)}, happened ${pct(p.b.observedFrequency)}, ${count(p.b.count, 'forecast')}`}
              onMouseEnter={() => setHover(p.i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(p.i)}
              onBlur={() => setHover(null)}
            />
          </g>
        ))}
      </svg>
      <figcaption className="small chart-readout" role="status">
        {active
          ? `Average forecast ${pct(active.b.meanForecast)}, happened ${pct(active.b.observedFrequency)}, ${count(active.b.count, 'forecast')}${active.b.smallSample ? ', small sample' : ''}`
          : 'Dashed line: perfect calibration. Point at or focus a mark for its values.'}
      </figcaption>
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
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <EmptyState>No scored forecasts in this view.</EmptyState>
      ) : (
        <TableScroll label={title} records>
          <table>
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col" className="num">
                  Scored
                </th>
                <th scope="col" className="num">
                  Void
                </th>
                <th scope="col" className="num">
                  Brier
                </th>
                <th scope="col" className="num">
                  Log loss
                </th>
                <th scope="col" className="num">
                  Skill
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.segment}>
                  <td className="cell-key">
                    {segmentText(r.segment)}{' '}
                    {r.smallSample && <span className="badge badge-warn">small sample</span>}
                  </td>
                  <td className="num">{r.scored}</td>
                  <td className="num">{r.excludedVoid}</td>
                  <td className="num">{fmt(r.brier, 4)}</td>
                  <td className="num">{fmt(r.logLoss, 4)}</td>
                  <td className="num">{fmt(r.brierSkillScore, 4)}</td>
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
  const { data, error, loading, reload } = useApi<ForecastAnalytics>(path);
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
          <h1>Your forecasts</h1>
          <p className="muted">
            How well your recorded probabilities match what happened, scored once a market resolves.
          </p>
        </div>
      </div>
      <p className="strip" role="note" data-testid="simulated-outcomes">
        <strong>SIMULATED OUTCOMES.</strong> Every outcome here comes from a SYNTHETIC fixture
        resolution, not a real-world result. These scores say nothing about real forecasting skill
        and are not evidence of profitability.
      </p>

      <div className="row" role="group" aria-label="Filters">
        <div className="field">
          <label htmlFor="f-source">Source</label>
          <select id="f-source" value={source} onChange={(e) => setSource(e.target.value)}>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {s ? label(s) : 'All'}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-horizon">Time to resolution when recorded</label>
          <select id="f-horizon" value={horizon} onChange={(e) => setHorizon(e.target.value)}>
            {HORIZONS.map((h) => (
              <option key={h} value={h}>
                {h ? HORIZON_TEXT[h] : 'All'}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading && !data && <Loading />}
      <ErrorNotice error={error} onRetry={reload} />
      {data && (
        <>
          <div className="figures" data-testid="analytics-kpis">
            <Kpi
              label="Scored forecasts"
              value={String(data.counts.scored)}
              hint={`${data.counts.total} total · ${data.counts.unresolved} unresolved · ${data.counts.void} void · ${data.counts.disputed} disputed`}
            />
            <Kpi
              label="Brier score (lower is better)"
              value={fmt(data.summary.brier, 4)}
              hint="0 is perfect. Always saying 50% scores 0.25"
            />
            <Kpi
              label="Log loss (lower is better)"
              value={fmt(data.summary.logLoss, 4)}
              hint="Punishes confident mistakes hardest"
            />
            <Kpi
              label="Skill vs base rate"
              value={fmt(data.summary.brierSkillScore, 4)}
              hint={
                data.summary.baseRate
                  ? `Base rate ${pct(data.summary.baseRate)}. Above 0 beats it`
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
                    <strong>{label(w.code)}:</strong> {w.message}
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
                    <dt>Your Brier score</dt>
                    <dd>{fmt(data.baseline.marketImplied.yourBrier, 4)}</dd>
                    <dt>Market midpoint’s Brier score</dt>
                    <dd>{fmt(data.baseline.marketImplied.marketBrier, 4)}</dd>
                    <dt>Skill vs market</dt>
                    <dd>{fmt(data.baseline.marketImplied.skillVsMarket, 4)}</dd>
                  </dl>
                </section>
              </div>

              <section className="card">
                <h2>Reliability, as a table</h2>
                <TableScroll label="Reliability by forecast range" records>
                  <table data-testid="reliability-table">
                    <thead>
                      <tr>
                        <th scope="col">Forecast range</th>
                        <th scope="col" className="num">
                          Forecasts
                        </th>
                        <th scope="col" className="num">
                          Average forecast
                        </th>
                        <th scope="col" className="num">
                          Happened
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.summary.reliability
                        .filter((b) => b.count > 0)
                        .map((b) => (
                          <tr key={b.lowerBound}>
                            <td className="cell-key">
                              {pct(b.lowerBound, 0)}–{pct(b.upperBound, 0)}{' '}
                              {b.smallSample && (
                                <span className="badge badge-warn">small sample</span>
                              )}
                            </td>
                            <td className="num">{b.count}</td>
                            <td className="num">{pct(b.meanForecast)}</td>
                            <td className="num">{pct(b.observedFrequency)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </TableScroll>
              </section>

              <div className="grid grid-2">
                <SegmentTable title="By model version" rows={data.segments.modelVersion} />
                <SegmentTable title="By category" rows={data.segments.category} />
                <SegmentTable title="By time to resolution" rows={data.segments.horizon} />
                <SegmentTable title="By source" rows={data.segments.source} />
              </div>

              <section className="card">
                <h2>All recorded forecasts</h2>
                <TableScroll label="Forecasts" records>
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
                          <td className="cell-key">
                            <Link href={`/markets/${encodeURIComponent(i.marketId)}`}>
                              {i.marketId}
                            </Link>
                          </td>
                          <td>{i.outcomeId.toUpperCase()}</td>
                          <td className="num">{pct(i.probabilityYes)}</td>
                          <td>
                            {label(i.source)}
                            {i.traded ? ' · traded' : ''}
                          </td>
                          <td>{label(i.resolution)}</td>
                          <td className="num">{fmt(i.brier, 4)}</td>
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
