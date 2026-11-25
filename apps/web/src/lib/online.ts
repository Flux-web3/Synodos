'use client';

import { useSyncExternalStore } from 'react';

// Connectivity as the browser reports it. Used to disable paper actions and to label data as not
// current while offline. Never used to queue work for later: nothing is retried or replayed on reconnect.
function subscribe(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}
export const isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine);
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, isOnline, () => true);
}

export { isPaperAction } from './offlineGuard';
