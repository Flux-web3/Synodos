'use client';

import Link from 'next/link';
import { use, type ReactNode } from 'react';
import { OrderBook } from '@/components/OrderBook';
import { SharedOffers } from '@/components/SharedOffers';
import { KV, LoadFailure, Loading, PaperBadge, RiskChecks, StatusBadge } from '@/components/ui';
import { REASON_TEXT } from '@/lib/api';
import { dateTime, fmt, money, pct, signClass } from '@/lib/format';
import { label, readable } from '@/lib/labels';
import type { DecisionDetail } from '@/lib/types';
import { useApi } from '@/lib/useApi';

type Rows = [string, ReactNode][];
const Bullets = ({ items }: { items: string[] }) => (
  <ul>
    {items.map((i) => (
      <li key={i}>{readable(i)}</li>
    ))}
  </ul>
);

function Inputs({ d }: { d: DecisionDetail }) {
  const { inputs: i } = d;
  const order: Rows = [
    ['Quantity', i.quantity ? fmt(i.quantity, 0) : 'All that was held'],
    ['Limit price', fmt(i.limitPrice, 4)],
    ['Time in force', i.timeInForce ?? '—'],
  ];
  if (i.reason) order.push(['Exit reason', label(i.reason).toLowerCase()]);
  if (i.note) order.push(['Note', i.note]);
  if (i.probability)
    order.push([
      'Probability',
      <>
        {pct(i.probability.value)}
        {i.probability.uncertaintyLow &&
          ` (${pct(i.probability.uncertaintyLow)} – ${pct(i.probability.uncertaintyHigh)})`}{' '}
        <span className="badge badge-neutral">{label(i.probability.source)}</span>
      </>,
    ]);
  if (i.scalp)
    order.push(
      ['Target / stop', `${i.scalp.targetExitPrice} / ${i.scalp.stopExitPrice}`],
      ['Maximum hold', `${Math.round(i.scalp.maxHoldSeconds / 60)} min`],
      ['Final-outcome probability', pct(i.scalp.finalOutcomeProbability)],
      ['Description', i.scalp.signalDescription],
    );
  return (
    <section className="card">
      <h2>What was asked for</h2>
      <KV items={order} />
      {i.rationale && (
        <>
          <h3>Rationale</h3>
          <p>{i.rationale.summary}</p>
          <h4>Reasons for</h4>
          <Bullets items={i.rationale.reasonsFor} />
          <h4>Reasons against</h4>
          <Bullets items={i.rationale.reasonsAgainst} />
          <KV
            items={[
              ['Entry', i.rationale.entryConditions],
              ['Exit', i.rationale.exitConditions],
              ['Stop', i.rationale.stopConditions],
            ]}
          />
        </>
      )}
    </section>
  );
}

