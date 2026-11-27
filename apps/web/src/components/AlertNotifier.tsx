'use client';

import { useEffect, useRef } from 'react';
import { api } from '@/lib/api';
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
 * Browser channel for in-app alerts while SYNODOS is open (any page). For each alert that arrives after the
 * app was opened, the client reads the permission NOW, asks the server to claim the attempt (the server
 * re-checks expiry, opt-out, quiet hours, supersession and current rights, and lets exactly one tab win),
 * and only the winner calls the Notification API. It then reports API_INVOKED or FAILED. Never prompts,
 * never retries, never queues, and is not Web Push.
 */
export function AlertNotifier() {
  const seen = useRef<Set<string> | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    let disposed = false;
    async function check() {
      if (busy.current || disposed) return;
      busy.current = true;
      try {
        const page = await api<{ items: InboxAlert[] }>('/alerts?limit=20&unread=true');
        if (seen.current === null) {
          // Alerts that existed before this page opened are not re-notified.
          seen.current = new Set(page.items.map((a) => a.id));
          return;
        }
        for (const a of page.items) {
          if (seen.current.has(a.id)) continue;
          seen.current.add(a.id);
          if (a.status !== 'DELIVERED' || a.browser_status !== 'NOT_ATTEMPTED') continue;
          const permission = readNotificationPermission(); // read immediately before display
          const claim = await api<{ invoke: boolean }>(`/alerts/${a.id}/browser-attempt`, {
            method: 'POST',
            body: { permission },
          });
          if (!claim.invoke) continue;
          let outcome: 'API_INVOKED' | 'FAILED';
          try {
            if (readNotificationPermission() !== 'granted') throw new Error('permission changed');
            const n = new Notification(a.title, { body: a.body, tag: a.id });
            n.onclick = () => window.location.assign(safeAlertLink(a.link_path));
            outcome = 'API_INVOKED';
          } catch {
            outcome = 'FAILED';
          }
          await api(`/alerts/${a.id}/browser-status`, {
            method: 'POST',
            body: { status: outcome },
          });
        }
        window.dispatchEvent(new Event('synodos:alerts-updated'));
      } catch {
        // Offline or signed out: nothing is queued; the next check starts again from the server state.
      } finally {
        busy.current = false;
      }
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
