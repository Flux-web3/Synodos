// Offline policy for paper actions (dependency-free so it can be unit-tested with node --test).
// A paper action attempted offline is refused before any request exists; it is never queued, stored or
// replayed on reconnect.

/** Paths whose mutations create or change paper positions. */
export function isPaperAction(method: string, path: string): boolean {
  if (method.toUpperCase() === 'GET') return false;
  const p = path.split('?')[0]!;
  return p.startsWith('/paper/') || p.endsWith('/paper-entry') || /\/exit$/.test(p);
}

export const OFFLINE_REFUSAL = {
  code: 'OFFLINE',
  message: 'You are offline. Paper actions are disabled until the connection returns.',
} as const;

/** The refusal to raise for this request, or null when it may be sent. */
export function offlineRefusal(
  method: string,
  path: string,
  online: boolean,
): typeof OFFLINE_REFUSAL | null {
  return !online && isPaperAction(method, path) ? OFFLINE_REFUSAL : null;
}
