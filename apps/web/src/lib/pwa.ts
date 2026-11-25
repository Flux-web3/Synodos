'use client';

// Service worker registration and client cache hygiene (see public/sw.js and docs/pwa.md).

export async function registerServiceWorker(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !window.isSecureContext)
    return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    // The app works fully without it (no offline page, no install).
  }
}

/**
 * Remove every Cache Storage entry this origin holds and ask the worker to do the same. Called on sign-out
 * and on sign-in so one account never sees anything left by another on a shared device. The worker never
 * caches private data, so this is defence in depth.
 */
export async function clearClientCaches(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    // Then let the worker clear anything it still holds and restore its static, user-independent set.
    navigator.serviceWorker?.controller?.postMessage({ type: 'LOGOUT' });
  } catch {
    // Best effort; nothing private is cached in the first place.
  }
}
