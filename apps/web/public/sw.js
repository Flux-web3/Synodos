/* SYNODOS service worker — deliberately conservative (see docs/pwa.md).
 *
 * Cached (cache-first): build-time static assets only — content-hashed /_next/static/*, the icons, the
 *   manifest and the offline page. None of these contain user data.
 * Never cached or intercepted: /api/* (auth, sessions, CSRF, watchlists, alerts, positions, balances,
 *   reports, signals — every private or rights-restricted response), any non-GET request, any
 *   cross-origin request, and HTML/RSC page responses (pages embed the signed-in user).
 * Navigations go to the network; only when the network fails is the static offline page shown.
 * Nothing is ever queued for later: there is no background sync and no replay of requests.
 */
const VERSION = 'synodos-static-v2';
const PRECACHE = [
  '/offline.html',
  '/offline.css',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const precache = () => caches.open(VERSION).then((c) => c.addAll(PRECACHE));

/** The precached offline page, or a minimal inline one if the cache was cleared meanwhile. */
async function offlineResponse() {
  const hit = await caches.match('/offline.html');
  if (hit) return hit;
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
      '<title>Offline · SYNODOS</title><main data-testid="offline-page"><h1>You are offline</h1>' +
      '<p>SYNODOS needs a connection. Signals, alerts and positions are not stored on this device, and no ' +
      'paper action was saved, queued or will be sent later.</p></main>',
    {
      status: 503,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    },
  );
}

function isStaticAsset(url) {
  return (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    PRECACHE.includes(url.pathname)
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return; // network only, untouched
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(offlineResponse));
    return;
  }
  if (!isStaticAsset(url) || url.search) return;
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.type === 'basic' && !res.headers.has('set-cookie'))
        cache.put(req, res.clone());
      return res;
    }),
  );
});

// Sign-out (or an account switch) clears every cache, then restores only the user-independent static
// set so the offline page keeps working.
self.addEventListener('message', (event) => {
  if (event.origin && event.origin !== self.location.origin) return;
  if (event.data && event.data.type === 'LOGOUT')
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        .then(precache)
        .catch(() => undefined),
    );
});
