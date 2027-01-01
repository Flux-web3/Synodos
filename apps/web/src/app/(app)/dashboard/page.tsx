'use client';

import { dec, sum, toDecimalString, ZERO } from '@synodos/domain/decimal';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@/components/Icon';
import { difference, estimateFor, referenceAsk } from '@/components/Probability';
import { ReasonList, Tag } from '@/components/Signals';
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
import { useUserId } from '@/components/UserContext';
import { listAnalyses, setPendingIntake } from '@/lib/analyses';
import { dateTime, money, pct, points, signClass, fmt } from '@/lib/format';
import { STRATEGY_LABEL, timeLeft, type CatalogItem, type SignalListItem } from '@/lib/intel';
import type {
  DecisionItem,
  ForecastAnalytics,
  Portfolio,
  ReportListItem,
  RiskPolicy,
} from '@/lib/types';
import { count } from '@/lib/labels';
import { coverageText, totalText } from '@/lib/portfolio';
import { useApi } from '@/lib/useApi';

function QuickAnalyse() {
  const router = useRouter();
  function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPendingIntake(String(new FormData(e.currentTarget).get('event') ?? ''));
    router.push('/analyse');
  }
  return (
    <form className="card" onSubmit={start}>
      <label htmlFor="quick-event">
        <h2>Analyse an event</h2>
      </label>
      <div className="filters-main">
        <input
          id="quick-event"
          name="event"
          maxLength={500}
          placeholder="Type a question, for example: Will the bank cut rates in March?"
          autoComplete="off"
        />
        <button type="submit" className="btn">
          Start
        </button>
      </div>
    </form>
  );
}

