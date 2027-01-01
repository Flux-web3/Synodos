'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState, ErrorNotice, Loading } from '@/components/ui';
import { ListFailure, PagedList } from '@/components/Paging';
import { Tag } from '@/components/Signals';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { safeAlertLink } from '@/lib/intel';
import { BROWSER_STATUS_TEXT, useNotificationPermission } from '@/lib/notificationPermission';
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

const PERMISSION_TEXT: Record<string, string> = {
  unsupported: 'not supported',
  default: 'not allowed yet',
  granted: 'allowed',
  denied: 'blocked',
};

const toHHMM = (m: number | null) =>
  m === null
    ? ''
    : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromHHMM = (s: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export default function AlertsPage() {
  const prefs = useApi<Prefs>('/alerts/preferences');
  const inbox = usePaged<Alert>('/alerts?limit=20', (a) => a.id);
  const [draft, setDraft] = useState<Prefs | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [readError, setReadError] = useState<unknown>(null);
  const p = draft ?? prefs.data;
  const { permission: perm, refresh: refreshPermission } = useNotificationPermission();

  // Poll the in-app inbox (first page) every 30 s, and refresh when the app-wide notifier reports.
  const { reload } = inbox;
  useEffect(() => {
    const id = setInterval(reload, 30_000);
    window.addEventListener('synodos:alerts-updated', reload);
    return () => {
      clearInterval(id);
      window.removeEventListener('synodos:alerts-updated', reload);
    };
  }, [reload]);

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
  // The only place a permission prompt can appear: an explicit click.
  async function askBrowser() {
    if (typeof Notification === 'undefined' || !p) return;
    const r = await Notification.requestPermission();
    refreshPermission();
    await save({ ...p, browserPermission: r === 'granted' || r === 'denied' ? r : 'default' });
  }
  async function markRead(id: string) {
    setReadError(null);
    try {
      await api(`/alerts/${id}/read`, { method: 'POST', body: {} });
      inbox.reload();
    } catch (e) {
      setReadError(e);
    }
  }
  const quiet = p && p.quietStartMinute !== null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Alerts</h1>
          <p className="muted">
            Changes on events you watch. Off until you turn them on. Delivered here and, if you
            allow it, as browser notifications while SYNODOS is open. There are no email, SMS or
            push alerts, and an alert never places a trade.
          </p>
        </div>
      </div>
      <div className="split">
        <section className="card" aria-labelledby="inbox-h">
          <h2 id="inbox-h">
            Inbox{' '}
            {typeof inbox.meta.unreadCount === 'number' ? `(${inbox.meta.unreadCount} unread)` : ''}
          </h2>
          {readError !== null && (
            <>
              <p>The alert could not be marked as read.</p>
              <ErrorNotice error={readError} />
            </>
          )}
          <PagedList
            list={inbox}
            what="alerts"
            label="Alert inbox"
            rows={3}
            empty={
              <EmptyState>
                No alerts yet. <Link href="/discover">Watch an event</Link> and enable alerts to
                receive them.
              </EmptyState>
            }
          >
            {(items, outdated) => (
              <ul className={`alert-list${outdated ? ' not-current' : ''}`}>
                {items.map((a) => (
                  <li
                    key={a.id}
                    className={a.read_at ? 'muted' : undefined}
                    data-testid="alert-item"
                  >
                    <div className="row wrap">
                      <Tag value={a.kind} />
                      {a.status === 'QUIET' && (
                        <span className="badge badge-neutral">Quiet hours</span>
                      )}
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
                      {dateTime(a.created_at)} · signal version {a.version}
                      {a.browser_status !== 'NOT_ATTEMPTED' && (
                        <span data-testid="alert-browser-status" data-status={a.browser_status}>
                          {' · '}
                          {BROWSER_STATUS_TEXT[a.browser_status] ?? a.browser_status}
                        </span>
                      )}{' '}
                      {!a.read_at && (
                        <button type="button" className="btn-link" onClick={() => markRead(a.id)}>
                          Mark read
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </PagedList>
        </section>
        <section className="card" aria-labelledby="prefs-h">
          <h2 id="prefs-h">Preferences</h2>
          {!p && prefs.error ? (
            <ListFailure error={prefs.error} loading={prefs.loading} onRetry={prefs.reload}>
              Your alert preferences could not be loaded. They were not changed.
            </ListFailure>
          ) : !p ? (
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
                        onChange={(e) =>
                          setDraft({ ...p, quietEndMinute: fromHHMM(e.target.value) })
                        }
                        data-testid="quiet-end"
                      />
                    </label>
                  </div>
                )}
              </fieldset>
              <p
                className="small"
                data-testid="browser-permission"
                data-permission={perm}
                role="status"
                aria-live="polite"
              >
                Browser notifications on this device:{' '}
                <strong>{PERMISSION_TEXT[perm] ?? perm}</strong>.{' '}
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
                {perm === 'default' && !p.enabled && (
                  <span className="muted"> Enable alerts first.</span>
                )}
                {perm === 'denied' && (
                  <span className="muted">
                    Change this in your browser settings; alerts still arrive in this inbox.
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
          <ErrorNotice error={error} />
        </section>
      </div>
    </>
  );
}
