'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, REASON_TEXT } from '@/lib/api';
import type { ExecutionModels } from '@/lib/types';

export function PaperBadge() {
  return (
    <span className="badge badge-paper" title="Simulated execution. No real money is used.">
      PAPER / SIMULATED
    </span>
  );
}

export function SyntheticDataNotice({ text }: { text?: string }) {
  return (
    <div className="notice notice-warn" role="note">
      <strong>Simulated market data.</strong>{' '}
      {text ??
        'All markets shown come from the SYNODOS mock adapter and describe fictional events. No venue integration is approved yet, so this is not real market data.'}
    </div>
  );
}

/** Shown wherever results of an older simulator version are part of what is on the page. */
export function ExecutionModelsNotice({
  m,
  children,
}: {
  m?: ExecutionModels;
  children?: ReactNode;
}) {
  if (!m?.note) return null;
  return (
    <div className="notice notice-warn" role="note" data-testid="execution-models">
      <strong>Not directly comparable.</strong> {m.note} {children}
    </div>
  );
}

const STATUS_TONE: Record<string, string> = {
  OPEN: 'badge-info',
  CLOSING: 'badge-info',
  CLOSED: 'badge-neutral',
  SETTLED: 'badge-neutral',
  PENDING_EXECUTION: 'badge-info',
  RESOLUTION_REVIEW: 'badge-warn',
  UNFILLED: 'badge-neutral',
  CANCELLED: 'badge-neutral',
  FAILED: 'badge-bad',
  RECONCILIATION_REQUIRED: 'badge-bad',
  ALLOW: 'badge-ok',
  REJECT: 'badge-bad',
  REJECTED_CANDIDATE: 'badge-bad',
  REVIEW_REQUIRED: 'badge-bad',
  DENY: 'badge-bad',
  VERIFIED: 'badge-ok',
  MISMATCH: 'badge-bad',
  HALTED: 'badge-bad',
  RESOLVED: 'badge-neutral',
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`badge ${STATUS_TONE[status] ?? 'badge-neutral'}`}>
      {status.replaceAll('_', ' ')}
    </span>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="muted" role="status" aria-live="polite">
      {label}
    </p>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="muted">{children}</p>;
}

interface Check {
  code: string;
  passed: boolean;
  detail: string;
}

function reasonCodesOf(details: unknown): string[] {
  if (details && typeof details === 'object' && 'reasonCodes' in details) {
    const rc = (details as { reasonCodes: unknown }).reasonCodes;
    return Array.isArray(rc) ? rc.map(String) : [];
  }
  return [];
}

export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  const codes = e ? reasonCodesOf(e.details) : [];
  const decisionId =
    e?.code === 'RISK_REJECTED' && e.details && typeof e.details === 'object'
      ? (e.details as { decisionId?: string }).decisionId
      : undefined;
  const fields =
    e?.code === 'VALIDATION_FAILED' && Array.isArray(e.details)
      ? (e.details as { path: string; message: string }[])
      : [];
  return (
    <div className="notice notice-error" role="alert">
      <strong>{e?.message ?? 'Something went wrong.'}</strong>
      {codes.length > 0 && (
        <ul>
          {codes.map((c) => (
            <li key={c}>
              {REASON_TEXT[c] ?? c} <span className="mono">({c})</span>
            </li>
          ))}
        </ul>
      )}
      {decisionId && (
        <p>
          <Link href={`/decisions/${decisionId}`}>See every check and input of this decision</Link>
        </p>
      )}
      {fields.length > 0 && (
        <ul>
          {fields.map((f) => (
            <li key={f.path}>
              <span className="mono">{f.path || 'request'}</span>: {f.message}
            </li>
          ))}
        </ul>
      )}
      {e?.body?.error.requestId && <div className="small">Reference: {e.body.error.requestId}</div>}
    </div>
  );
}

export function RiskChecks({ checks }: { checks: Check[] }) {
  return (
    <TableScroll label="Risk checks">
      <table>
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">Result</th>
            <th scope="col">Detail</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => (
            <tr key={c.code}>
              <td>{REASON_TEXT[c.code] ? <span title={c.code}>{c.code}</span> : c.code}</td>
              <td>
                {c.passed ? (
                  <span className="badge badge-ok">PASS</span>
                ) : (
                  <span className="badge badge-bad">FAIL</span>
                )}
              </td>
              <td className="small">
                {c.detail}
                {!c.passed && REASON_TEXT[c.code] && <div>{REASON_TEXT[c.code]}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

export function KV({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v]) => (
        <div key={k} className="sr-contents">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Kpi({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: string;
  tone?: string;
  hint?: string;
}) {
  return (
    <div className="card">
      <div className="kpi-label">{label}</div>
      <div className={`kpi-value ${tone ?? ''}`}>{value}</div>
      {hint && <div className="small muted">{hint}</div>}
    </div>
  );
}

/**
 * Horizontally scrollable table container. When its content overflows it becomes a labelled, focusable
 * region so keyboard users can scroll it (WCAG 2.1.1; axe `scrollable-region-focusable`). When it does not
 * overflow it adds no tab stop.
 */
export function TableScroll({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOverflows(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => ro?.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="table-wrap"
      role="region"
      aria-label={`${label} (table)`}
      tabIndex={overflows ? 0 : undefined}
    >
      {children}
    </div>
  );
}
