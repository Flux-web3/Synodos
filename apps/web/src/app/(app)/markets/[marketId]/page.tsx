'use client';

import Link from 'next/link';
import { use } from 'react';
import { OrderBook } from '@/components/OrderBook';
import { PriceChart } from '@/components/PriceChart';
import { LoadFailure, Loading, StatusBadge, SyntheticDataNotice } from '@/components/ui';
import { dateTime, fmt } from '@/lib/format';
import { label } from '@/lib/labels';
import type { MarketDetail } from '@/lib/types';
import { useApi } from '@/lib/useApi';

export default function MarketDetailPage({ params }: { params: Promise<{ marketId: string }> }) {
  const { marketId } = use(params);
  const { data, error, loading, reload } = useApi<MarketDetail>(
    `/markets/${encodeURIComponent(marketId)}`,
  );
  if (loading && !data)
    return (
      <>
        <h1>Market</h1>
        <Loading />
      </>
    );
  if (error || !data)
    return (
      <LoadFailure
        error={error}
        what="Market"
        back={['/markets', 'All markets']}
        onRetry={reload}
      />
    );
  const m = data.market;
  const tradable = m.status === 'OPEN' && m.instrumentFamily === 'BINARY_OUTCOME';

  return (
    <>
      <div className="page-head">
        <div>
          <p className="small">
            <Link href="/markets">← Markets</Link>
          </p>
          <h1>{m.question}</h1>
          <div className="row">
            <StatusBadge status={m.status} />
            <span className="badge badge-neutral">{m.category}</span>
            <span className="badge badge-neutral">{label(m.instrumentFamily)}</span>
            <span className="small muted">Closes {dateTime(m.closeTime)}</span>
          </div>
        </div>
        <div className="row">
          <Link className="btn" href={`/analyse?market=${encodeURIComponent(m.marketId)}`}>
            Analyse
          </Link>
          {tradable && (
            <>
              <Link className="btn btn-secondary" href={`/probability?marketId=${m.marketId}`}>
                Probability workspace
              </Link>
              <Link className="btn btn-secondary" href={`/scalp?marketId=${m.marketId}`}>
                Scalp workspace
              </Link>
            </>
          )}
        </div>
      </div>
      <SyntheticDataNotice text={data.dataNotice?.replace(/^SIMULATED DATA — g/, 'G')} />
      {!tradable && (
        <div className="notice notice-info">
          This market cannot be paper traded:{' '}
          {m.status !== 'OPEN'
            ? `it is ${m.status.toLowerCase()}`
            : `${label(m.instrumentFamily).toLowerCase()}s are not supported yet`}
          .
        </div>
      )}
      <div className="split">
        <div className="stack">
          <section className="card">
            <PriceChart marketId={m.marketId} />
          </section>
          <div className="grid grid-2">
            {m.outcomes.map((o) => {
              const b = data.books[o.outcomeId];
              return (
                <section className="card" key={o.outcomeId}>
                  {b ? (
                    <>
                      <OrderBook
                        level={2}
                        title={`${o.label} order book`}
                        bids={b.bids}
                        asks={b.asks}
                        caption={`Snapshot ${b.snapshotId} · received ${dateTime(b.provenance.receivedAt)} · ${b.provenance.dataClass}`}
                      />
                      <dl className="kv">
                        <div className="sr-contents">
                          <dt>Spread</dt>
                          <dd>{fmt(b.metrics.spread)}</dd>
                        </div>
                        <div className="sr-contents">
                          <dt>Midpoint (not a price you can trade)</dt>
                          <dd>{fmt(b.metrics.mid, 3)}</dd>
                        </div>
                        <div className="sr-contents">
                          <dt>Bid/ask balance, top 5</dt>
                          <dd>
                            {fmt(b.metrics.imbalanceTop5, 3)}{' '}
                            <span className="small muted">(context, not a signal)</span>
                          </dd>
                        </div>
                      </dl>
                    </>
                  ) : (
                    <p className="muted">Book display not permitted ({data.bookPermission}).</p>
                  )}
                </section>
              );
            })}
          </div>
          <p className="small muted">
            YES and NO books are independent. The NO price is never inferred as 1 − YES; their asks
            typically sum to more than 1.
          </p>
        </div>
        <div className="stack">
          <section className="card">
            <h2>Resolution rules</h2>
            <p>{m.resolution.rulesText}</p>
            <p className="small muted">
              Source: {m.resolution.source} · rules hash{' '}
              <span className="mono">{m.resolution.rulesHash.slice(0, 16)}…</span>
            </p>
          </section>
          <section className="card">
            <h2>Contract terms</h2>
            <dl className="kv">
              <div className="sr-contents">
                <dt>Price step</dt>
                <dd>{m.tickSize}</dd>
              </div>
              <div className="sr-contents">
                <dt>Quantity step</dt>
                <dd>{data.capabilityProfile.quantityIncrement}</dd>
              </div>
              <div className="sr-contents">
                <dt>Time in force</dt>
                <dd>{data.capabilityProfile.timeInForce.join(', ')}</dd>
              </div>
              <div className="sr-contents">
                <dt>Fee schedule</dt>
                <dd>
                  {data.feeSchedule.scheduleId}@{data.feeSchedule.version}
                  <div className="small muted">{data.feeSchedule.source}</div>
                </dd>
              </div>
              <div className="sr-contents">
                <dt>Collateral</dt>
                <dd>{m.collateralAsset}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </>
  );
}
