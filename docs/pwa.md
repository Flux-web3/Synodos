# Installable app (PWA) and offline policy

Decision record: [ADR-017](adr/017-pwa-and-offline-policy.md).

> **Product status (Build 4, 25 Nov 2026):** not part of the current MVP (DEC-016). The capability below is
> implemented and tested but **inactive by default**:
>
> | Layer | State |
> | --- | --- |
> | Implemented capability | Yes — service worker, manifest, offline page, install UI, cache clearing |
> | MVP requirement | No (DEC-016; owner docs PR #6) |
> | Status | Optional / deferred |
> | Activation | `PWA_ENABLED=true`; needs a founder release decision. Default off |
>
> With the flag off: no manifest link, no registration, PWA-only files return 404, the install section is
> hidden, and any previously registered SYNODOS worker is unregistered and its `synodos-*` caches deleted
> (`retireServiceWorkers()`). Offline paper refusal and the offline banner apply in both modes.
> Tests: `staging-gate.spec.ts` (default off, kill switch; mutation MA1 killed); the journeys below run
> with the flag on.
Code:
- `apps/web/public/sw.js`, `manifest.webmanifest`, `offline.html`/`.css`, `icons/`;
- `src/lib/pwa.ts`, `src/lib/online.ts`, `src/lib/offlineGuard.ts`, `src/components/Pwa.tsx`.

## What is cached

| Request | Service worker behaviour |
| --- | --- |
| `/_next/static/*` (content-hashed, no query) | Cache-first (immutable build output, no user data) |
| `/icons/*`, `/manifest.webmanifest`, `/offline.html`, `/offline.css` | Precached at install |
| Page navigations (HTML) | Network; offline page only when the network fails; never cached |
| RSC/data fetches, `/api/*` (auth, sessions, CSRF, watchlist, alerts, positions, balances, reports, signals) | Not intercepted at all |
| Non-GET, cross-origin | Not intercepted |

## Offline behaviour
- **Banner:** "You are offline…" on every app page.
- **Lists and detail pages:** marked *not current*, with the time they were loaded.
- **Paper actions:**
  - entry/exit controls are disabled;
  - `api()` refuses any paper mutation before a request exists;
  - nothing is queued, stored or replayed on reconnect;
  - there is no background sync.
- **Navigation:** goes to the static offline page. It shows no account data and says nothing was saved
  or queued.
- **Load more:** disabled.

## Accounts and devices
- Sign-in and sign-out clear all Cache Storage. The worker then restores only its static set, so the
  offline page keeps working.
- **One exception to "nothing on the device":** an analysis the user chooses to save on `/analyse` is kept in
  `localStorage` (`synodos.analyses.<userId>`), never in Cache Storage and never sent to the server. Sign-out, or
  another account signing in, deletes it.
- No private data is ever cached in the first place. E2E journeys 11, 14 and 15 assert this, and
  mutation W1 proves the check would fail if `/api` were cached.

## Install
- Manifest: standalone display, start URL `/dashboard`, any + maskable icons, theme `#0f172a`.
- Settings → *Install on this device* uses the browser's install prompt where offered and shows
  iOS/desktop instructions otherwise.
- Icons are generated deterministically by `apps/web/scripts/make-icons.mjs` (no dependencies).

## Releasing a new service worker
- Bump `VERSION` in `sw.js` whenever its caching rules change. Activation deletes older caches.
- `sw.js` is served `Cache-Control: no-cache`, so browsers check for updates on each navigation.

## Alerts and notifications
- Browser notifications are shown only:
  - while the app is open;
  - after the user grants permission;
  - for alerts that have not expired.
- Build 4 replaced the outcome model: the server grants one exclusive attempt per alert and records
  API_INVOKED / FAILED / PERMISSION_DENIED / PERMISSION_NOT_GRANTED / UNSUPPORTED / SKIPPED_* — never
  "shown" or "seen" (see [alerts-browser-channel.md](alerts-browser-channel.md)).
- Deep links are limited to `/signals/<uuid>?v=<n>`.
- There is no push service, email or SMS; those channels require owner approval.

## Tests
`apps/web/e2e/build3.spec.ts`:

| Journey | Covers |
| --- | --- |
| 10 | Manifest, icons, `sw.js` headers, CSP |
| 11 | Static-only cache |
| 12 | Offline UI and disabled entry |
| 13 | Offline page |
| 14 | Sign-out clears caches |
| 15 | Two accounts on one device |
| 16 | Phone and tablet layouts |

The `api()` guard is unit-tested in `apps/web/test/offlineGuard.test.mjs`.

**Build 4** adds `apps/web/e2e/pwa-security.spec.ts`, covering:
- sign-in clearing;
- several tabs;
- Back after sign-out;
- worker upgrade with old-cache deletion;
- an interrupted update (500 or reset);
- client-state manipulation: the connectivity race, a DOM-enabled button and a lying `navigator.onLine`,
  with no queue or replay afterwards.

`staging-gate.spec.ts` covers the default-off mode and the kill switch. Mutations MA1 and MF1–MF3 are killed.
