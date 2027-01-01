'use client';

import { useEffect } from 'react';
import { fmt, money, pct, signClass } from '@/lib/format';
import type { MarketDetail, MarketListItem, Preview } from '@/lib/types';
import { useApi } from '@/lib/useApi';
import { label } from '@/lib/labels';
import { SharedOffers } from './SharedOffers';
import { RiskChecks, StatusBadge } from './ui';

export interface EvidenceRow {
  title: string;
  url: string;
  publisher: string;
  stance: 'SUPPORTS' | 'CONTRADICTS' | 'CONTEXT';
  note: string;
}

export interface Rationale {
  summary: string;
  reasonsFor: string;
  reasonsAgainst: string;
  assumptions: string;
  uncertainties: string;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  entryConditions: string;
  exitConditions: string;
  stopConditions: string;
  evidence: EvidenceRow[];
}

export const EMPTY_RATIONALE: Rationale = {
  summary: '',
  reasonsFor: '',
  reasonsAgainst: '',
  assumptions: '',
  uncertainties: '',
  confidence: 'LOW',
  entryConditions: '',
  exitConditions: '',
  stopConditions: '',
  evidence: [],
};

const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

export function rationaleComplete(r: Rationale): boolean {
  return (
    !!r.summary.trim() &&
    lines(r.reasonsFor).length > 0 &&
    lines(r.reasonsAgainst).length > 0 &&
    !!r.entryConditions.trim() &&
    !!r.exitConditions.trim() &&
    !!r.stopConditions.trim() &&
    r.evidence.every((e) => e.title.trim())
  );
}

/** Convert form state into the API's RationaleInput. Evidence retrievedAt is the time of entry. */
export function toRationaleInput(r: Rationale) {
  const now = new Date().toISOString();
  return {
    summary: r.summary.trim(),
    reasonsFor: lines(r.reasonsFor),
    reasonsAgainst: lines(r.reasonsAgainst),
    assumptions: lines(r.assumptions),
    uncertainties: lines(r.uncertainties),
    confidence: r.confidence,
    entryConditions: r.entryConditions.trim(),
    exitConditions: r.exitConditions.trim(),
    stopConditions: r.stopConditions.trim(),
    evidence: r.evidence.map((e) => ({
      title: e.title.trim(),
      url: e.url.trim() || null,
      publisher: e.publisher.trim() || null,
      publishedAt: null,
      retrievedAt: now,
      stance: e.stance,
      note: e.note.trim(),
    })),
  };
}