interface Step {
  done: boolean;
  title: string;
  detail: string;
  href: string;
}
function GettingStarted({ steps, onDismiss }: { steps: Step[]; onDismiss: () => void }) {
  return (
    <section className="card" aria-labelledby="start-h" data-testid="getting-started">
      <div className="panel-head">
        <h2 id="start-h">
          Getting started: {steps.filter((s) => s.done).length} of {steps.length} done
        </h2>
        <button type="button" className="btn-link" onClick={onDismiss}>
          Hide
        </button>
      </div>
      <ol className="todo">
        {steps.map((s) => (
          <li key={s.title}>
            <div className="row">
              <span className="todo-mark" data-done={s.done}>
                {s.done && <Icon name="check" />}
              </span>
              <span className="sr-only">{s.done ? 'Done:' : 'To do:'}</span>
              <Link href={s.href} className="quiet-link">
                {s.title}
              </Link>
            </div>
            <span className="small muted">{s.detail}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function SignalTable({
  items,
  label,
  estimates = false,
}: {
  items: SignalListItem[];
  label: string;
  estimates?: boolean;
}) {
  const wide = estimates ? 'wide-only' : '';
  return (
    <TableScroll label={label}>
      <table>
        <thead>
          <tr>
            <th scope="col">Event</th>
            {estimates && (
              <th scope="col" className={`num ${wide}`}>
                Estimate
              </th>
            )}{' '}
            <th scope="col" className={`num ${wide}`}>
              Market ask
            </th>
            {estimates && (
              <th scope="col" className={`num ${wide}`}>
                Difference
              </th>
            )}{' '}
            <th scope="col">Window</th>
          </tr>
        </thead>
        <tbody>
          {items.map((s) => {
            const mp = s.withheld ? null : s.content.modelProbability;
            const est = mp ? estimateFor(mp, s.outcomeId) : null;
            const ask = referenceAsk(s.actions);
            const gap = difference(est?.value ?? null, ask?.price ?? null);
            return (
              <tr key={s.signalId}>
                <td className="cell-title">
                  <Link href={`/signals/${s.signalId}`}>{s.title}</Link>
                  <div className="small muted">
                    {STRATEGY_LABEL[s.strategy] ?? s.strategy}, {s.outcomeId.toUpperCase()} side
                  </div>
                  {estimates && est && (
                    <div className="small phone-only">
                      Estimate <strong>{pct(est.value)}</strong> ({pct(est.low, 0)}–
                      {pct(est.high, 0)}), ask {ask ? pct(ask.price) : 'none'}
                      {gap && `, ${points(gap)}`}
                    </div>
                  )}
                </td>
                {estimates && (
                  <td className={`num ${wide}`}>
                    {est ? pct(est.value) : <span className="muted">none</span>}
                    {est && (
                      <div className="small muted">
                        {pct(est.low, 0)}–{pct(est.high, 0)}
                      </div>
                    )}
                  </td>
                )}{' '}
                <td className={`num ${wide}`}>{ask ? pct(ask.price) : '—'}</td>
                {estimates && <td className={`num ${wide}`}>{gap ? points(gap) : '—'}</td>}
                <td className="nowrap">{timeLeft(s.content.expiresAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}

function RiskLimits({ policy, portfolio }: { policy: RiskPolicy; portfolio: Portfolio }) {
  const markets = [...new Set(portfolio.positions.map((p) => p.market_id))];
  const largest = markets
    .map((m) =>
      sum(portfolio.positions.filter((p) => p.market_id === m).map((p) => dec(p.cost_basis))),
    )
    .reduce((a, b) => (b.greaterThan(a) ? b : a), ZERO);
  const limit = dec(policy.maxMarketExposure);
  const used = limit.isZero() ? null : toDecimalString(largest.div(limit).toDecimalPlaces(4));
  return (
    <>
      <dl className="kv kv-end">
        <dt>Max loss per trade</dt>
        <dd>{money(policy.maxLossPerTrade)}</dd>
        <dt>Daily loss limit</dt>
        <dd>{money(policy.dailyLossLimit)}</dd>
        <dt>Largest market exposure</dt>
        <dd>
          {money(toDecimalString(largest))} of {money(policy.maxMarketExposure)}
        </dd>
      </dl>
      {used && (
        <svg
          className="meter"
          role="img"
          aria-label={`${pct(used, 0)} of the per-market limit used`}
        >
          <rect className="meter-track" width="100%" height="6" rx="3" />
          <rect
            className="meter-fill"
            width={pct(dec(used).greaterThan(1) ? '1' : used, 1)}
            height="6"
            rx="3"
          />
        </svg>
      )}
    </>
  );
}

export default function HomePage() {
  const userId = useUserId();
  const portfolio = useApi<Portfolio>('/portfolio');
  const reports = useApi<{ items: ReportListItem[] }>('/reports?limit=5');
  const decisions = useApi<{ items: DecisionItem[] }>('/decisions?limit=4');
  const signals = useApi<{ items: SignalListItem[]; killSwitchEngaged: boolean }>(
    '/signals?state=ENTRY_TRIGGERED&live=true&limit=6',
  );
  // The estimate engine and the price-path (scalp) engine are separate: each has its own panel.
  const estimates = useApi<{ items: SignalListItem[] }>(
    '/signals?strategy=PROBABILITY_VALUE&live=true&limit=6',
  );
  const watched = useApi<{ items: CatalogItem[] }>(
    '/propositions?limit=5&status=ACTIVE&watched=true',
  );
  const alertPrefs = useApi<{ enabled: boolean }>('/alerts/preferences');
  const forecasts = useApi<ForecastAnalytics>('/analytics/forecasts?limit=1');
  const settings = useApi<{ riskPolicy: RiskPolicy }>('/settings');
  const p = portfolio.data;

  // Device state is read after mount, so the server render never guesses it.
  const [analysed, setAnalysed] = useState(false);
  const [hidden, setHidden] = useState(true);
  const hideKey = `synodos.start-hidden.${userId}`;
  useEffect(() => {
    setAnalysed(listAnalyses(userId).length > 0);
    try {
      setHidden(localStorage.getItem(hideKey) === '1');
    } catch {
      setHidden(false);
    }
  }, [userId, hideKey]);
  const ready = reports.data && watched.data && alertPrefs.data && forecasts.data ? true : false;
  const steps: Step[] = [
    {
      done: analysed,
      title: 'Analyse an event',
      detail: 'Paste a market or type a question, then save it.',
      href: '/analyse',
    },
    {
      done: (watched.data?.items.length ?? 0) > 0,
      title: 'Watch an event',
      detail: 'Follow its estimate and price.',
      href: '/discover',
    },
    {
      done: alertPrefs.data?.enabled === true,
      title: 'Turn on alerts',
      detail: 'Off until you choose. Watched events only.',
      href: '/alerts',
    },
    {
      done: (forecasts.data?.counts.total ?? 0) > 0,
      title: 'Record a forecast',
      detail: 'Locked, then scored when the market resolves.',
      href: '/probability',
    },
    {
      done: (reports.data?.items.length ?? 0) > 0,
      title: 'Make a paper trade',
      detail: 'Simulated cash, with a decision report.',
      href: '/portfolio',
    },
  ];
  function dismiss() {
    setHidden(true);
    try {
      localStorage.setItem(hideKey, '1');
    } catch {
      // Hidden for this visit only.
    }
  }

  return (
    <>
      <h1>Home</h1>
      <SyntheticDataNotice />
      {signals.data?.killSwitchEngaged && (
        <p className="notice notice-error" role="alert">
          <strong>Kill switch engaged.</strong> New signals and paper entries are blocked.
        </p>
      )}
      <QuickAnalyse />
      {ready && !hidden && steps.some((s) => !s.done) && (
        <GettingStarted steps={steps} onDismiss={dismiss} />
      )}
      <ErrorNotice error={portfolio.error} onRetry={portfolio.reload} />
      {portfolio.loading && !p ? (
        <Loading />
      ) : p ? (
        <>
          <ExecutionModelsNotice m={p.executionModels}>
            The <Link href="/portfolio">portfolio</Link> shows each version on its own.
          </ExecutionModelsNotice>
          <div className="figures">
            <Kpi
              label="Paper cash"
              value={money(p.cash)}
              hint={`Started with ${money(p.startingCash)}, simulated`}
            />
            <Kpi
              label="Realized P&L"
              value={money(p.realizedPnl)}
              tone={signClass(p.realizedPnl)}
              hint="After fees"
            />
            <Kpi
              label="Unrealized P&L (estimate)"
              value={totalText(p.unrealizedPnl.value)}
              tone={signClass(p.unrealizedPnl.value)}
              hint={coverageText(p.unrealizedPnl) ?? 'At current bids, after exit fees'}
            />
            <Kpi
              label="Open positions"
              value={String(p.positions.length)}
              hint={`Fees paid ${money(p.feesPaid)}`}
            />
          </div>
        </>
      ) : null}

      <div className="split">
        <div className="stack">
          <section className="card" aria-labelledby="estimates-h" data-testid="home-estimates">
            <div className="panel-head">
              <h2 id="estimates-h">SYNODOS estimates against the market</h2>
              <Link href="/discover">All events</Link>
            </div>
            <ErrorNotice error={estimates.error} onRetry={estimates.reload} />
            {estimates.loading && !estimates.data ? (
              <Loading />
            ) : estimates.data?.items.length ? (
              <>
                <SignalTable items={estimates.data.items} label="Estimates" estimates />
                <p className="small muted">
                  Experimental and uncalibrated. Differences are before fees and spread.
                </p>
              </>
            ) : (
              <EmptyState unless={estimates.error}>No current estimates.</EmptyState>
            )}
          </section>
          <section className="card" aria-labelledby="signals-h" data-testid="dashboard-signals">
            <div className="panel-head">
              <h2 id="signals-h">Entry conditions met</h2>
              <Link href="/signals">All signals</Link>
            </div>
            <ErrorNotice error={signals.error} onRetry={signals.reload} />
            {signals.loading && !signals.data ? (
              <Loading />
            ) : signals.data?.items.length ? (
              <>
                <SignalTable items={signals.data.items} label="Triggered signals" />
                <p className="small muted">
                  Paper only. Open a signal for its exit and invalidation rules.
                </p>
              </>
            ) : (
              <EmptyState unless={signals.error}>
                Nothing meets its entry conditions right now. Signals update every minute.
              </EmptyState>
            )}
          </section>
          <section className="card" aria-labelledby="recent-reports">
            <div className="panel-head">
              <h2 id="recent-reports">Recent paper trades</h2>
              <Link href="/reports">All reports</Link>
            </div>
            <ErrorNotice error={reports.error} onRetry={reports.reload} />
            {reports.loading && !reports.data ? (
              <Loading />
            ) : reports.data?.items.length ? (
              <TableScroll label="Recent paper trades">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Market</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="num">
                        Realized
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {reports.data.items.map((r) => (
                      <tr key={r.reportId}>
                        <td className="cell-title">
                          <Link href={`/reports/${r.reportId}`}>{r.question}</Link>
                          <div className="small muted">{dateTime(r.createdAt)}</div>
                        </td>
                        <td>
                          <StatusBadge status={r.status} />
                        </td>
                        <td className={`num ${signClass(r.realizedPnl)}`}>
                          {money(r.realizedPnl)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : (
              <EmptyState unless={reports.error}>
                No paper trades yet. Open one from a <Link href="/signals">signal</Link> or from
                your own estimate in the <Link href="/probability">probability workspace</Link>.
              </EmptyState>
            )}
          </section>
        </div>

        <div className="stack">
          <section className="card" aria-labelledby="watched-h">
            <div className="panel-head">
              <h2 id="watched-h">Watched, closing soonest</h2>
              <Link href="/watchlist">Watchlist</Link>
            </div>
            <ErrorNotice error={watched.error} onRetry={watched.reload} />
            {watched.loading && !watched.data ? (
              <Loading />
            ) : watched.data?.items.length ? (
              <ul className="line-list">
                {watched.data.items.map((w) => (
                  <li key={w.propositionId}>
                    <Link
                      href={`/discover/${encodeURIComponent(w.propositionId)}`}
                      className="quiet-link"
                    >
                      {w.title}
                    </Link>
                    <div className="small muted">
                      {timeLeft(w.observeAt)}, {count(w.liveSignals, 'current signal')}
                    </div>
                  </li>
                ))}
              </ul>
            ) : watched.loading ? (
              <Loading />
            ) : (
              <EmptyState unless={watched.error}>
                Nothing watched. <Link href="/discover">Find an event</Link> to follow.
              </EmptyState>
            )}
          </section>
          <section className="card" aria-labelledby="limits-h">
            <div className="panel-head">
              <h2 id="limits-h">Risk limits</h2>
              <Link href="/settings#risk">Change</Link>
            </div>
            {settings.data && p ? (
              <RiskLimits policy={settings.data.riskPolicy} portfolio={p} />
            ) : (
              <ErrorNotice error={settings.error} />
            )}
          </section>
          <section className="card" aria-labelledby="record-h">
            <div className="panel-head">
              <h2 id="record-h">Your forecast record</h2>
              <Link href="/analytics">Details</Link>
            </div>
            <ErrorNotice error={forecasts.error} onRetry={forecasts.reload} />
            {forecasts.data &&
              (forecasts.data.counts.total === 0 ? (
                <EmptyState unless={forecasts.error}>No forecasts recorded yet.</EmptyState>
              ) : (
                <dl className="kv kv-end">
                  <dt>Recorded</dt>
                  <dd>{forecasts.data.counts.total}</dd>
                  <dt>Scored (simulated)</dt>
                  <dd>{forecasts.data.counts.scored}</dd>
                  <dt>Brier score</dt>
                  <dd>
                    {forecasts.data.summary.brier
                      ? fmt(forecasts.data.summary.brier, 4)
                      : 'not scored yet'}
                    {forecasts.data.summary.brier && forecasts.data.summary.smallSample && (
                      <span className="muted"> (small sample)</span>
                    )}
                  </dd>
                </dl>
              ))}
          </section>
          <section className="card" aria-labelledby="recent-decisions">
            <div className="panel-head">
              <h2 id="recent-decisions">Risk decisions</h2>
              <Link href="/trades?tab=decisions">Decision log</Link>
            </div>
            <ErrorNotice error={decisions.error} onRetry={decisions.reload} />
            {decisions.loading && !decisions.data ? (
              <Loading />
            ) : decisions.data?.items.length ? (
              <ul className="line-list">
                {decisions.data.items.map((d) => (
                  <li key={d.decisionId}>
                    <div className="row">
                      <Tag
                        value={d.decision === 'ALLOW' ? 'PASS' : 'FAIL'}
                        label={d.decision === 'ALLOW' ? 'Allowed' : 'Rejected'}
                      />
                      <Link className="small" href={`/decisions/${d.decisionId}`}>
                        {d.purpose.toLowerCase()}, {dateTime(d.createdAt)}
                      </Link>
                    </div>
                    {d.reasonCodes.length > 0 && <ReasonList codes={d.reasonCodes} max={2} />}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState unless={decisions.error}>No decisions yet.</EmptyState>
            )}
          </section>
          <section className="card" aria-labelledby="system-status">
            <h2 id="system-status">What is running</h2>
            <dl className="kv">
              <dt>Trading</dt>
              <dd>Paper only</dd>
              <dt>Market data</dt>
              <dd>Synthetic, fictional</dd>
              <dt>Venues</dt>
              <dd>
                None connected. <Link href="/settings#venues">Data permissions</Link>
              </dd>
              <dt>Estimates</dt>
              <dd>Experimental model, synthetic events only</dd>
            </dl>
          </section>
        </div>
      </div>
    </>
  );
}
