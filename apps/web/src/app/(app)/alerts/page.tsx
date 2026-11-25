'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { EmptyState, ErrorNotice, Loading } from '@/components/ui';
import { LoadMore, SkeletonList } from '@/components/Paging';
import { Tag } from '@/components/Signals';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { safeAlertLink } from '@/lib/intel';
import { useApi } from '@/lib/useApi';
import { usePaged } from '@/lib/usePaged';

interface Prefs {
  enabled: boolean;
  entryTriggered: boolean;
  exitTriggered: boolean;
  invalidated: boolean;
  expired: boolean;
  browserPermission: 'default' | 'granted' | 'denied';
  quietStartMinute: number | null;
  quietEndMinute: number | null;
}
interface Alert {
  id: string;
  signal_id: string;
  version: number;
  kind: string;
  title: string;
  body: string;
  created_at: string;
  expires_at: string;
  read_at: string | null;
  status: 'DELIVERED' | 'QUIET';
  browser_status: string;
  link_path: string;
  expired: boolean;
  superseded: boolean;
}

const KINDS: [keyof Prefs, string][] = [
  ['entryTriggered', 'Entry conditions met'],
  ['exitTriggered', 'Exit conditions met'],
  ['invalidated', 'Signal invalidated'],
  ['expired', 'Signal expired'],
];