export function MarketOutcomeSelect(props: {
  marketId: string;
  outcomeId: string;
  onMarket: (id: string) => void;
  onOutcome: (id: string) => void;
  onDetail: (d: MarketDetail | null) => void;
}) {
  const { marketId, outcomeId, onMarket, onOutcome, onDetail } = props;
  const list = useApi<{ items: MarketListItem[] }>('/markets?status=OPEN');
  const detail = useApi<MarketDetail>(marketId ? `/markets/${encodeURIComponent(marketId)}` : null);
  useEffect(() => onDetail(detail.data), [detail.data, onDetail]);
  const markets = (list.data?.items ?? []).filter((m) => m.displayPermission === 'ALLOW');
  return (
    <div className="grid grid-2">
      <div className="field">
        <label htmlFor="market">Market</label>
        <select id="market" value={marketId} onChange={(e) => onMarket(e.target.value)}>
          <option value="">Select a market…</option>
          {markets.map((m) => (
            <option key={m.marketId} value={m.marketId}>
              {m.question}{' '}
              {m.instrumentFamily !== 'BINARY_OUTCOME'
                ? `(${label(m.instrumentFamily).toLowerCase()}, not supported)`
                : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="outcome">Outcome to buy</label>
        <select
          id="outcome"
          value={outcomeId}
          onChange={(e) => onOutcome(e.target.value)}
          disabled={!detail.data}
        >
          {(detail.data?.market.outcomes ?? [{ outcomeId: 'yes', label: 'Yes' }]).map((o) => (
            <option key={o.outcomeId} value={o.outcomeId}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="hint">YES and NO trade on independent books.</span>
      </div>
    </div>
  );
}

function TextArea(props: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  return (
    <div className="field">
      <label htmlFor={props.id}>
        {props.label} {props.required && <span className="hint">(required)</span>}
        {props.hint && <span className="hint"> — {props.hint}</span>}
      </label>
      <textarea
        id={props.id}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </div>
  );
}

export function RationaleEditor({
  value,
  onChange,
}: {
  value: Rationale;
  onChange: (r: Rationale) => void;
}) {
  const set = <K extends keyof Rationale>(k: K, v: Rationale[K]) => onChange({ ...value, [k]: v });
  const setEvidence = (i: number, patch: Partial<EvidenceRow>) =>
    set(
      'evidence',
      value.evidence.map((e, j) => (j === i ? { ...e, ...patch } : e)),
    );
  return (
    <section className="card" aria-labelledby="rationale-h">
      <h2 id="rationale-h">Decision rationale</h2>
      <p className="small muted">
        Frozen into the Trade Decision Report before the order is submitted. It cannot be edited
        afterwards.
      </p>
      <TextArea
        id="summary"
        label="Thesis summary"
        value={value.summary}
        onChange={(v) => set('summary', v)}
        required
      />
      <div className="grid grid-2">
        <TextArea
          id="for"
          label="Reasons for"
          hint="one per line"
          value={value.reasonsFor}
          onChange={(v) => set('reasonsFor', v)}
          required
        />
        <TextArea
          id="against"
          label="Reasons against"
          hint="one per line"
          value={value.reasonsAgainst}
          onChange={(v) => set('reasonsAgainst', v)}
          required
        />
        <TextArea
          id="assumptions"
          label="Assumptions"
          hint="one per line"
          value={value.assumptions}
          onChange={(v) => set('assumptions', v)}
        />
        <TextArea
          id="uncertainties"
          label="Uncertainties"
          hint="one per line"
          value={value.uncertainties}
          onChange={(v) => set('uncertainties', v)}
        />
      </div>
      <div className="field">
        <label htmlFor="confidence">Your confidence</label>
        <select
          id="confidence"
          value={value.confidence}
          onChange={(e) => set('confidence', e.target.value as Rationale['confidence'])}
        >
          <option value="LOW">Low</option>
          <option value="MEDIUM">Medium</option>
          <option value="HIGH">High</option>
        </select>
      </div>
      <div className="grid grid-3">
        <TextArea
          id="entry"
          label="Entry conditions"
          value={value.entryConditions}
          onChange={(v) => set('entryConditions', v)}
          required
        />
        <TextArea
          id="exit"
          label="Exit / invalidation conditions"
          value={value.exitConditions}
          onChange={(v) => set('exitConditions', v)}
          required
        />
        <TextArea
          id="stop"
          label="Stop conditions"
          value={value.stopConditions}
          onChange={(v) => set('stopConditions', v)}
          required
        />
      </div>
      <h3>Evidence</h3>
      <p className="small muted">
        User-supplied and unverified. SYNODOS does not retrieve or check these sources yet.
      </p>
      {value.evidence.map((e, i) => (
        <fieldset key={i} className="card">
          <legend className="small">Evidence {i + 1}</legend>
          <div className="grid grid-2">
            <div className="field">
              <label htmlFor={`ev-title-${i}`}>Title</label>
              <input
                id={`ev-title-${i}`}
                value={e.title}
                onChange={(x) => setEvidence(i, { title: x.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor={`ev-url-${i}`}>URL</label>
              <input
                id={`ev-url-${i}`}
                type="url"
                value={e.url}
                onChange={(x) => setEvidence(i, { url: x.target.value })}
                placeholder="https://"
              />
            </div>
            <div className="field">
              <label htmlFor={`ev-pub-${i}`}>Publisher</label>
              <input
                id={`ev-pub-${i}`}
                value={e.publisher}
                onChange={(x) => setEvidence(i, { publisher: x.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor={`ev-stance-${i}`}>Stance</label>
              <select
                id={`ev-stance-${i}`}
                value={e.stance}
                onChange={(x) =>
                  setEvidence(i, { stance: x.target.value as EvidenceRow['stance'] })
                }
              >
                <option value="SUPPORTS">Supports</option>
                <option value="CONTRADICTS">Contradicts</option>
                <option value="CONTEXT">Context</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={`ev-note-${i}`}>Note</label>
            <input
              id={`ev-note-${i}`}
              value={e.note}
              onChange={(x) => setEvidence(i, { note: x.target.value })}
            />
          </div>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() =>
              set(
                'evidence',
                value.evidence.filter((_, j) => j !== i),
              )
            }
          >
            Remove evidence
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="btn btn-secondary"
        onClick={() =>
          set('evidence', [
            ...value.evidence,
            { title: '', url: '', publisher: '', stance: 'SUPPORTS', note: '' },
          ])
        }
      >
        Add evidence
      </button>
    </section>
  );
}

export function RiskSummary({ preview }: { preview: Preview }) {
  return (
    <section className="card" aria-labelledby="risk-h">
      <div className="page-head">
        <h2 id="risk-h">Risk decision</h2>
        <StatusBadge status={preview.risk.decision} />
      </div>
      <RiskChecks checks={preview.risk.checks} />
      <p className="small muted">
        Risk policy version {preview.risk.policyVersion}. The risk service has final authority; it
        fails closed.
      </p>
    </section>
  );
}

export function ProbabilityPreviewPanel({ preview }: { preview: Preview }) {
  const p = preview.probability;
  if (!p) return <p className="muted">No probability evaluation available (see risk checks).</p>;
  return (
    <section className="card" aria-labelledby="ev-h">
      <h2 id="ev-h">Expected value (pre-trade estimate)</h2>
      <div className="stack">
        <dl className="kv">
          <div className="sr-contents">
            <dt>Expected fill</dt>
            <dd>
              {fmt(p.expectedFillQuantity, 0)} of {fmt(p.requestedQuantity, 0)} ({pct(p.fillRatio)})
            </dd>
          </div>
          <div className="sr-contents">
            <dt>Depth-weighted fill price</dt>
            <dd>{fmt(p.expectedAveragePrice, 4)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Market ask</dt>
            <dd>
              {fmt(p.impliedProbabilityProxy, 3)}{' '}
              <span className="small muted">not a fair probability</span>
            </dd>
          </div>
          <div className="sr-contents">
            <dt>Gross edge / contract</dt>
            <dd className={signClass(p.grossEdgePerUnit)}>{fmt(p.grossEdgePerUnit, 4)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Break-even probability</dt>
            <dd>{pct(p.breakEvenProbability, 2)}</dd>
          </div>
        </dl>
        <dl className="kv">
          <div className="sr-contents">
            <dt>Cost before fees</dt>
            <dd>{money(p.expectedNotional)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Fees</dt>
            <dd>{money(p.expectedFeesTotal)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Gross EV</dt>
            <dd className={signClass(p.grossEv)}>{money(p.grossEv)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Net EV</dt>
            <dd className={signClass(p.netEv)}>
              <strong>{money(p.netEv)}</strong>
            </dd>
          </div>
          <div className="sr-contents">
            <dt>Max loss / max gain</dt>
            <dd>
              {money(p.maxLoss)} / {money(p.maxGain)}
            </dd>
          </div>
        </dl>
      </div>
      <p className="small muted">
        Net EV = probability × payout × filled quantity − executable cost − fees. Spread and depth
        impact ({fmt(p.impactPerUnit, 4)}/contract) are already inside the fill price and are not
        charged twice.
      </p>
      <SharedOffers taken={preview.book.takenAsks} />
      {preview.sizing && (
        <p className="small">
          Largest size within your risk caps:{' '}
          <strong>{fmt(preview.sizing.maxQuantityWithinLimits, 0)}</strong> (set by{' '}
          {label(preview.sizing.bindingConstraint).toLowerCase()}).
        </p>
      )}
    </section>
  );
}

export function ScalpPreviewPanel({ preview }: { preview: Preview }) {
  const s = preview.scalp;
  if (!s) return <p className="muted">No round-trip evaluation available (see risk checks).</p>;
  return (
    <section className="card" aria-labelledby="rt-h">
      <h2 id="rt-h">Round-trip economics (pre-trade estimate)</h2>
      <div className="stack">
        <dl className="kv">
          <div className="sr-contents">
            <dt>Expected entry fill</dt>
            <dd>
              {fmt(s.expectedFillQuantity, 0)} ({pct(s.fillRatio)})
            </dd>
          </div>
          <div className="sr-contents">
            <dt>Entry price (depth-weighted)</dt>
            <dd>{fmt(s.entryAveragePrice, 4)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Entry cost incl. fees</dt>
            <dd>{money(s.entryCost)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Break-even exit price</dt>
            <dd>{fmt(s.breakEvenExitPrice)}</dd>
          </div>
        </dl>
        <dl className="kv">
          <div className="sr-contents">
            <dt>Exit now into bids</dt>
            <dd className={signClass(s.immediateExitNet)}>{money(s.immediateExitNet)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Net at target</dt>
            <dd className={signClass(s.netAtTarget)}>{money(s.netAtTarget)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Net at stop</dt>
            <dd className={signClass(s.netAtStop)}>{money(s.netAtStop)}</dd>
          </div>
          <div className="sr-contents">
            <dt>Assumption-weighted EV</dt>
            <dd className={signClass(s.assumptionWeightedEv)}>
              {s.assumptionWeightedEv
                ? money(s.assumptionWeightedEv)
                : 'not computed (no assumption given)'}
            </dd>
          </div>
        </dl>
      </div>
      <SharedOffers taken={preview.book.takenAsks} />
      <ul className="small muted">
        {s.assumptions.map((a) => (
          <li key={a}>{a}</li>
        ))}
      </ul>
    </section>
  );
}
