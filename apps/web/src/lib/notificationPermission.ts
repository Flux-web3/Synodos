'use client';

import { useCallback, useEffect, useState } from 'react';

// Browser notification permission as the browser reports it NOW. Browsers differ in how (and whether) they
// announce changes made in their settings, so the state is refreshed on every signal that might follow a
// change (Permissions API `change` where supported, tab visibility, focus, back/forward restoration) and is
// always re-read immediately before any notification is displayed. Nothing here ever prompts the user:
// requesting permission happens only from an explicit button.

export type NotificationPermissionState = 'default' | 'granted' | 'denied' | 'unsupported';

export function readNotificationPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || typeof window.Notification === 'undefined')
    return 'unsupported';
  const p = window.Notification.permission;
  return p === 'granted' || p === 'denied' ? p : 'default';
}

export function useNotificationPermission(): {
  permission: NotificationPermissionState;
  refresh: () => void;
} {
  const [permission, setPermission] = useState<NotificationPermissionState>('default');
  const refresh = useCallback(() => setPermission(readNotificationPermission()), []);
  useEffect(() => {
    refresh();
    let status: PermissionStatus | null = null;
    let cancelled = false;
    // Permissions API change events: supported by some browsers for notifications, not all.
    navigator.permissions
      ?.query({ name: 'notifications' as PermissionName })
      .then((s) => {
        if (cancelled) return;
        status = s;
        s.addEventListener('change', refresh);
      })
      .catch(() => undefined);
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      cancelled = true;
      status?.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [refresh]);
  return { permission, refresh };
}

/** Plain-language browser outcome for an alert (never claims the user saw a notification). */
export const BROWSER_STATUS_TEXT: Record<string, string> = {
  NOT_ATTEMPTED: 'not attempted in a browser',
  ATTEMPTING: 'browser attempt in progress (outcome unknown)',
  API_INVOKED: 'browser notification requested (display not confirmed)',
  PERMISSION_DENIED: 'browser notifications blocked on that device',
  PERMISSION_NOT_GRANTED: 'browser notifications not allowed on that device',
  UNSUPPORTED: 'browser notifications not supported on that device',
  FAILED: 'browser notification failed',
  SKIPPED_EXPIRED: 'not shown: expired before display',
  SKIPPED_QUIET: 'not shown: quiet hours',
  SKIPPED_OPTED_OUT: 'not shown: alerts turned off',
  SKIPPED_RIGHTS: 'not shown: data rights do not currently allow it',
  SKIPPED_SUPERSEDED: 'not shown: the signal changed since',
};
