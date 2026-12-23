'use client';

import Link from 'next/link';
import { use, useEffect } from 'react';
import { ExitForm } from '@/components/ExitForm';
import { OrderBook } from '@/components/OrderBook';
import { SharedOffers } from '@/components/SharedOffers';
import {
  ErrorNotice,
  ExecutionModelsNotice,
  KV,
  Loading,
  PaperBadge,
  RiskChecks,
  StatusBadge,
  TableScroll,
} from '@/components/ui';
import { dateTime, duration, fmt, money, pct, signClass } from '@/lib/format';
import { unpricedText } from '@/lib/portfolio';
import type { ExecutionModels, FeeLine, Level, RiskCheck } from '@/lib/types';
import { useApi } from '@/lib/useApi';

interface Snapshot {
  schemaVersion: string;
  /** Present when the entry was made against a published signal version. */
  signal?: {
    signalId: string;
    signalVersion: number;
    contentHash: string;
    strategy: string;
    strategyVersion: string;
    modelVersion: string;
    listingId: string;
    matchGrade: string;
    planHash: string;
    actionId: string;
  };
  identification: { reportId: string; decisionId: string; mode: string };
  strategy: {
    engine: string;
    tradeType: string;
    initiation: string;
    strategyId: string;
    strategyVersion: string;
  };
  market: {
    question: string;
    marketId: string;
    venue: string;
    category: string;
    closeTime: string;
    resolution: { rulesText: string; source: string; rulesVersion: string };
    provenance: { dataClass: string };
  };
  instrument: { outcomeLabel: string; payoutIfTrue: string; tickSize: string };
  order: {
    side: string;
    orderType: string;
    timeInForce: string;
    limitPrice: string;
    requestedQuantity: string;
    expectedFillQuantity: string;
    expectedAveragePrice: string | null;
  };
  estimatedProbability: {
    value: string | null;
    source: string;
    uncertaintyLow: string | null;
    uncertaintyHigh: string | null;
    note: string;
  };
  marketImplied: { bestAskProxy: string | null; midProxy: string | null; note: string };
  expectedValue: {
    method: string;
    costsChargedInNetEv: string[];
    grossEv: string | null;
    netEv: string | null;
    netEvPerFilledUnit: string | null;
    grossEdgePerUnit: string | null;
    breakEvenProbability: string | null;
    scalp: null | {
      targetExitPrice: string;
      stopExitPrice: string;
      netAtTarget: string;
      netAtStop: string;
      immediateExitNet: string | null;
      breakEvenExitPrice: string | null;
      assumedTargetProbability: string | null;
      assumptionWeightedEv: string | null;
      finalOutcomeProbability: string | null;
      signalDescription: string;
    };
  };
  research: {
    evidence: {
      title: string;
      url: string | null;
      publisher: string | null;
      retrievedAt: string;
      stance: string;
      note: string;
      provenance: string;
    }[];
    note: string;
  };
  rationale: {
    summary: string;
    reasonsFor: string[];
    reasonsAgainst: string[];
    userAssumptions: string[];
    systemAssumptions: string[];
    uncertainties: string[];
    confidence: { userStated: string; dataQuality: string };
  };
  liquidity: {
    bookSnapshotId: string;
    bidsTop: Level[];
    asksTop: Level[];
    bestBid: string | null;
    bestAsk: string | null;
    spread: string | null;
    expectedImpactPerUnit: string | null;
    expectedFillRatio: string;
    imbalanceTop5: string | null;
    sharedAsks?: { taken: Level[] };
    bookProvenance: { dataClass: string; receivedAt: string };
  };
  costs: {
    feeScheduleId: string;
    feeScheduleVersion: string;
    expectedFees: FeeLine[];
    expectedFeesTotal: string;
    expectedNotional: string;
    expectedTotalCost: string;
    maxLoss: string;
  };
  risk: {
    checks: RiskCheck[];
    policyId: string;
    policyVersion: number;
    serviceVersion: string;
    dataRights: {
      outcome: string;
      reasonCodes: string[];
      policyId: string | null;
      policyVersion: string | null;
    };
    capabilityProfile: { profileId: string; version: string };
  };
  sizing: {
    method: string;
    maxQuantityWithinLimits: string;
    bindingConstraint: string;
    formula: string;
  };
  conditions: {
    entry: string;
    exit: string;
    stop: string;
    takeProfitPrice: string | null;
    stopLossPrice: string | null;
    maxHoldSeconds: number | null;
  };
  versions: Record<string, string | null>;
  simulation: {
    fillModel: string;
    simulatedLatencyMs: number;
    depthHaircut: string;
    label: string;
  };
  decidedAt: string;
  unavailable: { field: string; reason: string }[];
}

