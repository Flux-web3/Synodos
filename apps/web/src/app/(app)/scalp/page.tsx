'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { OrderBook } from '@/components/OrderBook';
import {
  EMPTY_RATIONALE,
  MarketOutcomeSelect,
  RationaleEditor,
  RiskSummary,
  ScalpPreviewPanel,
  rationaleComplete,
  toRationaleInput,
  type Rationale,
} from '@/components/TradeShared';
import { ErrorNotice, SyntheticDataNotice } from '@/components/ui';
import { api } from '@/lib/api';
import { fmt, isDecimalInput } from '@/lib/format';
import { useIdempotentBody } from '@/lib/useIdempotentBody';
import { useApi } from '@/lib/useApi';
import type { MarketDetail, Preview, TradeResult } from '@/lib/types';
import { useOnline } from '@/lib/online';

const SCALP_TYPES = [
  ['SCALP_MOMENTUM', 'Momentum'],
  ['ORDER_BOOK_IMBALANCE', 'Order-book imbalance'],
  ['VOLATILITY_BREAKOUT', 'Volatility breakout'],
  ['LOW_PRICE_MOMENTUM_SCALP', 'Low-price momentum'],
  ['LOW_PRICE_MEAN_REVERSION_SCALP', 'Low-price mean reversion'],
] as const;

