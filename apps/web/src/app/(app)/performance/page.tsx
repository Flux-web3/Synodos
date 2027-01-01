'use client';

import {
  EmptyState,
  ErrorNotice,
  ExecutionModelsNotice,
  Loading,
  TableScroll,
} from '@/components/ui';
import type { ExecutionModels } from '@/lib/types';
import { fmt, money, pct, signClass } from '@/lib/format';
import { STRATEGY_LABEL } from '@/lib/intel';
import { label } from '@/lib/labels';
import { useState } from 'react';
import { useApi } from '@/lib/useApi';

interface Score {
  scored: number;
  excludedVoid: number;
  brier: string | null;
  logLoss: string | null;
  baseRate: string | null;
  climatologyBrier: string | null;
  brierSkillScore: string | null;
  smallSample: boolean;
  reliability: {
    lowerBound: string;
    upperBound: string;
    count: number;
    meanForecast: string | null;
    observedFrequency: string | null;
    smallSample: boolean;
  }[];
}
interface Perf {
  label: string;
  warnings: string[];
  forecasting: {
    mode: string;
    overall: Score;
    byHorizon: { segment: string; score: Score }[];
    byModel: { segment: string; score: Score }[];
  }[];
  paper: {
    strategy: string;
    status: string;
    executionModel: string | null;
    count: number;
    realizedPnl: string;
  }[];
  executionModels: ExecutionModels;
  evaluation?: {
    methodology: string;
    segment: string;
    datasets: {
      dataClass: string;
      mode: string;
      signalQuality: Cohort[];
      valueOutcomes: Cohort[];
      scalpOutcomes: Cohort[];
      forecastVsMarket: Cohort[];
    }[];
  };
  paperExecution?: (Cohort & { strategy: string; executionModel: string | null })[];
}
interface Cohort {
  segment?: string;
  n: number;
  suppressed: boolean;
  insufficientSample: boolean;
  [k: string]: unknown;
}

const SEGMENT_OPTIONS: [string, string][] = [
  ['strategy', 'Strategy'],
  ['category', 'Category'],
  ['asset', 'Asset'],
  ['venue', 'Venue'],
  ['grade', 'Match grade'],
  ['horizon', 'Horizon'],
  ['model', 'Model version'],
  ['feature', 'Feature set'],
  ['period', 'Week'],
  ['state', 'Final state'],
];

/** Render a cell from a cohort value: intervals, mean±SE, plain values; suppressed rates show as "—". */
function cell(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'object') {
    const o = v as Record<string, string>;
    if ('low' in o) return `${o.low}–${o.high}`;
    if ('mean' in o) return `${o.mean} ± ${o.se}`;
    return JSON.stringify(v);
  }
  return String(v);
}