interface Measure {
  value: string;
  unit: string;
  source: string;
}

/** Added in snapshot version 2; absent from reports stored before it. */
interface SnapshotV2 {
  exitBuffer: null | {
    seconds: number;
    policyVersion: number;
    marketClosesAt: string;
    latestAllowedExitAt: string;
    plannedLatestExitAt: string;
  };
  marketSignals: { momentum: Measure | null; volatility: Measure | null };
  alternativeSide: null | {
    outcomeLabel: string;
    bookSnapshotId: string;
    bestBid: string | null;
    bestAsk: string;
    requestedQuantity: string;
    executableQuantity: string;
    executableAveragePrice: string;
    expectedFees: string;
    probability: { value: string; basis: string } | null;
    netEv: string | null;
    netEvPerUnit: string | null;
  };
  noTrade: {
    thresholds: {
      code: string;
      unit: ThresholdUnit;
      actual: string;
      comparison: 'AT_MOST' | 'AT_LEAST' | 'BELOW' | 'ABOVE';
      threshold: string;
      margin: string;
    }[];
  };
}
type ThresholdUnit = 'MS' | 'SECONDS' | 'RATIO' | 'PRICE' | 'USD';

interface ReportView {
  report: {
    reportId: string;
    status: string;
    engine: string;
    tradeType: string;
    createdAt: string;
    closedAt: string | null;
    narrativeStatus: string;
  };
  integrity: { status: string; storedHash: string; recomputedHash: string; schemaVersion: string };
  /** Current rights for signal-derived content (null for workspace trades). */
  signalRights?: { allowed: boolean; uses: string[]; reasonCodes: string[] } | null;
  preTrade: Snapshot & Partial<SnapshotV2>;
  execution: {
    orders: {
      id: string;
      purpose: string;
      side: string;
      time_in_force: string;
      limit_price: string;
      quantity: string;
      filled_quantity: string;
      average_fill_price: string | null;
      status: string;
      cancel_reason: string | null;
      created_at: string;
      fill_model_version: string | null;
      events: {
        from_status: string | null;
        to_status: string;
        occurred_at: string;
        reason: string | null;
      }[];
    }[];
    fills: {
      id: string;
      purpose: string;
      sequence: number;
      side: string;
      price: string;
      quantity: string;
      fee_total: string;
      fill_model_version: string;
      occurred_at: string;
    }[];
    models: ExecutionModels;
    entry: { quantity: string; averagePrice: string | null; fees: string; notional: string };
    exit: { quantity: string; averagePrice: string | null; fees: string; notional: string };
  };
  postTrade: {
    position: { quantity: string; cost_basis: string; status: string } | null;
    mark: null | {
      kind: string;
      liquidationValue?: string;
      unrealizedPnl?: string;
      fullyLiquidatable?: boolean;
      asOf?: string;
      reason?: string;
    };
    realizedPnl: string;
    feesPaid: string;
    settlement?: {
      label: string;
      dataClass: string;
      resolution: null | {
        eventId: string;
        status: 'RESOLVED' | 'VOID' | 'DISPUTED';
        outcomeId: string | null;
        source: string;
        resolvedAt: string;
      };
      records: {
        kind: 'SETTLEMENT' | 'CORRECTION' | 'REVIEW';
        basis: string;
        payout_target: string | null;
        payout_delta: string;
        realized_pnl_delta: string;
        created_at: string;
      }[];
      correctionsRealizedPnl: string;
    };
    returnOnCost: string | null;
    exitReason: string | null;
    holdingSeconds: number | null;
    thesisOutcome: string;
    analysis: string[];
    analysisMethod: string;
  };
  timeline: {
    sequence: number;
    event_type: string;
    phase: string;
    actor: string;
    occurred_at: string;
    links: { kind: 'SECTION' | 'ORDER' | 'FILL' | 'DECISION'; id: string }[];
  }[];
}

const NOT_IN_V1 = 'Not recorded in this report version.';

const COMPARISON = { AT_MOST: 'at most', AT_LEAST: 'at least', BELOW: 'below', ABOVE: 'above' };
function inUnit(value: string, unit: ThresholdUnit): string {
  if (unit === 'USD') return money(value);
  if (unit === 'RATIO') return pct(value);
  if (unit === 'PRICE') return fmt(value, 4);
  return unit === 'SECONDS' ? duration(value) : `${fmt(value, 0)} ms`;
}

