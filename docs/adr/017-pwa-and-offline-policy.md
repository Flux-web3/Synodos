# ADR-017 — Installable PWA with a static-only service worker; no offline trading

**Status:** Proposed · **Traceability:** Build 3 Workstream F · **Detail:** `docs/pwa.md`

## Context
Users want SYNODOS on their home screen and a sensible experience on flaky mobile connections. A service
worker can also leak data:
- between accounts on a shared device;
- after sign-out;
- by serving stale signals as if they were current.
It can also queue actions for later. Paper trades placed from stale data, or replayed after
reconnecting, would violate the report-before-submission and fail-closed invariants.

## Decision
1. **Cache only build-time static assets:**
   - content-hashed `/_next/static/*` (without a query string);
   - icons, the manifest, the offline page and its stylesheet.
2. **Never intercept or cache:**
   - `/api/*`: auth, sessions, CSRF, watchlists, alerts, positions, balances, reports, signals and any
     rights-restricted data;
   - non-GET requests and cross-origin requests;
   - HTML or RSC page responses, because pages embed the signed-in user.
3. **Navigation is network-first.** Only a network failure shows the static offline page, which contains
   no account data. There is an inline fallback if that page is missing from the cache.
4. **No background sync, no request queueing, no replay.**
   - Offline, the UI disables paper entry and exit, and labels on-screen signals and detail pages as
     not current.
   - `api()` refuses paper mutations before any request exists (`lib/offlineGuard.ts`).
5. **Cache hygiene.**
   - The cache name is versioned (`synodos-static-vN`); activation deletes other versions.
   - Sign-in and sign-out delete every Cache Storage entry, then the worker restores only its static,
     user-independent set.
6. **Delivery.**
   - CSP adds `worker-src 'self'` and `manifest-src 'self'` (`'strict-dynamic'` disables `'self'` for
     scripts).
   - PWA files are public paths but remain behind the staging gate.
   - `sw.js` is served `no-cache`.
7. **Alerts.** Browser notifications only, after the user grants permission, while the app is open. No
   push service, email or SMS (those channels still need owner approval).

## Consequences
- Offline, the app shows only the offline page or data already on screen, clearly labelled. There is no
  offline browsing of signals. This is the intended trade-off.
- A future push channel would need a push service, i.e. a new vendor and approval.
- Evidence: `apps/web/e2e/build3.spec.ts` journeys 10–16; mutations W1–W3 and W2b
  (`docs/multi-market-platform.md` §9).