function CohortTable({
  title,
  rows,
  cols,
  testId,
}: {
  title: string;
  rows: Cohort[];
  cols: [string, string][];
  testId: string;
}) {
  if (rows.length === 0) return null;
  return (
    <>
      <h3>{title}</h3>
      <TableScroll label={title} records>
        <table data-testid={testId}>
          <thead>
            <tr>
              <th scope="col">Group</th>
              <th scope="col" className="num">
                Count
              </th>
              {cols.map(([, name]) => (
                <th key={name} scope="col" className="num">
                  {name}
                </th>
              ))}
              <th scope="col">Sample</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.segment ?? i}`}>
                <td className="cell-key">{label(String(r.segment ?? r.strategy ?? ''))}</td>
                <td className="num">{r.n}</td>
                {cols.map(([k]) => (
                  <td key={k} className="num">
                    {cell(r[k])}
                  </td>
                ))}
                <td>
                  {r.suppressed ? (
                    <span className="badge badge-bad badge-long">Too few (counts only)</span>
                  ) : r.insufficientSample ? (
                    <span className="badge badge-warn">Small sample</span>
                  ) : (
                    ''
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </>
  );
}

function ScoreRow({ name, s }: { name: string; s: Score }) {
  return (
    <tr>
      <td className="cell-key">{name}</td>
      <td className="num">{s.scored}</td>
      <td className="num">{fmt(s.brier, 4)}</td>
      <td className="num">{fmt(s.climatologyBrier, 4)}</td>
      <td className="num">{fmt(s.brierSkillScore, 3)}</td>
      <td className="num">{fmt(s.logLoss, 4)}</td>
      <td>{s.smallSample ? <span className="badge badge-bad">Small sample</span> : ''}</td>
    </tr>
  );
}

export default function PerformancePage() {
  const [segment, setSegment] = useState('strategy');
  const perf = useApi<Perf>(`/performance?segment=${segment}`);
  const d = perf.data;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Model &amp; signals</h1>
          <p className="muted">
            How the experimental model scores, how its signals ended, and your paper results on
            them.
          </p>
        </div>
      </div>
      <ErrorNotice error={perf.error} onRetry={perf.reload} />
      {perf.loading && !d ? (
        <Loading />
      ) : d ? (
        <>
          <div className="notice notice-warn" role="note">
            <strong>{d.label}.</strong>
            <ul>
              {d.warnings.map((w) => (
                <li key={w}>{w.replace('LIVE_SYNTHETIC', 'forecasts made as data arrived')}</li>
              ))}
            </ul>
          </div>
          {d.forecasting.map((m) => (
            <section key={m.mode} className="card" data-testid={`perf-${m.mode}`}>
              <h2>
                {m.mode === 'REPLAY'
                  ? 'Replayed over synthetic history'
                  : 'Forecasts made as data arrived (synthetic)'}
              </h2>
              {m.overall.scored === 0 ? (
                <EmptyState>No resolved forecasts yet.</EmptyState>
              ) : (
                <>
                  <TableScroll
                    label={`Forecast scores — ${m.mode === 'REPLAY' ? 'replay' : 'as data arrived'}`}
                    records
                  >
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Group</th>
                          <th scope="col" className="num">
                            Scored
                          </th>
                          <th scope="col" className="num">
                            Brier
                          </th>
                          <th scope="col" className="num">
                            Base-rate Brier
                          </th>
                          <th scope="col" className="num">
                            Skill
                          </th>
                          <th scope="col" className="num">
                            Log loss
                          </th>
                          <th scope="col">Sample</th>
                        </tr>
                      </thead>
                      <tbody>
                        <ScoreRow name="All" s={m.overall} />
                        {m.byHorizon.map((h) => (
                          <ScoreRow key={h.segment} name={`Horizon ${h.segment}`} s={h.score} />
                        ))}
                        {m.byModel.map((h) => (
                          <ScoreRow key={h.segment} name={h.segment} s={h.score} />
                        ))}
                      </tbody>
                    </table>
                  </TableScroll>
                  <h3>Reliability (calibration diagnostic)</h3>
                  <TableScroll
                    label={`Reliability — ${m.mode === 'REPLAY' ? 'replay' : 'as data arrived'}`}
                    records
                  >
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Forecast bucket</th>
                          <th scope="col" className="num">
                            Count
                          </th>
                          <th scope="col" className="num">
                            Mean forecast
                          </th>
                          <th scope="col" className="num">
                            Observed YES
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {m.overall.reliability
                          .filter((b) => b.count > 0)
                          .map((b) => (
                            <tr key={b.lowerBound}>
                              <td className="cell-key">
                                {pct(b.lowerBound, 0)}–{pct(b.upperBound, 0)}
                              </td>
                              {/* Full width on phones, so forecast and result sit side by side. */}
                              <td className="num cell-wide">
                                {b.count}
                                {b.smallSample ? ' (small)' : ''}
                              </td>
                              <td className="num">{pct(b.meanForecast)}</td>
                              <td className="num">{pct(b.observedFrequency)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </TableScroll>
                </>
              )}
            </section>
          ))}
          <section className="card" data-testid="evaluation">
            <h2>Signal evaluation</h2>
            <p className="small muted">
              Every published signal version is scored once its outcome is known — triggered or not,
              traded or not ({d.evaluation?.methodology ?? 'signal-eval-v1'}). Forecast quality,
              signal quality, scalp outcomes and your paper execution are reported separately, and
              each dataset is scored on its own: synthetic and replay results are never combined.
              Groups under 10 show counts only; groups under 30 are flagged.
            </p>
            <label className="field segment-by">
              Group by
              <select
                value={segment}
                onChange={(e) => setSegment(e.target.value)}
                data-testid="segment-select"
              >
                {SEGMENT_OPTIONS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            {!d.evaluation?.datasets.length ? (
              <EmptyState>
                No signal has been scored yet. Scores appear once a signal’s outcome is known.
              </EmptyState>
            ) : (
              d.evaluation.datasets.map((ds) => (
                <div
                  key={`${ds.dataClass}-${ds.mode}`}
                  data-testid={`dataset-${ds.dataClass}-${ds.mode}`}
                >
                  <h3>
                    {label(ds.dataClass)} data,{' '}
                    {ds.mode === 'REPLAY' ? 'replayed' : 'as it arrived'}
                  </h3>
                  <CohortTable
                    title="Signal quality"
                    testId="signal-quality"
                    rows={ds.signalQuality}
                    cols={[
                      ['triggered', 'Triggered'],
                      ['triggerRate', 'Trigger rate'],
                      ['triggerRateCi', '95% CI'],
                      ['expired', 'Expired'],
                      ['invalidated', 'Invalidated'],
                      ['noTrade', 'No trade'],
                    ]}
                  />
                  <CohortTable
                    title="Value signals: outcome after resolution"
                    testId="value-outcomes"
                    rows={ds.valueOutcomes}
                    cols={[
                      ['wins', 'Side won'],
                      ['winRate', 'Win rate'],
                      ['winRateCi', '95% CI'],
                      ['forwardEdgePerUnit', 'Forward edge / unit'],
                    ]}
                  />
                  <CohortTable
                    title="Scalp signals: price path to target, stop or time"
                    testId="scalp-outcomes"
                    rows={ds.scalpOutcomes}
                    cols={[
                      ['actionable', 'Actionable'],
                      ['target', 'Target'],
                      ['stop', 'Stop'],
                      ['time', 'Time'],
                      ['targetRateCi', 'Target 95% CI'],
                      ['forwardReturnPerUnit', 'Return / unit'],
                    ]}
                  />
                  <CohortTable
                    title="Model vs market-implied baseline (Brier, lower is better)"
                    testId="forecast-vs-market"
                    rows={ds.forecastVsMarket}
                    cols={[
                      ['modelBrier', 'Model'],
                      ['marketImpliedBrier', 'Market-implied'],
                    ]}
                  />
                </div>
              ))
            )}
          </section>
          <section className="card" data-testid="paper-execution">
            <h2>Your paper execution quality</h2>
            <ExecutionModelsNotice m={d.executionModels}>
              Each version has rows of its own.
            </ExecutionModelsNotice>
            {!d.paperExecution?.length ? (
              <EmptyState>No paper positions opened from signals yet.</EmptyState>
            ) : (
              <CohortTable
                title="By strategy and simulator version (simulated fills)"
                testId="paper-execution-table"
                rows={d.paperExecution.map((r) => ({
                  ...r,
                  segment: `${STRATEGY_LABEL[r.strategy] ?? r.strategy} · ${r.executionModel ?? 'version not recorded'}`,
                }))}
                cols={[
                  ['reports', 'Reports'],
                  ['unfilled', 'Unfilled'],
                  ['partialFills', 'Partial'],
                  ['meanFillRatio', 'Fill ratio'],
                  ['meanEntryVsLimit', 'Fill vs limit'],
                  ['totalFees', 'Fees'],
                  ['realizedPnl', 'Realized P&L'],
                  ['maxDrawdown', 'Max drawdown'],
                ]}
              />
            )}
          </section>
          <section className="card">
            <h2>Your paper results on signals</h2>
            {d.paper.length === 0 ? (
              <EmptyState>No paper positions opened from signals yet.</EmptyState>
            ) : (
              <TableScroll label="Your paper results on signals" records>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Strategy</th>
                      <th scope="col">Simulator version</th>
                      <th scope="col">Report status</th>
                      <th scope="col" className="num">
                        Count
                      </th>
                      <th scope="col" className="num">
                        Realized P&amp;L (simulated)
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.paper.map((r) => (
                      <tr key={`${r.strategy}-${r.executionModel}-${r.status}`}>
                        <td>{STRATEGY_LABEL[r.strategy] ?? r.strategy}</td>
                        <td>{r.executionModel ?? 'Not recorded'}</td>
                        <td>{label(r.status)}</td>
                        <td className="num">{r.count}</td>
                        <td className={`num ${signClass(r.realizedPnl)}`}>
                          {money(r.realizedPnl)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </section>
        </>
      ) : null}
    </>
  );
}