const LINK_TEXT: Record<string, string> = {
  snapshot: 'Snapshot',
  evidence: 'Evidence',
  estimate: 'Estimate',
  intent: 'Order intent',
  risk: 'Risk checks',
  settlement: 'Settlement',
};
function TimelineLinks({ links }: { links: ReportView['timeline'][number]['links'] }) {
  if (!links.length) return <>—</>;
  return (
    <span className="row">
      {links.map((l) =>
        l.kind === 'DECISION' ? (
          <Link key={l.kind + l.id} href={`/decisions/${l.id}`}>
            Decision
          </Link>
        ) : l.kind === 'SECTION' ? (
          <a key={l.kind + l.id} href={`#${l.id}`}>
            {LINK_TEXT[l.id] ?? l.id}
          </a>
        ) : (
          <a key={l.kind + l.id} href={`#${l.kind.toLowerCase()}-${l.id}`}>
            {l.kind === 'ORDER' ? 'Order' : 'Fill'}
          </a>
        ),
      )}
    </span>
  );
}

/** Why the other outcome, or no trade at all, was not chosen (SYN-53). Recorded facts only. */
function Alternatives({ s }: { s: ReportView['preTrade'] }) {
  const missing = (field: string) =>
    s.schemaVersion === 'tdr-snapshot-v1'
      ? NOT_IN_V1
      : `Unavailable: ${s.unavailable.find((u) => u.field === field)?.reason ?? 'no reason recorded.'}`;
  const other = s.alternativeSide;
  const measure = (m: Measure | null | undefined, field: string) =>
    m ? (
      <>
        {m.value} {m.unit.toLowerCase()} <span className="small muted">{m.source}</span>
      </>
    ) : (
      <span className="muted">{missing(field)}</span>
    );
  return (
    <section className="card" id="alternatives" data-testid="alternatives">
      <h3>The other outcome</h3>
      {other ? (
        <KV
          items={[
            ['Outcome', other.outcomeLabel],
            ['Best bid / ask', `${fmt(other.bestBid, 3)} / ${fmt(other.bestAsk, 3)}`],
            [
              'Executable',
              `${fmt(other.executableQuantity, 0)} of ${fmt(other.requestedQuantity, 0)} @ ${fmt(other.executableAveragePrice, 4)}`,
            ],
            ['Expected fees', money(other.expectedFees)],
            [
              'Probability',
              other.probability
                ? `${pct(other.probability.value)} (${other.probability.basis})`
                : '—',
            ],
            [
              'Net EV',
              other.netEv ? (
                <span className={signClass(other.netEv)}>
                  {money(other.netEv)} ({fmt(other.netEvPerUnit, 4)} per contract)
                </span>
              ) : (
                <span className="muted">{missing('alternativeSide.netEv')}</span>
              ),
            ],
          ]}
        />
      ) : (
        <p className="muted">{missing('alternativeSide')}</p>
      )}
      <h3>Not trading</h3>
      {s.noTrade ? (
        <>
          <p className="small muted">
            No trade would have been the result if any of these limits had not been met.
          </p>
          <TableScroll label="Limits the trade had to pass">
            <table>
              <thead>
                <tr>
                  <th scope="col">Limit</th>
                  <th scope="col" className="num">
                    At decision
                  </th>
                  <th scope="col" className="num">
                    Required
                  </th>
                  <th scope="col" className="num">
                    Margin
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.noTrade.thresholds.map((x) => (
                  <tr key={x.code}>
                    <td>{x.code}</td>
                    <td className="num">{inUnit(x.actual, x.unit)}</td>
                    <td className="num">
                      {COMPARISON[x.comparison]} {inUnit(x.threshold, x.unit)}
                    </td>
                    <td className="num">{inUnit(x.margin, x.unit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </>
      ) : (
        <p className="muted">{NOT_IN_V1}</p>
      )}
      <h3>Exit buffer before close</h3>
      {s.exitBuffer ? (
        <KV
          items={[
            ['Buffer', `${Math.round(s.exitBuffer.seconds / 60)} min`],
            ['Risk policy', `v${s.exitBuffer.policyVersion}`],
            ['Latest allowed exit', dateTime(s.exitBuffer.latestAllowedExitAt)],
            ['Latest planned exit', dateTime(s.exitBuffer.plannedLatestExitAt)],
            ['Market closes', dateTime(s.exitBuffer.marketClosesAt)],
          ]}
        />
      ) : (
        <p className="muted">{missing('exitBuffer')}</p>
      )}
      <h3>Market movement</h3>
      <KV
        items={[
          ['Momentum', measure(s.marketSignals?.momentum, 'marketSignals.momentum')],
          ['Volatility', measure(s.marketSignals?.volatility, 'marketSignals.volatility')],
        ]}
      />
    </section>
  );
}

const List = ({ items }: { items: string[] }) =>
  items.length ? (
    <ul>
      {items.map((i) => (
        <li key={i}>{i}</li>
      ))}
    </ul>
  ) : (
    <p className="muted">None recorded.</p>
  );

export default function ReportDetailPage({ params }: { params: Promise<{ reportId: string }> }) {
  const { reportId } = use(params);
  const { data, error, loading, reload } = useApi<ReportView>(`/reports/${reportId}`);
  // A queued paper order is executed by the worker (durable job): refresh until it reaches a state.
  const pending = data?.report.status === 'PENDING_EXECUTION' || data?.report.status === 'CLOSING';
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => reload(), 2_000);
    return () => clearInterval(timer);
  }, [pending, reload]);
  // A link such as /reports/…#order-… arrives before the report is loaded.
  const loaded = !!data;
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (loaded && id) document.getElementById(id)?.scrollIntoView();
  }, [loaded]);
  if (loading && !data)
    return (
      <>
        <h1>Trade Decision Report</h1>
        <Loading />
      </>
    );
  if (error || !data)
    return (
      <>
        <h1>Trade Decision Report</h1>
        <ErrorNotice error={error} />
      </>
    );
  const { report, integrity, preTrade: s, execution: x, postTrade: post } = data;
  const isScalp = s.strategy.engine === 'SCALP';

  return (
    <>
      <div className="page-head">
        <div>
          <div className="row">
            <PaperBadge />
            <StatusBadge status={report.status} />
            <span
              className={`badge ${integrity.status === 'VERIFIED' ? 'badge-ok' : 'badge-bad'}`}
              title={`Snapshot hash ${integrity.storedHash}`}
            >
              Snapshot integrity: {integrity.status}
            </span>
          </div>
          <h1>{s.market.question}</h1>
          <p className="muted">
            {s.strategy.engine} · {s.strategy.tradeType} · BUY {s.instrument.outcomeLabel} · decided{' '}
            {dateTime(s.decidedAt)} · initiated by{' '}
            {s.strategy.initiation === 'USER_MANUAL' ? 'you (manual)' : 'strategy'}
          </p>
        </div>
        <div className="row no-print">
          <a className="btn btn-secondary" href={`/api/reports/${reportId}/export.json`}>
            Export JSON
          </a>
          <a className="btn btn-secondary" href={`/api/reports/${reportId}/export.csv`}>
            Export CSV
          </a>
          <button type="button" className="btn btn-secondary" onClick={() => window.print()}>
            Print
          </button>
        </div>
      </div>
      {data.signalRights && !data.signalRights.allowed && (
        <div className="notice notice-warn" role="status" data-testid="signal-rights-withheld">
          Details derived from the signal’s data sources (model probability, expected value, entry
          and exit conditions, the venue plan) are withheld because current data rights do not
          permit showing them. Your simulated orders, fills and results are unaffected, and the
          stored report is unchanged and still verifiable.
        </div>
      )}
      {integrity.status !== 'VERIFIED' && (
        <div className="notice notice-error" role="alert">
          The stored snapshot does not match its recorded hash. Treat this report as compromised and
          escalate.
        </div>
      )}
      {s.market.provenance.dataClass === 'SYNTHETIC' && (
        <div className="notice notice-warn">
          Simulated execution against synthetic market data. Results do not indicate achievable live
          performance.
        </div>
      )}

      <ExecutionModelsNotice m={x.models} />

      <section className="card">
        <h2>Summary</h2>
        <p>{s.rationale.summary}</p>
        <div className="grid grid-3">
          <dl className="kv">
            <div className="sr-contents">
              <dt>Requested / filled</dt>
              <dd>
                {fmt(s.order.requestedQuantity, 0)} / {fmt(x.entry.quantity, 0)}
              </dd>
            </div>
            <div className="sr-contents">
              <dt>Est. vs actual entry</dt>
              <dd>
                {fmt(s.order.expectedAveragePrice, 4)} → {fmt(x.entry.averagePrice, 4)}
              </dd>
            </div>
            <div className="sr-contents">
              <dt>Exit filled</dt>
              <dd>
                {fmt(x.exit.quantity, 0)} @ {fmt(x.exit.averagePrice, 4)}
              </dd>
            </div>
          </dl>
          <dl className="kv">
            <div className="sr-contents">
              <dt>Realized P&L</dt>
              <dd className={signClass(post.realizedPnl)}>{money(post.realizedPnl)}</dd>
            </div>
            <div className="sr-contents">
              <dt>Fees paid</dt>
              <dd>{money(post.feesPaid)}</dd>
            </div>
            <div className="sr-contents">
              <dt>Return on cost</dt>
              <dd>{pct(post.returnOnCost, 2)}</dd>
            </div>
          </dl>
          <dl className="kv">
            <div className="sr-contents">
              <dt>Open quantity</dt>
              <dd>{fmt(post.position?.quantity, 0)}</dd>
            </div>
            <div className="sr-contents">
              <dt>Unrealized (estimate)</dt>
              <dd className={signClass(post.mark?.unrealizedPnl)}>
                {post.mark?.unrealizedPnl ? money(post.mark.unrealizedPnl) : '—'}
              </dd>
            </div>
            <div className="sr-contents">
              <dt>Exit reason</dt>
              <dd>{post.exitReason ?? '—'}</dd>
            </div>
          </dl>
        </div>
      </section>

      {report.status === 'OPEN' && post.position && (
        <section className="card no-print">
          <h2>Exit position</h2>
          <ExitForm
            reportId={reportId}
            openQuantity={fmt(post.position.quantity, 0)}
            bestBid={null}
            onDone={reload}
          />
        </section>
      )}

      {s.signal && (
        <section className="card" data-testid="report-signal">
          <h2>Signal (frozen at entry)</h2>
          <dl className="kv">
            {(
              [
                [
                  'Signal',
                  <a key="l" href={`/signals/${s.signal.signalId}`}>
                    {s.signal.signalId}
                  </a>,
                ],
                ['Version', `v${s.signal.signalVersion}`],
                ['Strategy', `${s.signal.strategy} @ ${s.signal.strategyVersion}`],
                ['Model', `${s.signal.modelVersion} (experimental)`],
                ['Venue listing', `${s.signal.listingId} · match ${s.signal.matchGrade}`],
                ['Content hash', s.signal.contentHash],
                ['Plan hash', s.signal.planHash],
              ] as [string, React.ReactNode][]
            ).map(([k, v]) => (
              <div key={k} className="sr-contents">
                <dt>{k}</dt>
                <dd className={k.endsWith('hash') ? 'mono small' : ''}>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <h2 id="snapshot">Pre-trade decision (frozen {dateTime(s.decidedAt)})</h2>
      <div className="grid grid-2">
        <section className="card" id="estimate">
          <h3>Probability</h3>
          <dl className="kv">
            <div className="sr-contents">
              <dt>Estimate</dt>
              <dd>
                {s.estimatedProbability.value ? pct(s.estimatedProbability.value) : 'Not provided'}{' '}
                <span className="badge badge-neutral">{s.estimatedProbability.source}</span>
              </dd>
            </div>
            <div className="sr-contents">
              <dt>Uncertainty</dt>
              <dd>
                {s.estimatedProbability.uncertaintyLow
                  ? `${pct(s.estimatedProbability.uncertaintyLow)} – ${pct(s.estimatedProbability.uncertaintyHigh)}`
                  : '—'}
              </dd>
            </div>
            <div className="sr-contents">
              <dt>Market proxy (best ask / mid)</dt>
              <dd>
                {fmt(s.marketImplied.bestAskProxy, 3)} / {fmt(s.marketImplied.midProxy, 3)}
              </dd>
            </div>
          </dl>
          <p className="small muted">
            {s.estimatedProbability.note} {s.marketImplied.note}
          </p>
          <h3>Expected value</h3>
          {isScalp && s.expectedValue.scalp ? (
            <dl className="kv">
              <div className="sr-contents">
                <dt>Target / stop</dt>
                <dd>
                  {s.expectedValue.scalp.targetExitPrice} / {s.expectedValue.scalp.stopExitPrice}
                </dd>
              </div>
              <div className="sr-contents">
                <dt>Net at target / stop</dt>
                <dd>
                  {money(s.expectedValue.scalp.netAtTarget)} /{' '}
                  {money(s.expectedValue.scalp.netAtStop)}
                </dd>
              </div>
              <div className="sr-contents">
                <dt>Exit now (at decision)</dt>
                <dd>{money(s.expectedValue.scalp.immediateExitNet)}</dd>
              </div>
              <div className="sr-contents">
                <dt>Break-even exit</dt>
                <dd>{fmt(s.expectedValue.scalp.breakEvenExitPrice)}</dd>
              </div>
              <div className="sr-contents">
                <dt>Assumption-weighted EV</dt>
                <dd>
                  {s.expectedValue.scalp.assumptionWeightedEv
                    ? money(s.expectedValue.scalp.assumptionWeightedEv)
                    : '—'}{' '}
                  <span className="small muted">
                    (user assumption {s.expectedValue.scalp.assumedTargetProbability ?? 'none'})
                  </span>
                </dd>
              </div>
              <div className="sr-contents">
                <dt>Final-outcome probability</dt>
                <dd>
                  {s.expectedValue.scalp.finalOutcomeProbability ?? 'not provided'}{' '}
                  <span className="small muted">(separate from the price thesis)</span>
                </dd>
              </div>
            </dl>
          ) : (
            <dl className="kv">
              <div className="sr-contents">
                <dt>Gross EV</dt>
                <dd className={signClass(s.expectedValue.grossEv)}>
                  {money(s.expectedValue.grossEv)}
                </dd>
              </div>
              <div className="sr-contents">
                <dt>Net EV</dt>
                <dd className={signClass(s.expectedValue.netEv)}>{money(s.expectedValue.netEv)}</dd>
              </div>
              <div className="sr-contents">
                <dt>Net EV / contract</dt>
                <dd>{fmt(s.expectedValue.netEvPerFilledUnit, 4)}</dd>
              </div>
              <div className="sr-contents">
                <dt>Gross edge / contract</dt>
                <dd>{fmt(s.expectedValue.grossEdgePerUnit, 4)}</dd>
              </div>
              <div className="sr-contents">
                <dt>Break-even probability</dt>
                <dd>{pct(s.expectedValue.breakEvenProbability, 2)}</dd>
              </div>
            </dl>
          )}
          <p className="small muted">
            Method: {s.expectedValue.method}. Costs charged:{' '}
            {s.expectedValue.costsChargedInNetEv.join(', ') || 'none'}.
          </p>
          <h3>Costs</h3>
          <dl className="kv">
            <div className="sr-contents">
              <dt>Notional</dt>
              <dd>{money(s.costs.expectedNotional)}</dd>
            </div>
            {s.costs.expectedFees.map((f) => (
              <div className="sr-contents" key={f.type}>
                <dt>{f.type}</dt>
                <dd>
                  {money(f.amount)} <span className="small muted">{f.basis}</span>
                </dd>
              </div>
            ))}
            <div className="sr-contents">
              <dt>Total expected cost</dt>
              <dd>{money(s.costs.expectedTotalCost)}</dd>
            </div>
            <div className="sr-contents">
              <dt>Maximum loss</dt>
              <dd>{money(s.costs.maxLoss)}</dd>
            </div>
          </dl>
        </section>
        <section className="card">
          <h3>Liquidity at decision</h3>
          <OrderBook
            level={4}
            title="Decision-time book (top 5)"
            bids={s.liquidity.bidsTop}
            asks={s.liquidity.asksTop}
            caption={`Snapshot ${s.liquidity.bookSnapshotId} · ${s.liquidity.bookProvenance.dataClass} · ${dateTime(s.liquidity.bookProvenance.receivedAt)}`}
          />
          <dl className="kv">
            <div className="sr-contents">
              <dt>Spread</dt>
              <dd>{fmt(s.liquidity.spread)}</dd>
            </div>
            <div className="sr-contents">
              <dt>Expected impact / contract</dt>
              <dd>{fmt(s.liquidity.expectedImpactPerUnit, 4)}</dd>
            </div>
            <div className="sr-contents">
              <dt>Expected fill ratio</dt>
              <dd>{pct(s.liquidity.expectedFillRatio)}</dd>
            </div>
          </dl>
          <SharedOffers taken={s.liquidity.sharedAsks?.taken} past />
          <h3>Sizing</h3>
          <p className="small">{s.sizing.method}</p>
          <p className="small mono">{s.sizing.formula}</p>
          <p className="small">
            Max within limits: {fmt(s.sizing.maxQuantityWithinLimits, 0)} (binding:{' '}
            {s.sizing.bindingConstraint})
          </p>
        </section>
      </div>

      <div className="grid grid-2">
        <section className="card">
          <h3>Reasons for</h3>
          <List items={s.rationale.reasonsFor} />
          <h3>Reasons against</h3>
          <List items={s.rationale.reasonsAgainst} />
          <h3>Uncertainties</h3>
          <List items={s.rationale.uncertainties} />
          <h3>Confidence</h3>
          <p>
            {s.rationale.confidence.userStated}{' '}
            <span className="small muted">
              ({s.signal ? 'from the signal' : 'user-stated'}) ·{' '}
              {s.rationale.confidence.dataQuality}
            </span>
          </p>
        </section>
        <section className="card">
          <h3>{s.signal ? 'Assumptions of the signal' : 'Your assumptions'}</h3>
          <List items={s.rationale.userAssumptions} />
          <h3>System assumptions</h3>
          <List items={s.rationale.systemAssumptions} />
          <h3 id="intent">Order intent</h3>
          <p>
            {s.order.side} {fmt(s.order.requestedQuantity, 0)} {s.instrument.outcomeLabel} at{' '}
            {s.order.limitPrice} or better · {s.order.orderType} · {s.order.timeInForce}
          </p>
          <h3>Conditions</h3>
          <dl className="kv">
            <div className="sr-contents">
              <dt>Entry</dt>
              <dd>{s.conditions.entry}</dd>
            </div>
            <div className="sr-contents">
              <dt>Exit</dt>
              <dd>{s.conditions.exit}</dd>
            </div>
            <div className="sr-contents">
              <dt>Stop</dt>
              <dd>{s.conditions.stop}</dd>
            </div>
            {s.conditions.maxHoldSeconds && (
              <div className="sr-contents">
                <dt>Max hold</dt>
                <dd>{Math.round(s.conditions.maxHoldSeconds / 60)} min</dd>
              </div>
            )}
          </dl>
        </section>
      </div>

      <Alternatives s={s} />

      <section className="card" id="evidence">
        <h3>Evidence</h3>
        <p className="small muted">{s.research.note}</p>
        {s.research.evidence.length ? (
          <ul>
            {s.research.evidence.map((e, i) => (
              <li key={i}>
                <span className="badge badge-neutral">{e.stance}</span>{' '}
                {e.url ? (
                  <a href={e.url} rel="noopener noreferrer nofollow" target="_blank">
                    {e.title}
                  </a>
                ) : (
                  e.title
                )}
                {e.publisher && <span className="muted"> — {e.publisher}</span>}{' '}
                <span className="small muted">
                  retrieved {dateTime(e.retrievedAt)} · {e.provenance}
                </span>
                {e.note && <div className="small">{e.note}</div>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No evidence supplied.</p>
        )}
      </section>

      <section className="card" id="risk">
        <h3>Risk controls at entry</h3>
        <RiskChecks checks={s.risk.checks} />
        <p>
          <Link href={`/decisions/${s.identification.decisionId}`}>Open the risk decision</Link>
        </p>
        <p className="small muted">
          Risk policy {s.risk.policyId.slice(0, 8)}… v{s.risk.policyVersion} ·{' '}
          {s.risk.serviceVersion} · data rights {s.risk.dataRights.outcome} (
          {s.risk.dataRights.policyVersion}) · capability {s.risk.capabilityProfile.profileId}@
          {s.risk.capabilityProfile.version}
        </p>
      </section>

      <section className="card">
        <h3>Versions and simulation assumptions</h3>
        <dl className="kv">
          {Object.entries(s.versions).map(([k, v]) => (
            <div className="sr-contents" key={k}>
              <dt>{k}</dt>
              <dd className="mono">{v ?? 'none'}</dd>
            </div>
          ))}
          <div className="sr-contents">
            <dt>Simulated latency</dt>
            <dd>{s.simulation.simulatedLatencyMs} ms (recorded, not applied to the book)</dd>
          </div>
          <div className="sr-contents">
            <dt>Depth haircut</dt>
            <dd>{s.simulation.depthHaircut}</dd>
          </div>
        </dl>
        {s.unavailable.length > 0 && (
          <>
            <h3>Unavailable at decision time</h3>
            <ul className="small">
              {s.unavailable.map((u) => (
                <li key={u.field}>
                  <span className="mono">{u.field}</span>: {u.reason}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <h2>Execution (simulated)</h2>
      <section className="card">
        <h3>Orders</h3>
        <TableScroll label="Orders">
          <table>
            <thead>
              <tr>
                <th scope="col">Purpose</th>
                <th scope="col">Side / TIF</th>
                <th scope="col" className="num">
                  Limit
                </th>
                <th scope="col" className="num">
                  Qty
                </th>
                <th scope="col" className="num">
                  Filled
                </th>
                <th scope="col" className="num">
                  Avg
                </th>
                <th scope="col">Status path</th>
              </tr>
            </thead>
            <tbody>
              {x.orders.map((o) => (
                <tr key={o.id} id={`order-${o.id}`}>
                  <td>
                    {o.purpose}
                    <div className="small muted">{o.fill_model_version}</div>
                  </td>
                  <td>
                    {o.side} · {o.time_in_force}
                  </td>
                  <td className="num">{fmt(o.limit_price)}</td>
                  <td className="num">{fmt(o.quantity, 0)}</td>
                  <td className="num">{fmt(o.filled_quantity, 0)}</td>
                  <td className="num">{fmt(o.average_fill_price, 4)}</td>
                  <td className="small">
                    {o.events.map((e) => e.to_status).join(' → ')}
                    {o.cancel_reason ? ` (${o.cancel_reason})` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <h3>Fills</h3>
        <TableScroll label="Fills">
          <table>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Purpose</th>
                <th scope="col">Side</th>
                <th scope="col" className="num">
                  Price
                </th>
                <th scope="col" className="num">
                  Qty
                </th>
                <th scope="col" className="num">
                  Fees
                </th>
                <th scope="col">Model</th>
              </tr>
            </thead>
            <tbody>
              {x.fills.map((f) => (
                <tr key={f.id} id={`fill-${f.id}`}>
                  <td>{dateTime(f.occurred_at)}</td>
                  <td>{f.purpose}</td>
                  <td>{f.side}</td>
                  <td className="num">{fmt(f.price, 4)}</td>
                  <td className="num">{fmt(f.quantity, 0)}</td>
                  <td className="num">{money(f.fee_total)}</td>
                  <td className="small">{f.fill_model_version}</td>
                </tr>
              ))}
              {x.fills.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">
                    No fills.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableScroll>
      </section>

      {pending && (
        <div className="notice notice-info" role="status" data-testid="execution-pending">
          The simulated order is recorded and queued for the paper execution worker. This page
          refreshes until it is executed or expires. Nothing is sent to any venue.
        </div>
      )}
      {report.status === 'RESOLUTION_REVIEW' && (
        <div className="notice notice-warn" role="status" data-testid="resolution-review">
          The SYNTHETIC resolution of this market is disputed. Nothing is settled and the position
          is kept until the dispute is determined.
        </div>
      )}

      <h2>Post-trade</h2>
      {post.settlement && (post.settlement.resolution || post.settlement.records.length > 0) && (
        <section className="card" id="settlement" data-testid="settlement">
          <h3>
            Settlement <span className="badge badge-warn">{post.settlement.label}</span>
          </h3>
          {post.settlement.resolution && (
            <p>
              Effective resolution: <strong>{post.settlement.resolution.status}</strong>
              {post.settlement.resolution.outcomeId
                ? ` (${post.settlement.resolution.outcomeId})`
                : ''}{' '}
              · source {post.settlement.resolution.source} · {post.settlement.dataClass}
            </p>
          )}
          {post.settlement.records.length > 0 && (
            <TableScroll label="Settlement records">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Record</th>
                    <th scope="col">Basis</th>
                    <th scope="col" className="num">
                      Target payout
                    </th>
                    <th scope="col" className="num">
                      Cash change
                    </th>
                    <th scope="col" className="num">
                      Realized change
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {post.settlement.records.map((r) => (
                    <tr key={`${r.kind}-${r.created_at}`}>
                      <td>{dateTime(r.created_at)}</td>
                      <td>{r.kind}</td>
                      <td>{r.basis}</td>
                      <td className="num">
                        {r.payout_target === null ? '—' : money(r.payout_target)}
                      </td>
                      <td className="num">{money(r.payout_delta)}</td>
                      <td className={`num ${signClass(r.realized_pnl_delta)}`}>
                        {money(r.realized_pnl_delta)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
          <p className="small muted">
            Settlement uses SIMULATED outcomes from SYNTHETIC fixtures. A correction is posted as a
            new compensating ledger entry; earlier entries are never changed.
          </p>
        </section>
      )}
      <section className="card">
        <ul>
          {post.analysis.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
        <p className="small muted">
          {post.analysisMethod} Thesis outcome: {post.thesisOutcome}. Narrative:{' '}
          {report.narrativeStatus.replaceAll('_', ' ').toLowerCase()}.
        </p>
        {post.mark && (
          <p className="small muted">
            Mark: {post.mark.kind}
            {post.mark.asOf ? ` as of ${dateTime(post.mark.asOf)}` : ''}
            {post.mark.fullyLiquidatable === false
              ? ' — partial valuation: buyers want less than the whole position, the rest is counted as $0'
              : ''}
            {post.mark.reason ? ` — ${unpricedText(post.mark.reason)}` : ''}
          </p>
        )}
      </section>

      <section className="card">
        <h3>Timeline (append-only)</h3>
        <TableScroll label="Report timeline">
          <table>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Time</th>
                <th scope="col">Phase</th>
                <th scope="col">Event</th>
                <th scope="col">Actor</th>
                <th scope="col">Goes to</th>
              </tr>
            </thead>
            <tbody>
              {data.timeline.map((e) => (
                <tr key={e.sequence}>
                  <td className="num">{e.sequence}</td>
                  <td>{dateTime(e.occurred_at)}</td>
                  <td>
                    <span className="badge badge-neutral">{e.phase.replace('_', '-')}</span>
                  </td>
                  <td>
                    {e.event_type}
                    {/* The recorded name of every exit fill, the last one included. */}
                    {e.event_type === 'TradeReportPartialExit' && (
                      <div className="small muted">
                        One exit fill. The whole position is sold only at “TradeReportClosed”.
                      </div>
                    )}
                  </td>
                  <td className="small mono mono-words">{e.actor === 'user' ? 'you' : e.actor}</td>
                  <td>
                    <TimelineLinks links={e.links} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className="small muted">
          Report {report.reportId} · schema {integrity.schemaVersion} · snapshot hash{' '}
          <span className="mono">{integrity.storedHash}</span>
        </p>
      </section>
    </>
  );
}
