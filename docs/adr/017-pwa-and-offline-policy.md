# ADR-017 — Installable PWA with a static-only service worker; no offline trading

**Status:** Proposed · **Traceability:** Build 3 Workstream F, Build 4 Workstream A · **Detail:** `docs/pwa.md`

> **Build 4 amendment (25 Nov 2026).** DEC-016 keeps PWA installation/offline outside the current MVP and
> no founder approval to change that is on record. The implementation is therefore isolated, not removed:
> - `PWA_ENABLED=true` activates it; any other value (the default) leaves it off.
> - Off means: no manifest link, no worker registration, `/sw.js`, `/manifest.webmanifest`, `/offline.html`
>   and `/offline.css` return 404, the install section is hidden, and a kill switch unregisters any worker
>   left by an earlier build and deletes `synodos-*` caches.
> - The offline banner and the refusal of offline paper actions stay on in both modes.
> - Activation in any release requires a founder decision recorded against DEC-016 (Notion 14).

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
