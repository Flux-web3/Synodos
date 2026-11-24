'use client';

import { EmptyState, ErrorNotice, Loading } from '@/components/ui';
import { fmt, money, pct, signClass } from '@/lib/format';
import { STRATEGY_LABEL } from '@/lib/intel';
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
  paper: { strategy: string; status: string; count: number; realizedPnl: string }[];
}

function ScoreRow({ name, s }: { name: string; s: Score }) {
  return (
    <tr>
      <td>{name}</td>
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
  const perf = useApi<Perf>('/performance');
  const d = perf.data;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Performance</h1>
          <p className="muted">
            Forecast scoring of the experimental model and your own paper results on signals.
          </p>
        </div>
      </div>
      <ErrorNotice error={perf.error} />
      {perf.loading && !d ? (
        <Loading />
      ) : d ? (
        <>
          <div className="notice notice-warn" role="note">
            <strong>{d.label}.</strong>
            <ul>
              {d.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
          {d.forecasting.map((m) => (
            <section key={m.mode} className="card" data-testid={`perf-${m.mode}`}>
              <h2>
                {m.mode === 'REPLAY'
                  ? 'Replay (walk-forward, synthetic history)'
                  : 'Live synthetic forecasts'}
              </h2>
              {m.overall.scored === 0 ? (
                <EmptyState>No resolved forecasts yet.</EmptyState>
              ) : (
                <>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Segment</th>
                          <th scope="col">Scored</th>
                          <th scope="col">Brier</th>
                          <th scope="col">Base-rate Brier</th>
                          <th scope="col">Skill</th>
                          <th scope="col">Log loss</th>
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
                  </div>
                  <h3>Reliability (calibration diagnostic)</h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Forecast bucket</th>
                          <th scope="col">Count</th>
                          <th scope="col">Mean forecast</th>
                          <th scope="col">Observed YES</th>
                        </tr>
                      </thead>
                      <tbody>
                        {m.overall.reliability
                          .filter((b) => b.count > 0)
                          .map((b) => (
                            <tr key={b.lowerBound}>
                              <td>
                                {pct(b.lowerBound, 0)}–{pct(b.upperBound, 0)}
                              </td>
                              <td className="num">
                                {b.count}
                                {b.smallSample ? ' (small)' : ''}
                              </td>
                              <td className="num">{pct(b.meanForecast)}</td>
                              <td className="num">{pct(b.observedFrequency)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          ))}
          <section className="card">
            <h2>Your paper results on signals</h2>
            {d.paper.length === 0 ? (
              <EmptyState>No paper positions opened from signals yet.</EmptyState>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Strategy</th>
                      <th scope="col">Report status</th>
                      <th scope="col">Count</th>
                      <th scope="col">Realized P&amp;L (simulated)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.paper.map((r) => (
                      <tr key={`${r.strategy}-${r.status}`}>
                        <td>{STRATEGY_LABEL[r.strategy] ?? r.strategy}</td>
                        <td>{r.status}</td>
                        <td className="num">{r.count}</td>
                        <td className={`num ${signClass(r.realizedPnl)}`}>
                          {money(r.realizedPnl)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </>
  );
}