const toHHMM = (m: number | null) =>
  m === null
    ? ''
    : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromHHMM = (s: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
function browserPermission(): Prefs['browserPermission'] | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

export default function AlertsPage() {
  const prefs = useApi<Prefs>('/alerts/preferences');
  const inbox = usePaged<Alert>('/alerts?limit=20', (a) => a.id);
  const [draft, setDraft] = useState<Prefs | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const baseline = useRef<Set<string> | null>(null);
  const p = draft ?? prefs.data;

  // Poll the in-app inbox (first page) every 30 s.
  const { reload } = inbox;
  useEffect(() => {
    const id = setInterval(reload, 30_000);
    return () => clearInterval(id);
  }, [reload]);

  // Browser channel: alerts that arrive while this page is open are shown as a notification only if
  // the user granted permission, never once expired, and the outcome is reported. Informational only.
  useEffect(() => {
    if (!p || inbox.loading) return;
    if (baseline.current === null) {
      baseline.current = new Set(inbox.items.map((a) => a.id)); // existing alerts are not re-notified
      return;
    }
    const fresh = inbox.items.filter((a) => !baseline.current!.has(a.id));
    for (const a of fresh) baseline.current.add(a.id);
    if (!p.enabled) return;
    for (const a of fresh) {
      if (a.read_at || a.status !== 'DELIVERED' || a.browser_status !== 'NOT_ATTEMPTED') continue;
      const perm = browserPermission();
      let status: string;
      if (a.expired) status = 'SKIPPED_EXPIRED';
      else if (perm === 'unsupported') status = 'UNSUPPORTED';
      else if (perm !== 'granted') status = 'PERMISSION_DENIED';
      else {
        try {
          const n = new Notification(a.title, { body: a.body, tag: a.id });
          n.onclick = () => window.location.assign(safeAlertLink(a.link_path));
          status = 'SHOWN';
        } catch {
          status = 'FAILED';
        }
      }
      void api(`/alerts/${a.id}/browser-status`, { method: 'POST', body: { status } }).catch(
        () => undefined,
      );
    }
  }, [inbox.items, inbox.loading, p]);

  async function save(next: Prefs) {
    setError(null);
    setSaved(false);
    try {
      setDraft(await api<Prefs>('/alerts/preferences', { method: 'PUT', body: next }));
      setSaved(true);
    } catch (e) {
      setError(e);
    }
  }
  async function askBrowser() {
    if (typeof Notification === 'undefined' || !p) return;
    const r = await Notification.requestPermission();
    await save({ ...p, browserPermission: r });
  }
  async function markRead(id: string) {
    await api(`/alerts/${id}/read`, { method: 'POST', body: {} });
    inbox.reload();
  }
  const perm = typeof window === 'undefined' ? 'default' : browserPermission();
  const quiet = p && p.quietStartMinute !== null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Alerts</h1>
          <p className="muted">
            Opt-in, informational alerts for propositions on your watchlist. Delivered in this
            inbox; browser notifications only if you allow them. No email, SMS or push alerts exist
            in this release, and an alert never places or changes a paper trade.
          </p>
        </div>
      </div>
      <section className="card" aria-labelledby="prefs-h">
        <h2 id="prefs-h">Preferences</h2>
        {!p ? (
          <Loading />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save(p);
            }}
          >
            <label className="row">
              <input
                type="checkbox"
                checked={p.enabled}
                onChange={(e) => setDraft({ ...p, enabled: e.target.checked })}
                data-testid="alerts-enabled"
              />
              Enable alerts (off by default)
            </label>
            <fieldset disabled={!p.enabled}>
              <legend className="small muted">Alert me when</legend>
              {KINDS.map(([k, label]) => (
                <label key={k} className="row">
                  <input
                    type="checkbox"
                    checked={Boolean(p[k])}
                    onChange={(e) => setDraft({ ...p, [k]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <fieldset disabled={!p.enabled} data-testid="quiet-hours">
              <legend className="small muted">Quiet hours (your time zone, from Settings)</legend>
              <label className="row">
                <input
                  type="checkbox"
                  checked={Boolean(quiet)}
                  onChange={(e) =>
                    setDraft({
                      ...p,
                      quietStartMinute: e.target.checked ? 22 * 60 : null,
                      quietEndMinute: e.target.checked ? 7 * 60 : null,
                    })
                  }
                  data-testid="quiet-enabled"
                />
                Hold alerts quietly during these hours (they stay in the inbox, marked quiet; no
                browser notification)
              </label>
              {quiet && (
                <div className="row">
                  <label className="small">
                    From{' '}
                    <input
                      type="time"
                      value={toHHMM(p.quietStartMinute)}
                      onChange={(e) =>
                        setDraft({ ...p, quietStartMinute: fromHHMM(e.target.value) })
                      }
                      data-testid="quiet-start"
                    />
                  </label>
                  <label className="small">
                    To{' '}
                    <input
                      type="time"
                      value={toHHMM(p.quietEndMinute)}
                      onChange={(e) => setDraft({ ...p, quietEndMinute: fromHHMM(e.target.value) })}
                      data-testid="quiet-end"
                    />
                  </label>
                </div>
              )}
            </fieldset>
            <p className="small" data-testid="browser-permission">
              Browser notifications on this device:{' '}
              <strong>{perm === 'unsupported' ? 'not supported' : perm}</strong>{' '}
              {perm === 'default' && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={askBrowser}
                  disabled={!p.enabled}
                >
                  Allow browser notifications
                </button>
              )}
              {perm === 'denied' && (
                <span className="muted">
                  — blocked in your browser settings; alerts still arrive in this inbox.
                </span>
              )}
            </p>
            <button type="submit" className="btn">
              Save preferences
            </button>
            {saved && (
              <span className="small muted" role="status">
                {' '}
                Saved.
              </span>
            )}
          </form>
        )}
        <ErrorNotice error={error ?? prefs.error} />
      </section>
      <section className="card" aria-labelledby="inbox-h">
        <h2 id="inbox-h">
          Inbox{' '}
          {typeof inbox.meta.unreadCount === 'number' ? `(${inbox.meta.unreadCount} unread)` : ''}
        </h2>
        <ErrorNotice error={inbox.error} />
        {inbox.loading && inbox.items.length === 0 ? (
          <SkeletonList rows={3} label="Loading alerts" />
        ) : inbox.items.length ? (
          <ul className="alert-list">
            {inbox.items.map((a) => (
              <li key={a.id} className={a.read_at ? 'muted' : ''} data-testid="alert-item">
                <div className="row wrap">
                  <Tag value={a.kind} />
                  {a.status === 'QUIET' && <span className="badge badge-neutral">Quiet hours</span>}
                  {a.expired && (
                    <span className="badge badge-warn" data-testid="alert-expired">
                      Expired
                    </span>
                  )}
                  {a.superseded && (
                    <span className="badge badge-warn" data-testid="alert-superseded">
                      Signal changed since
                    </span>
                  )}
                  <Link href={safeAlertLink(a.link_path)}>{a.title}</Link>
                </div>
                <div className="small">{a.body}</div>
                <div className="small muted">
                  {dateTime(a.created_at)} · version {a.version}
                  {a.browser_status !== 'NOT_ATTEMPTED' &&
                    ` · browser: ${a.browser_status.replaceAll('_', ' ').toLowerCase()}`}{' '}
                  {!a.read_at && (
                    <button type="button" className="btn-link" onClick={() => markRead(a.id)}>
                      Mark read
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState>
            No alerts yet. Watch a proposition and enable alerts to receive them.
          </EmptyState>
        )}
        {inbox.items.length > 0 && (
          <LoadMore
            hasMore={inbox.hasMore}
            loading={inbox.loading}
            onMore={inbox.loadMore}
            count={inbox.items.length}
          />
        )}
      </section>
    </>
  );
}
