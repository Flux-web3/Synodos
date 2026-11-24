'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { EmptyState, ErrorNotice, Loading } from '@/components/ui';
import { Tag } from '@/components/Signals';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useApi } from '@/lib/useApi';

interface Prefs {
  enabled: boolean;
  entryTriggered: boolean;
  exitTriggered: boolean;
  invalidated: boolean;
  expired: boolean;
  browserPermission: 'default' | 'granted' | 'denied';
}
interface Alert {
  id: string;
  signal_id: string;
  kind: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
}

const KINDS: [keyof Prefs, string][] = [
  ['entryTriggered', 'Entry conditions met'],
  ['exitTriggered', 'Exit conditions met'],
  ['invalidated', 'Signal invalidated'],
  ['expired', 'Signal expired'],
];

function browserPermission(): Prefs['browserPermission'] {
  return typeof Notification === 'undefined' ? 'denied' : Notification.permission;
}

export default function AlertsPage() {
  const prefs = useApi<Prefs>('/alerts/preferences');
  const inbox = useApi<{ unreadCount: number; items: Alert[] }>('/alerts');
  const [draft, setDraft] = useState<Prefs | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const seen = useRef<Set<string> | null>(null);
  const p = draft ?? prefs.data;

  // Poll the in-app inbox; raise a browser notification only if the user granted permission.
  const { reload } = inbox;
  useEffect(() => {
    const id = setInterval(reload, 30_000);
    return () => clearInterval(id);
  }, [reload]);
  useEffect(() => {
    if (!inbox.data) return;
    const ids = new Set(inbox.data.items.map((a) => a.id));
    if (seen.current && p?.enabled && browserPermission() === 'granted') {
      for (const a of inbox.data.items)
        if (!seen.current.has(a.id) && !a.read_at)
          new Notification(a.title, { body: a.body, tag: a.id });
    }
    seen.current = ids;
  }, [inbox.data, p?.enabled]);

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

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Alerts</h1>
          <p className="muted">
            Opt-in alerts for propositions on your watchlist. Delivered in this inbox; browser
            notifications only if you allow them. No email or SMS alerts exist in this release.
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
            <p className="small">
              Browser notifications: <strong>{p.browserPermission}</strong>{' '}
              {p.browserPermission !== 'granted' && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={askBrowser}
                  disabled={!p.enabled}
                >
                  Allow browser notifications
                </button>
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
        <h2 id="inbox-h">Inbox {inbox.data ? `(${inbox.data.unreadCount} unread)` : ''}</h2>
        <ErrorNotice error={inbox.error} />
        {inbox.loading && !inbox.data ? (
          <Loading />
        ) : inbox.data?.items.length ? (
          <ul className="alert-list">
            {inbox.data.items.map((a) => (
              <li key={a.id} className={a.read_at ? 'muted' : ''} data-testid="alert-item">
                <div className="row">
                  <Tag value={a.kind} />
                  <Link href={`/signals/${a.signal_id}`}>{a.title}</Link>
                </div>
                <div className="small">{a.body}</div>
                <div className="small muted">
                  {dateTime(a.created_at)}{' '}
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
      </section>
    </>
  );
}