function ScalpWorkspace() {
  const online = useOnline();
  const router = useRouter();
  const params = useSearchParams();
  const [marketId, setMarketId] = useState(params.get('marketId') ?? '');
  const [outcomeId, setOutcomeId] = useState('yes');
  const [detail, setDetail] = useState<MarketDetail | null>(null);
  const [tradeType, setTradeType] = useState<(typeof SCALP_TYPES)[number][0]>('SCALP_MOMENTUM');
  const [quantity, setQuantity] = useState('100');
  const [limitPrice, setLimitPrice] = useState('');
  const [tif, setTif] = useState<'IOC' | 'FOK'>('IOC');
  // Seed time-in-force from the user's saved preference until they choose one here.
  const settings = useApi<{ preferences: { defaultTimeInForce: 'IOC' | 'FOK' } }>('/settings');
  const [tifTouched, setTifTouched] = useState(false);
  useEffect(() => {
    if (!tifTouched && settings.data) setTif(settings.data.preferences.defaultTimeInForce);
  }, [settings.data, tifTouched]);
  const [target, setTarget] = useState('');
  const [stop, setStop] = useState('');
  const [maxHoldMinutes, setMaxHoldMinutes] = useState('60');
  const [assumedP, setAssumedP] = useState('');
  const [finalP, setFinalP] = useState('');
  const [signal, setSignal] = useState('');
  const [rationale, setRationale] = useState<Rationale>(EMPTY_RATIONALE);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewKey, setPreviewKey] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const bodyFor = useIdempotentBody<Record<string, unknown>>();

  const onDetail = useCallback((d: MarketDetail | null) => {
    setDetail(d);
    const ask = d?.books.yes?.metrics.bestAsk;
    if (ask) setLimitPrice((cur) => cur || ask);
  }, []);
  const book = detail?.books[outcomeId];
  const holdSeconds = /^\d+$/.test(maxHoldMinutes) ? Number(maxHoldMinutes) * 60 : 0;
  const inputKey = useMemo(
    () =>
      JSON.stringify([
        marketId,
        outcomeId,
        quantity,
        limitPrice,
        tif,
        target,
        stop,
        holdSeconds,
        assumedP,
      ]),
    [marketId, outcomeId, quantity, limitPrice, tif, target, stop, holdSeconds, assumedP],
  );
  const inputsValid =
    !!marketId &&
    [quantity, limitPrice, target, stop].every(isDecimalInput) &&
    holdSeconds > 0 &&
    (!assumedP || isDecimalInput(assumedP));
  const previewCurrent = preview !== null && previewKey === inputKey;
  const canSubmit =
    previewCurrent &&
    preview.risk.decision === 'ALLOW' &&
    rationaleComplete(rationale) &&
    signal.trim().length > 0 &&
    !busy;

  const scalpBody = () => ({
    targetExitPrice: target.trim(),
    stopExitPrice: stop.trim(),
    maxHoldSeconds: holdSeconds,
    assumedTargetProbability: assumedP.trim() || null,
  });

  async function runPreview() {
    setError(null);
    setBusy(true);
    try {
      const p = await api<Preview>('/paper/preview', {
        method: 'POST',
        body: {
          engine: 'SCALP',
          marketId,
          outcomeId,
          quantity: quantity.trim(),
          limitPrice: limitPrice.trim(),
          timeInForce: tif,
          probability: null,
          scalp: scalpBody(),
          exitConditions: null,
        },
      });
      setPreview(p);
      setPreviewKey(inputKey);
    } catch (e) {
      setError(e);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setError(null);
    setBusy(true);
    const inputs = `${inputKey}|${tradeType}|${finalP}|${signal}|${JSON.stringify(rationale)}`;
    const body = bodyFor(inputs, (idempotencyKey) => ({
      engine: 'SCALP',
      tradeType,
      marketId,
      outcomeId,
      quantity: quantity.trim(),
      limitPrice: limitPrice.trim(),
      timeInForce: tif,
      idempotencyKey,
      probability: null,
      scalp: {
        ...scalpBody(),
        finalOutcomeProbability: finalP.trim() || null,
        signalDescription: signal.trim(),
      },
      rationale: toRationaleInput(rationale),
    }));
    try {
      const r = await api<TradeResult>('/paper/entries', { method: 'POST', body });
      router.push(`/reports/${r.reportId}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Scalp workspace</h1>
          <p className="muted">
            Short-horizon trades judged on executable round-trip economics, not price changes alone.
          </p>
        </div>
      </div>
      <SyntheticDataNotice />
      <div className="notice notice-info">
        Scalp entries are <strong>off by default</strong> until you enable them in{' '}
        <Link href="/settings#risk">Settings → Risk policy</Link> (DEC-012). A low price is not
        evidence of value: the thesis must be a specific, evidenced repricing catalyst.
      </div>
      <section className="card">
        <h2>Market microstructure</h2>
        <MarketOutcomeSelect
          marketId={marketId}
          outcomeId={outcomeId}
          onMarket={(m) => {
            setMarketId(m);
            setOutcomeId('yes');
            setLimitPrice('');
          }}
          onOutcome={(o) => {
            setOutcomeId(o);
            setLimitPrice(detail?.books[o]?.metrics.bestAsk ?? '');
          }}
          onDetail={onDetail}
        />
        {book && (
          <div className="grid grid-2">
            <OrderBook
              title="Executable book"
              bids={book.bids}
              asks={book.asks}
              caption={`Snapshot ${book.snapshotId} · ${book.provenance.dataClass}`}
            />
            <dl className="kv">
              <div className="sr-contents">
                <dt>Spread</dt>
                <dd>{fmt(book.metrics.spread)}</dd>
              </div>
              <div className="sr-contents">
                <dt>Top-5 imbalance</dt>
                <dd>{fmt(book.metrics.imbalanceTop5, 3)}</dd>
              </div>
              <div className="sr-contents">
                <dt>Note</dt>
                <dd className="small muted">
                  Imbalance is descriptive context, not a trading signal on its own.
                </dd>
              </div>
            </dl>
          </div>
        )}
      </section>
      <section className="card">
        <h2>Entry and exit plan</h2>
        <div className="grid grid-3">
          <div className="field">
            <label htmlFor="type">Scalp type</label>
            <select
              id="type"
              value={tradeType}
              onChange={(e) => setTradeType(e.target.value as typeof tradeType)}
            >
              {SCALP_TYPES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="qty">Quantity</label>
            <input
              id="qty"
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="limit">Entry limit price</label>
            <input
              id="limit"
              inputMode="decimal"
              value={limitPrice}
              onChange={(e) => setLimitPrice(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="target">Take-profit exit price</label>
            <input
              id="target"
              inputMode="decimal"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="stop">
              Stop exit price <span className="hint">not guaranteed in thin markets</span>
            </label>
            <input
              id="stop"
              inputMode="decimal"
              value={stop}
              onChange={(e) => setStop(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="hold">Maximum hold (minutes)</label>
            <input
              id="hold"
              inputMode="numeric"
              value={maxHoldMinutes}
              onChange={(e) => setMaxHoldMinutes(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="ap">
              Target-before-stop probability <span className="hint">your assumption, optional</span>
            </label>
            <input
              id="ap"
              inputMode="decimal"
              value={assumedP}
              onChange={(e) => setAssumedP(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="fp">
              Final-outcome probability <span className="hint">recorded separately, optional</span>
            </label>
            <input
              id="fp"
              inputMode="decimal"
              value={finalP}
              onChange={(e) => setFinalP(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="tif">Time in force</label>
            <select
              id="tif"
              value={tif}
              onChange={(e) => {
                setTifTouched(true);
                setTif(e.target.value as 'IOC' | 'FOK');
              }}
            >
              <option value="IOC">IOC</option>
              <option value="FOK">FOK</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="signal">
            Signal / catalyst description <span className="hint">(required)</span>
          </label>
          <textarea
            id="signal"
            value={signal}
            onChange={(e) => setSignal(e.target.value)}
            placeholder="What specific evidence supports a temporary repricing?"
          />
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={runPreview}
          disabled={!inputsValid || busy}
        >
          Preview round trip (nothing is saved)
        </button>
      </section>
      <ErrorNotice error={error} />
      {preview && !previewCurrent && (
        <div className="notice notice-warn">
          Inputs changed since the last preview. Preview again before submitting.
        </div>
      )}
      {preview && (
        <div className="grid grid-2">
          <ScalpPreviewPanel preview={preview} />
          <RiskSummary preview={preview} />
        </div>
      )}
      <RationaleEditor value={rationale} onChange={setRationale} />
      <section className="card no-print">
        <h2>Submit paper scalp</h2>
        <button type="button" className="btn" onClick={submit} disabled={!canSubmit || !online}>
          {busy ? 'Working…' : 'Submit paper trade'}
        </button>
      </section>
    </>
  );
}

export default function ScalpPage() {
  return (
    <Suspense>
      <ScalpWorkspace />
    </Suspense>
  );
}
