'use client';

import { useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { isDecimalInput, newIdempotencyKey } from '@/lib/format';
import { label } from '@/lib/labels';
import type { TradeResult } from '@/lib/types';
import { ErrorNotice } from './ui';
import { useOnline } from '@/lib/online';

const REASONS = [
  'USER_ACTION',
  'TAKE_PROFIT',
  'STOP_LOSS',
  'THESIS_INVALIDATION',
  'EDGE_CONVERGENCE',
  'TIME_EXIT',
  'SIGNAL_REVERSAL',
  'RISK_CONTROL',
  'FORCED_PRE_RESOLUTION_EXIT',
];

/** Exit (sell) all or part of an open paper position. The exit is appended to the same report. */
export function ExitForm({
  reportId,
  openQuantity,
  bestBid,
  onDone,
}: {
  reportId: string;
  openQuantity: string;
  bestBid: string | null;
  onDone: (r: TradeResult) => void;
}) {
  const online = useOnline();
  const [quantity, setQuantity] = useState('');
  const [limitPrice, setLimitPrice] = useState(bestBid ?? '');
  const [reason, setReason] = useState('USER_ACTION');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const idem = useRef<{ key: string; for: string } | null>(null);
  const valid = isDecimalInput(limitPrice) && (!quantity || isDecimalInput(quantity));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const k = JSON.stringify([quantity, limitPrice, reason, note]);
    if (!idem.current || idem.current.for !== k)
      idem.current = { key: newIdempotencyKey(), for: k };
    try {
      const r = await api<TradeResult>(`/paper/reports/${reportId}/exit`, {
        method: 'POST',
        body: {
          reason,
          quantity: quantity.trim() || null,
          limitPrice: limitPrice.trim(),
          timeInForce: 'IOC',
          idempotencyKey: idem.current.key,
          note: note.trim(),
        },
      });
      onDone(r);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="stack" aria-label="Exit position">
      <ErrorNotice error={error} />
      <div className="grid grid-3">
        <div className="field">
          <label htmlFor={`xq-${reportId}`}>
            Quantity <span className="hint">blank = all {openQuantity}</span>
          </label>
          <input
            id={`xq-${reportId}`}
            inputMode="numeric"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`xp-${reportId}`}>
            Minimum price <span className="hint">least you accept, 0 to 1</span>
          </label>
          <input
            id={`xp-${reportId}`}
            inputMode="decimal"
            value={limitPrice}
            onChange={(e) => setLimitPrice(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`xr-${reportId}`}>Reason</label>
          <select id={`xr-${reportId}`} value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS.map((r) => (
              <option key={r} value={r}>
                {label(r)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`xn-${reportId}`}>Note</label>
        <input
          id={`xn-${reportId}`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={2000}
        />
      </div>
      <div>
        <button className="btn btn-danger" type="submit" disabled={!valid || busy || !online}>
          {busy ? 'Exiting…' : 'Submit paper exit'}
        </button>
        <p className="small muted">
          {valid
            ? 'Fills what current bids allow at your price or better, and cancels the rest.'
            : 'Enter a minimum price to submit.'}
        </p>
      </div>
    </form>
  );
}
