'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  EMPTY_RATIONALE,
  MarketOutcomeSelect,
  ProbabilityPreviewPanel,
  RationaleEditor,
  RiskSummary,
  rationaleComplete,
  toRationaleInput,
  type Rationale,
} from '@/components/TradeShared';
import { ErrorNotice, SyntheticDataNotice } from '@/components/ui';
import { api } from '@/lib/api';
import { isDecimalInput } from '@/lib/format';
import { useIdempotentBody } from '@/lib/useIdempotentBody';
import { useApi } from '@/lib/useApi';
import type { Forecast, MarketDetail, Preview, TradeResult } from '@/lib/types';
import Link from 'next/link';
import { dateTime } from '@/lib/format';
import { useOnline } from '@/lib/online';

function ProbabilityWorkspace() {
  const online = useOnline();
  const router = useRouter();
  const params = useSearchParams();
  const [marketId, setMarketId] = useState(params.get('marketId') ?? '');
  const [outcomeId, setOutcomeId] = useState('yes');
  const [detail, setDetail] = useState<MarketDetail | null>(null);
  const [probability, setProbability] = useState('');
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  const [quantity, setQuantity] = useState('100');
  const [limitPrice, setLimitPrice] = useState('');
  const [tif, setTif] = useState<'IOC' | 'FOK'>('IOC');
  // Seed time-in-force from the user's saved preference until they choose one here.
  const settings = useApi<{ preferences: { defaultTimeInForce: 'IOC' | 'FOK' } }>('/settings');
  const [tifTouched, setTifTouched] = useState(false);
  useEffect(() => {
    if (!tifTouched && settings.data) setTif(settings.data.preferences.defaultTimeInForce);
  }, [settings.data, tifTouched]);
  const [rationale, setRationale] = useState<Rationale>(EMPTY_RATIONALE);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewKey, setPreviewKey] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const bodyFor = useIdempotentBody<Record<string, unknown>>();
  const forecastBodyFor = useIdempotentBody<Record<string, unknown>>();
  // The immutable forecast recorded for exactly these inputs (explicit boundary: a button, never a
  // re-render). Changing the market, outcome, probability or interval needs a new recording.
  const [recorded, setRecorded] = useState<{ key: string; forecast: Forecast } | null>(null);

  const onDetail = useCallback((d: MarketDetail | null) => {
    setDetail(d);
    const ask = d?.books.yes?.metrics.bestAsk;
    if (ask) setLimitPrice((cur) => cur || ask);
  }, []);

  const inputKey = useMemo(
    () =>
      JSON.stringify([
        marketId,
        outcomeId,
        probability,
        low,
        high,
        quantity,
        limitPrice,
        tif,
        rationale.exitConditions,
      ]),
    [
      marketId,
      outcomeId,
      probability,
      low,
      high,
      quantity,
      limitPrice,
      tif,
      rationale.exitConditions,
    ],
  );
  const inputsValid =
    !!marketId &&
    isDecimalInput(probability) &&
    isDecimalInput(quantity) &&
    isDecimalInput(limitPrice) &&
    (!low || isDecimalInput(low)) &&
    (!high || isDecimalInput(high));
  const previewCurrent = preview !== null && previewKey === inputKey;
  const forecastKey = JSON.stringify([
    marketId,
    outcomeId,
    probability.trim(),
    low.trim(),
    high.trim(),
  ]);
  const forecastCurrent = recorded !== null && recorded.key === forecastKey;
  const canRecord =
    !!marketId &&
    isDecimalInput(probability) &&
    (!low || isDecimalInput(low)) &&
    (!high || isDecimalInput(high)) &&
    !busy;

  async function recordForecast() {
    setError(null);
    setBusy(true);
    const body = forecastBodyFor(forecastKey, (idempotencyKey) => ({
      idempotencyKey,
      marketId,
      outcomeId,
      probabilityYes: probability.trim(),
      uncertaintyLow: low.trim() || null,
      uncertaintyHigh: high.trim() || null,
    }));
    try {
      const r = await api<{ forecast: Forecast }>('/forecasts', { method: 'POST', body });
      setRecorded({ key: forecastKey, forecast: r.forecast });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const canSubmit =
    previewCurrent && preview.risk.decision === 'ALLOW' && rationaleComplete(rationale) && !busy;

  async function runPreview() {
    setError(null);
    setBusy(true);
    try {
      const p = await api<Preview>('/paper/preview', {
        method: 'POST',
        body: {
          engine: 'PROBABILITY',
          marketId,
          outcomeId,
          quantity: quantity.trim(),
          limitPrice: limitPrice.trim(),
          timeInForce: tif,
          probability: { value: probability.trim() },
          scalp: null,
          exitConditions: rationale.exitConditions.trim() || null,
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
    const body = bodyFor(`${inputKey}|${JSON.stringify(rationale)}`, (idempotencyKey) => ({
      engine: 'PROBABILITY',
      tradeType: 'PROBABILITY_VALUE',
      marketId,
      outcomeId,
      quantity: quantity.trim(),
      limitPrice: limitPrice.trim(),
      timeInForce: tif,
      idempotencyKey,
      // Authorized by the recorded forecast when it matches these inputs; otherwise the entry records
      // its own (PAPER_ENTRY) forecast in the same transaction as the report.
      forecastId: forecastCurrent ? recorded!.forecast.id : null,
      probability: {
        value: probability.trim(),
        source: 'USER_ESTIMATE',
        uncertaintyLow: low.trim() || null,
        uncertaintyHigh: high.trim() || null,
      },
      scalp: null,
      rationale: toRationaleInput(rationale),
    }));
    try {
      // 201: executed. 202: durably queued for the worker; the report page shows it as pending.
      const r = await api<TradeResult>('/paper/entries', { method: 'POST', body });
      router.push(`/reports/${r.reportId}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  const outcomeLabel =
    detail?.market.outcomes.find((o) => o.outcomeId === outcomeId)?.label ?? outcomeId;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Probability workspace</h1>
          <p className="muted">
            Compare your probability estimate with executable prices. Net EV is computed
            deterministically after fees.
          </p>
        </div>
      </div>
      <SyntheticDataNotice />
      <div className="notice notice-info">
        No probability model is integrated yet. The probability you enter is recorded as{' '}
        <strong>your forecast (user estimate)</strong>, never as a SYNODOS model forecast. Recorded
        forecasts are immutable and are scored against SIMULATED outcomes in{' '}
        <Link href="/analytics">Forecast analytics</Link>.
      </div>
      <section className="card">
        <h2>Trade parameters</h2>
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
        <div className="grid grid-3">
          <div className="field">
            <label htmlFor="p">Your probability that “{outcomeLabel}” resolves true</label>
            <input
              id="p"
              inputMode="decimal"
              value={probability}
              onChange={(e) => setProbability(e.target.value)}
              placeholder="e.g. 0.55"
              aria-invalid={!!probability && !isDecimalInput(probability)}
              aria-describedby={probability && !isDecimalInput(probability) ? 'p-error' : undefined}
            />
            {probability && !isDecimalInput(probability) && (
              <span className="small neg" id="p-error">
                Enter the probability as a decimal number, for example 0.55.
              </span>
            )}
          </div>
          <div className="field">
            <label htmlFor="low">
              Uncertainty low <span className="hint">(optional)</span>
            </label>
            <input
              id="low"
              inputMode="decimal"
              value={low}
              onChange={(e) => setLow(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="high">
              Uncertainty high <span className="hint">(optional)</span>
            </label>
            <input
              id="high"
              inputMode="decimal"
              value={high}
              onChange={(e) => setHigh(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="qty">Quantity (contracts)</label>
            <input
              id="qty"
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="limit">
              Limit price <span className="hint">max you will pay</span>
            </label>
            <input
              id="limit"
              inputMode="decimal"
              value={limitPrice}
              onChange={(e) => setLimitPrice(e.target.value)}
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
              <option value="IOC">IOC — fill what is available, cancel the rest</option>
              <option value="FOK">FOK — fill completely or not at all</option>
            </select>
          </div>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={runPreview}
            disabled={!inputsValid || busy}
          >
            Preview (nothing is saved)
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={recordForecast}
            disabled={!canRecord || !online}
          >
            {forecastCurrent ? 'Forecast recorded' : 'Record forecast'}
          </button>
        </div>
        {forecastCurrent && (
          <p className="small" role="status" data-testid="forecast-recorded">
            Forecast recorded and locked: {recorded!.forecast.probabilityYes} for “{outcomeLabel}”.
            It can authorize entries until {dateTime(recorded!.forecast.expiresAt)} and stays
            scoreable afterwards.
          </p>
        )}
        {recorded && !forecastCurrent && (
          <p className="small muted">
            Inputs changed since the forecast was recorded; record again to use it for this entry.
          </p>
        )}
      </section>

      <ErrorNotice error={error} />
      {preview && !previewCurrent && (
        <div className="notice notice-warn">
          Inputs changed since the last preview. Preview again before submitting.
        </div>
      )}
      {preview && (
        <div className="grid grid-2">
          <ProbabilityPreviewPanel preview={preview} />
          <RiskSummary preview={preview} />
        </div>
      )}

      <RationaleEditor value={rationale} onChange={setRationale} />

      <section className="card no-print">
        <h2>Submit paper trade</h2>
        <p className="small muted">
          Submitting freezes the Trade Decision Report first. If the report cannot be saved, no
          simulated order is placed.
        </p>
        {!rationaleComplete(rationale) && (
          <p className="small">Complete the required rationale fields to submit.</p>
        )}
        <button type="button" className="btn" onClick={submit} disabled={!canSubmit || !online}>
          {busy ? 'Working…' : 'Submit paper trade'}
        </button>
      </section>
    </>
  );
}

export default function ProbabilityPage() {
  return (
    <Suspense>
      <ProbabilityWorkspace />
    </Suspense>
  );
}