function Evaluation({ d }: { d: DecisionDetail }) {
  const { evaluation: e } = d;
  const rows: Rows = [];
  if (e.evaluatedAt) rows.push(['Evaluated', dateTime(e.evaluatedAt)]);
  const p = e.probability;
  if (p)
    rows.push(
      ['Expected fill', `${fmt(p.expectedFillQuantity, 0)} @ ${fmt(p.expectedAveragePrice, 4)}`],
      ['Notional / fees', `${money(p.expectedNotional)} / ${money(p.expectedFeesTotal)}`],
      [
        'Net EV',
        <span key="ev" className={signClass(p.netEv)}>
          {money(p.netEv)} ({fmt(p.netEvPerFilledUnit, 4)} per contract)
        </span>,
      ],
      ['Maximum loss', money(p.maxLoss)],
    );
  const s = e.scalp;
  if (s)
    rows.push(
      ['Expected fill', `${fmt(s.expectedFillQuantity, 0)} @ ${fmt(s.entryAveragePrice, 4)}`],
      ['Entry cost', money(s.entryCost)],
      ['Net at target / stop', `${money(s.netAtTarget)} / ${money(s.netAtStop)}`],
      ['Break-even exit', fmt(s.breakEvenExitPrice, 4)],
    );
  if (d.purpose === 'EXIT')
    rows.push([
      'Expected exit',
      e.expectedExitQuantity
        ? `${fmt(e.expectedExitQuantity, 0)} @ ${fmt(e.expectedAveragePrice, 4)}`
        : '—',
    ]);
  if (e.sizing)
    rows.push([
      'Most the limits allowed',
      `${fmt(e.sizing.maxQuantityWithinLimits, 0)} (${label(e.sizing.bindingConstraint).toLowerCase()})`,
    ]);
  if (e.account)
    rows.push(
      ['Paper cash available', money(e.account.cash)],
      ['Exposure to this market', money(e.account.marketExposure)],
      ['Realized P&L that day', money(e.account.realizedToday)],
    );
  if (e.feeSchedule)
    rows.push([
      'Fee schedule',
      `${e.feeSchedule.scheduleId}@${e.feeSchedule.version} (${e.feeSchedule.status})`,
    ]);
  if (e.capability) rows.push(['Order rules', `${e.capability.profileId}@${e.capability.version}`]);
  if (e.bookSnapshotId)
    rows.push([
      'Book snapshot',
      <span key="b" className="mono">
        {e.bookSnapshotId}
      </span>,
    ]);
  return (
    <section className="card">
      <h2>What was known at the time</h2>
      <KV items={rows} />
      {e.book && (
        <OrderBook
          title="Decision-time book (top 5)"
          bids={e.book.bids.slice(0, 5)}
          asks={e.book.asks.slice(0, 5)}
          caption={`Snapshot ${e.book.snapshotId} · ${dateTime(e.book.receivedAt)}`}
        />
      )}
      <SharedOffers taken={e.book?.takenAsks} past />
    </section>
  );
}

export default function DecisionPage({ params }: { params: Promise<{ decisionId: string }> }) {
  const { decisionId } = use(params);
  const { data: d, error, loading, reload } = useApi<DecisionDetail>(`/decisions/${decisionId}`);
  if (!d && loading)
    return (
      <>
        <h1>Risk decision</h1>
        <Loading />
      </>
    );
  if (!d)
    return (
      <LoadFailure
        error={error}
        what="Risk decision"
        back={['/trades?tab=decisions', 'Decision log']}
        onRetry={reload}
      />
    );
  return (
    <>
      <div className="page-head">
        <div>
          <div className="row">
            <PaperBadge />
            <StatusBadge status={d.classification} />
          </div>
          <h1>{d.question}</h1>
          <p className="muted">
            {d.purpose === 'ENTRY' ? 'Entry' : 'Exit'} · {label(d.tradeType)} ·{' '}
            {d.evaluation.outcome?.label ?? d.outcomeId} · {d.venue} · {dateTime(d.createdAt)}
          </p>
        </div>
        {d.reportId && (
          <Link
            className="btn btn-secondary"
            href={`/reports/${d.reportId}${d.orderId ? `#order-${d.orderId}` : ''}`}
          >
            Open the Trade Decision Report
          </Link>
        )}
      </div>
      {(!d.priceDisplay.allowed || d.signalRights?.allowed === false) && (
        <div className="notice notice-warn" role="status" data-testid="decision-withheld">
          Some inputs are withheld because current data rights do not permit showing them. The
          stored decision is unchanged.
        </div>
      )}
      <section className="card">
        <h2>Risk checks</h2>
        {d.reasonCodes.length > 0 ? (
          <>
            <p>
              <strong>Rejected; no order was created.</strong>
            </p>
            <ul>
              {d.reasonCodes.map((c) => (
                <li key={c}>
                  {REASON_TEXT[c] ?? label(c)} <span className="mono">({c})</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>Every check passed.</p>
        )}
        <RiskChecks checks={d.checks} full />
        <p className="small muted">
          Risk policy v{d.riskPolicyVersion}
          {d.riskServiceVersion && ` · ${d.riskServiceVersion}`}
        </p>
      </section>
      <div className="grid grid-2">
        <Inputs d={d} />
        <Evaluation d={d} />
      </div>
    </>
  );
}
