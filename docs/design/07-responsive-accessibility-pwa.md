# 07 — Responsive behaviour, accessibility and deferred PWA concept

## Responsive behaviour

| Breakpoint | Layout |
| --- | --- |
| ≥ 1100 px | Rail + 12-column content; detail pages use 8/4 or 7/5 splits; tables show all columns |
| 761–1099 px | Rail retained; split layouts stack to one column; venue rows drop depth and access columns, and the access triad moves under the row |
| ≤ 760 px | Rail replaced by a bottom tab bar (5 items, 52 px, safe-area aware) and a compact top bar with back. Stat tiles 2×2. PlanLadder 2×2. Tables become stacked rows, with secondary columns hidden but kept in detail views. Sheets become bottom sheets (92 vh) with a sticky primary action. Charts re-render at a narrow viewBox so labels stay ≥ 11 px |

Touch targets are ≥ 44 × 44 px on mobile. No hover-only information: chart values are also in table views.

## Accessibility (target: WCAG 2.2 AA)

- **Contrast:** all text tokens are measured ≥ 4.5:1 in both themes (see 05). Chart marks are ≥ 3:1 against the chart surface.
- **Not colour alone:**
  - statuses, grades and directions carry an icon and text;
  - money carries a sign;
  - small-sample points are hollow, not just lighter.
- **Structure:**
  - one `h1` per page;
  - landmarks (`nav`, `main`, `header`);
  - a skip link;
  - tabs use `tablist`/`tab`/`aria-selected`;
  - meters use `role="meter"`;
  - switches use `role="switch"`;
  - dialogs use `aria-modal` with focus trapped and returned.
- **Charts:**
  - `role="img"` with a data-bearing `aria-label`;
  - a `<details>` table view;
  - tooltips also reachable by keyboard focus in implementation.
- **Forms:**
  - visible labels;
  - hints linked by `aria-describedby`;
  - errors with `role="alert"` and an icon;
  - no placeholder-as-label.
- **Motion:** skeleton shimmer and transitions are disabled under `prefers-reduced-motion`.
- **Forced colours:** borders are added to badges, chips and buttons.
- **Verification plan (WP4):** `@axe-core/playwright` on every route in E2E, keyboard-only journeys J2/J3, a VoiceOver/NVDA spot check, and 200 % zoom with no horizontal scroll at 1280 px.

## PWA (future scope — not part of the current MVP)

> **MVP boundary (24 November 2026):** SYNODOS ships as a mobile-first responsive web application. PWA installation, service-worker offline support and Web Push are deferred and must not be treated as current release requirements or delivered capabilities. Current optional browser notifications use the browser Notification API while the application page is open; the app does not provide a Web Push service. The specifications below are future design guidance only.
>
> **Build 4 (25 November 2026):** the Build 3 PWA implementation is retained but inactive — `PWA_ENABLED` defaults to off, PWA-only files return 404, no manifest is linked and any previously registered worker is retired. Turning it on is a release decision for the founder ([docs/pwa.md](../pwa.md)).

| Item | Specification |
| --- | --- |
| Manifest | `name: SYNODOS`, `display: standalone`, theme `#141820`, maskable icons 192/512, `start_url: /home` |
| Service worker | Caches the shell and static assets only. **Never caches API responses containing prices or paper actions.** Offline shows the last-loaded data with an "Offline — data from HH:MM" banner, and all paper actions are disabled |
| Install prompt | Offered only after the second visit and only from Settings or Home, never interrupting a task |
| Push notifications | Opt-in in Settings → Notifications. The browser permission is requested only when the user turns the channel on. The payload contains signal id, version and kind — no prices and no personal data. Alerts expire with the signal |
| iOS | Push requires an installed PWA (iOS 16.4+). The UI explains this when the channel is unavailable |
| Security | CSP stays nonce-based. The service worker scope is `/`. No secrets in the client or cache |
