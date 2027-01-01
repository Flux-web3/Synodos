'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, REASON_TEXT } from '@/lib/api';
import type { ExecutionModels } from '@/lib/types';
import { count, label, trimZeros } from '@/lib/labels';

export function PaperBadge() {
  return (
    <span className="badge badge-paper" title="Simulated execution. No real money is used.">
      PAPER / SIMULATED
    </span>
  );
}

export function SyntheticDataNotice({ text }: { text?: string }) {
  return (
    <p className="strip" role="note">
      <strong>Simulated market data.</strong>{' '}
      {text ?? 'Fictional events from the SYNODOS mock adapter, not real market data.'}
    </p>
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
  HALTED: 'badge-warn',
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

/** `unless`: the load error, if any. A list that failed to load is not an empty list. */
export function EmptyState({ children, unless }: { children: ReactNode; unless?: unknown }) {
  if (unless) return null;
  return <p className="empty">{children}</p>;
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

export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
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
      {onRetry && (
        <div className="row retry">
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

/** For a detail page whose record does not exist, or could not be loaded: says which, and offers a way on. */
export function LoadFailure({
  error,
  what,
  back,
  onRetry,
}: {
  error: unknown;
  what: string;
  back: [href: string, name: string];
  onRetry: () => void;
}) {
  const missing = error instanceof ApiError && error.status === 404;
  return (
    <>
      <h1>{missing ? `${what} not found` : what}</h1>
      {missing ? (
        <p className="muted" role="alert">
          The link may be old or mistyped, or this {what.toLowerCase()} is not available to you.
        </p>
      ) : (
        <ErrorNotice error={error} onRetry={onRetry} />
      )}
      <div className="row">
        <Link className="btn btn-secondary" href={back[0]}>
          {back[1]}
        </Link>
      </div>
    </>
  );
}

/** Failed checks are always open. Passed ones collapse unless the page is a record of the decision. */
export function RiskChecks({ checks, full = false }: { checks: Check[]; full?: boolean }) {
  const failed = checks.filter((c) => !c.passed);
  const passed = checks.filter((c) => c.passed);
  if (full) return <CheckTable checks={checks} />;
  return (
    <>
      {failed.length > 0 && <CheckTable checks={failed} />}
      {passed.length > 0 && (
        <details>
          <summary>
            {failed.length === 0
              ? `All ${count(passed.length, 'check')} passed`
              : `${count(passed.length, 'check')} passed`}
          </summary>
          <CheckTable checks={passed} name="Passed risk checks" />
        </details>
      )}
    </>
  );
}

function CheckTable({ checks, name = 'Risk checks' }: { checks: Check[]; name?: string }) {
  return (
    <TableScroll label={name} records>
      <table>
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">Result</th>
            <th scope="col">Recorded values</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => (
            <tr key={c.code}>
              <td className="cell-key">
                <Coded code={c.code} />
              </td>
              <td>
                {c.passed ? (
                  <span className="badge badge-ok">PASS</span>
                ) : (
                  <span className="badge badge-bad">FAIL</span>
                )}
              </td>
              <td className="small cell-wide">
                {!c.passed && REASON_TEXT[c.code] && <div>{REASON_TEXT[c.code]}</div>}
                <span className="muted">{trimZeros(c.detail)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

/** A plain label with the recorded code under it, for audit rows. */
export function Coded({ code }: { code: string }) {
  const text = label(code);
  return (
    <>
      {text}
      {text !== code && <div className="tiny muted mono">{code}</div>}
    </>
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

/** One figure. Place several inside `.figures`, which draws the shared panel. */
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
    <div>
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
 *
 * `records` is for tables read one row at a time: on phones each row becomes a labelled block instead of a
 * squeezed grid. Labels come from the column headers. The table roles are set explicitly because changing
 * `display` on table elements removes their semantics in some browsers.
 */
export function TableScroll({
  label,
  children,
  records = false,
}: {
  label: string;
  children: ReactNode;
  records?: boolean;
}) {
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
  // Every render, because rows arrive after the first one. It writes attributes only, so it cannot loop.
  useEffect(() => {
    const table = records ? ref.current?.querySelector('table') : null;
    if (!table) return;
    table.setAttribute('role', 'table');
    const heads = [...(table.tHead?.rows[0]?.cells ?? [])];
    heads.forEach((h) => h.setAttribute('role', 'columnheader'));
    for (const group of [table.tHead, ...table.tBodies, table.tFoot])
      group?.setAttribute('role', 'rowgroup');
    for (const row of table.rows) {
      row.setAttribute('role', 'row');
      if (row.parentElement === table.tHead) continue;
      [...row.cells].forEach((c, i) => {
        c.setAttribute('role', 'cell');
        c.dataset.label = c.colSpan > 1 ? '' : (heads[i]?.textContent ?? '');
      });
    }
  });
  return (
    <div
      ref={ref}
      className={records ? 'table-wrap records' : 'table-wrap'}
      role="region"
      aria-label={`${label} (table)`}
      tabIndex={overflows ? 0 : undefined}
    >
      {children}
    </div>
  );
}
