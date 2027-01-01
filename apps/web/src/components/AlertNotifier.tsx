'use client';

import { useEffect, useRef } from 'react';
import { ApiError, api } from '@/lib/api';
import { safeAlertLink } from '@/lib/intel';
import { readNotificationPermission } from '@/lib/notificationPermission';

interface InboxAlert {
  id: string;
  title: string;
  body: string;
  status: 'DELIVERED' | 'QUIET';
  browser_status: string;
  link_path: string;
}

/**
 * What THIS page knows about one alert (in memory only; nothing is persisted in the browser). The server's
 * `browser_status` stays authoritative across tabs and devices; this state only decides whether this page
 * may ask the server for the single attempt, and guarantees it calls the Notification API at most once.
 */
type Local =
  | { k: 'baseline' } // already present when the page loaded: never notified by this page
  | { k: 'claiming' } // claim request in flight: no second request from this page
  | { k: 'retry'; at: number; failures: number } // transient failure, outcome not confirmed: retry later
  | { k: 'decided'; status: string } // server said invoke: false (claimed elsewhere or terminal), or 4xx
  | { k: 'invoked'; reported: boolean }; // this page held the attempt and called the API: never again

/** Minimum retry interval is the 30 s poll; doubles per failure up to 2 minutes. */
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 120_000;
const retryDelay = (failures: number) =>
  Math.min(RETRY_MIN_MS * 2 ** Math.max(0, failures - 1), RETRY_MAX_MS);

/** Network failures, 5xx, 408 and 429 may succeed later; other 4xx will not. */
function transient(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true; // fetch rejected: transport failure
  return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
}

/**
 * Browser channel for in-app alerts while SYNODOS is open (any page). For each alert that arrives after the
 * page loaded, the client reads the permission NOW and asks the server to claim the one attempt (the server
 * re-checks expiry, opt-out, quiet hours, supersession and current rights, and lets exactly one tab or
 * device win). Only the winner calls the Notification API, then reports API_INVOKED or FAILED.
 *
 * A claim request that fails is ambiguous (the server may or may not have committed), so it is retried
 * through the same idempotent claim endpoint no sooner than 30 s later: if the server had committed, it
 * answers invoke: false with ATTEMPTING and this page does nothing. The page records that it holds the
 * attempt BEFORE calling the Notification API, so neither a retry nor a failed outcome report can ever lead
 * to a second call. Never prompts, never persists, never queues, and is not Web Push.
 */
export function AlertNotifier({ onUnread }: { onUnread?: (count: number) => void }) {
  const report = useRef(onUnread);
  report.current = onUnread;
  const known = useRef<Map<string, Local> | null>(null);
  useEffect(() => {
    let disposed = false;

    async function attempt(a: InboxAlert, failures: number) {
      const map = known.current!;
      map.set(a.id, { k: 'claiming' });
      let claim: { invoke: boolean; status: string };
      try {
        const permission = readNotificationPermission(); // read for THIS attempt, never cached
        claim = await api(`/alerts/${a.id}/browser-attempt`, {
          method: 'POST',
          body: { permission },
        });
      } catch (err) {
        if (transient(err)) {
          const next = failures + 1;
          map.set(a.id, { k: 'retry', at: Date.now() + retryDelay(next), failures: next });
        } else {
          map.set(a.id, { k: 'decided', status: 'CLIENT_ERROR' });
        }
        return;
      }
      if (!claim.invoke) {
        // Claimed by another tab or device, already ATTEMPTING (outcome unknown), or terminal: do nothing.
        map.set(a.id, { k: 'decided', status: claim.status });
        return;
      }
      // This page now holds the only attempt. Record it before the API call so nothing can repeat it.
      map.set(a.id, { k: 'invoked', reported: false });
      let outcome: 'API_INVOKED' | 'FAILED';
      try {
        if (readNotificationPermission() !== 'granted') throw new Error('permission changed');
        const n = new Notification(a.title, { body: a.body, tag: a.id });
        n.onclick = () => window.location.assign(safeAlertLink(a.link_path));
        outcome = 'API_INVOKED';
      } catch {
        outcome = 'FAILED';
      }
      try {
        await api(`/alerts/${a.id}/browser-status`, { method: 'POST', body: { status: outcome } });
        map.set(a.id, { k: 'invoked', reported: true });
      } catch {
        // The server keeps ATTEMPTING ("outcome unknown"); the API is never called again for this alert.
      }
    }

    async function check() {
      if (disposed) return;
      let page: { items: InboxAlert[]; unreadCount?: number };
      try {
        page = await api<{ items: InboxAlert[]; unreadCount?: number }>(
          '/alerts?limit=20&unread=true',
        );
      } catch {
        return; // offline or signed out: nothing is queued; the next check starts from the server state
      }
      // The header badge reuses this poll, so it costs no extra request.
      if (typeof page.unreadCount === 'number') report.current?.(page.unreadCount);
      if (known.current === null) {
        // Alerts that existed before this page opened are not re-notified.
        known.current = new Map(page.items.map((a) => [a.id, { k: 'baseline' } as Local]));
        return;
      }
      const map = known.current;
      for (const a of page.items) {
        if (disposed) return;
        const st = map.get(a.id);
        if (!st) {
          if (a.status !== 'DELIVERED' || a.browser_status !== 'NOT_ATTEMPTED') {
            map.set(a.id, { k: 'decided', status: a.browser_status });
            continue;
          }
          await attempt(a, 0);
        } else if (st.k === 'retry' && Date.now() >= st.at) {
          await attempt(a, st.failures); // the server decides again: grant, ATTEMPTING or terminal
        }
      }
      window.dispatchEvent(new Event('synodos:alerts-updated'));
    }

    void check();
    const timer = setInterval(() => void check(), 30_000);
    const onEvent = () => void check();
    const onVisible = () => document.visibilityState === 'visible' && void check();
    window.addEventListener('synodos:check-alerts', onEvent);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener('synodos:check-alerts', onEvent);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return null;
}
