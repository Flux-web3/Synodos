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

/**
 * Kill switch (PWA not activated): unregister any service worker an earlier activated build installed and
 * delete its caches, so a deactivated deployment cannot keep serving an old worker or its static cache.
 */
export async function retireServiceWorkers(): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('synodos-')).map((k) => caches.delete(k)));
    }
  } catch {
    // Best effort; no private data is ever cached.
  }
}
