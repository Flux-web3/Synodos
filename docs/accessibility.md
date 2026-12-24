# Accessibility — Build 4 audit, fixes and evidence

**Target:** WCAG 2.2 level AA ([design/07](design/07-responsive-accessibility-pwa.md)).
**Status:**
- **Automated and keyboard checks:** implemented; tested and passed.
- **Assistive-technology testing:** not tested; outstanding (see the manual matrix below).

This document does not claim conformance. Automated tools find only a subset of WCAG failures.

## Method
1. **Automated scan.**
   - Engine: axe-core 4.14.1 via `@axe-core/playwright`, a devDependency only. It is never shipped to
     users. Licence: MPL-2.0. Cost: $0.
   - Why a dependency: it is the de-facto open rules engine. Hand-written rules would be weaker and
     unreviewed.
   - Rule tags: `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` and `best-practice`.
2. **Coverage.**
   - Routes: every route, at desktop width (1280 px), at phone width (390 px) and at 320 px reflow width.
   - States: loading/error (not found), offline, a populated alert inbox, validation errors, the
     paper-entry result and the report.
3. **Manual code review** for checks that axe cannot make:
   - skip links;
   - page titles;
   - focus management after content is replaced;
   - focus hidden under sticky bars;
   - error descriptions.
4. **Keyboard-only journey:** sign in → skip link → main navigation → signal filters and search → signal
   → confirm → paper entry → report. No mouse is used. Focus visibility is asserted at each step.

## Findings and fixes
The baseline was PR #7 head `1dd873a`. The first scan found 7 rule types on 9 of 22 screens. Manual review
and state coverage found the rest.

| # | Finding | WCAG | Fix | Regression test |
| --- | --- | --- | --- | --- |
| 1 | Auth pages had no `main` landmark, and all their content sat outside landmarks | 1.3.1 / best practice | `(auth)/layout.tsx` uses `<main>` | `auth screens…`; mutation MD7 |
| 2 | Links in running text were distinguished by colour only (2.59:1 against body text, 1.13:1 inside notices) | 1.4.1 | Inline links are underlined | `every app route…`; MD6 |
| 3 | "Back to sign in" target was 15 px tall | 2.5.8 | A standalone link in a paragraph gets a ≥ 24 px target | `auth screens…` |
| 4 | Scrollable tables (20 on the phone signal feed) could not be scrolled by keyboard | 2.1.1 | `TableScroll`: a labelled region that is focusable only when it overflows; labels are unique per card | `scrollable tables…`; MD2 |
| 5 | Market detail jumped from h1 to h3. Detail pages had no h1 while loading or after an error | 1.3.1 / 2.4.6 | `OrderBook` heading level is configurable; loading and error states keep an h1 | `detail pages…` |
| 6 | No way to bypass the main navigation | 2.4.1 | "Skip to main content" is the first tab stop and focuses `main` | `keyboard only…`; MD1 |
| 7 | Every page was titled "SYNODOS" | 2.4.2 | `RouteTitle` renders one descriptive `<title>` per route. Detail titles name the page type only, so no market or user text reaches history or tab lists | `auth screens…`, `every app route…`; MD4 |
| 8 | After "Open paper position", the button was removed and focus fell to `<body>` | 2.4.3 | Focus moves to the result status | `detail pages…`, `keyboard only…`; MD5 |
| 9 | Invalid quantity, probability and confirm-password fields were flagged `aria-invalid` with no text explaining why (or with text not tied to the field) | 3.3.1 / 1.3.1 | Error text is linked with `aria-describedby` | `auth screens…`, `detail pages…` |
| 10 | The alert inbox "Mark read" button used the sidebar grey on white (about 1.4:1) | 1.4.3 | `.btn-link` uses accent ink, is underlined and is ≥ 24 px | `every app route…` (scanned with an alert present) |
| 11 | Offline (stale) content was faded with `opacity: 0.6`, dropping all text to 2.4–2.9:1 | 1.4.3 | Stale content is marked by a dashed frame plus the existing text notice; text keeps full contrast | `detail pages…` (offline); MD3 |
| 12 | On phones, the sticky navigation bar could cover the focused element when tabbing backwards | 2.4.11 | `scroll-padding` for the header and the bottom bar at ≤ 1023 px | `sticky phone navigation…` |

Already correct, and now asserted:
- one h1 per page;
- banner, main navigation and main landmarks;
- `aria-current="page"` in the navigation;
- 2 px focus outlines;
- the offline banner as `role="alert"`;
- the paper result as `role="status"`;
- no page-level horizontal scroll at 320 px;
- `prefers-reduced-motion` removes transitions and animation.

### Redesign audit, 24 Dec 2026

| Finding | WCAG | Fix | Regression test (`shell.spec.ts` unless stated) |
| --- | --- | --- | --- |
| Phone tables pushed columns out of view, last of all two on Model & signals | 1.4.10 | Rows become labelled blocks at 720 px and below. CSS removes table semantics when it changes `display`, so `TableScroll` sets the ARIA table roles itself | `phone (390px / 320px): every column…`; `accessibility.spec.ts`: `Model & signals with scores…` |
| Default 404 page relied on blocked inline styles; missing records offered no way on | 3.3.1 | `not-found.tsx`; `LoadFailure` keeps an h1, announces the problem and links to the list | `an unknown address…`, `a missing record…` |
| A failed list also announced that it was empty | 3.3.1 | `EmptyState unless={error}`, with **Try again** | `a list that fails to load…` |
| Links of 21 to 23 px in lists and card headers | 2.5.8 | At least 24 px | Checked by script; axe `target-size` covers part of it |
| Detail pages were never scanned in dark on a phone, or at tablet width | — | Scanned with an overflow check | `accessibility.spec.ts`: `detail pages at 390px, dark`, `820px, light` |

## Automated evidence
- **Suite:** `apps/web/e2e/accessibility.spec.ts`, 12 tests. It runs in CI in the `web e2e` job.
- **Results:** passed, and stable across 3 local runs (7 + 14 runs).
- **Mutation checks:** MD1–MD7. See [build4-hardening.md](build4-hardening.md).

## Manual assistive-technology matrix — OUTSTANDING
These cannot run in this environment: there are no Windows/macOS/iOS/Android devices or screen readers.
Each needs a person, with the journeys below:
- J1: register and sign in;
- J2: signal feed, filters and search;
- J3: signal detail and paper entry;
- J4: report;
- J5: alert inbox and browser-notification permission;
- J6: settings, risk and venues;
- J7: offline banner and stale data.

| AT / setting | Browser / OS | Journeys | Status |
| --- | --- | --- | --- |
| NVDA (current) | Firefox and Chrome, Windows 11 | J1–J7 | Not tested |
| JAWS (current) | Chrome, Windows 11 | J1–J4 | Not tested |
| VoiceOver | Safari, macOS | J1–J7 | Not tested |
| VoiceOver | Safari, iOS (phone) | J1–J3, J5, J7 | Not tested |
| TalkBack | Chrome, Android (phone) | J1–J3, J5, J7 | Not tested |
| Keyboard only | Firefox and Safari (Chromium is automated) | J1–J7 | Not tested |
| 200% text zoom and 400% page zoom | Desktop browsers | J1–J7 | 320 px reflow automated; real zoom not tested |
| Windows High Contrast / `forced-colors` | Edge | J1–J4 | Not tested |
| Voice control (Dragon, Voice Control) | Windows, macOS | J1–J3 | Not tested |

For each cell, record:
- whether every control is announced with its name, role and state;
- whether live regions are spoken once;
- whether the focus order is logical;
- whether any synthetic or paper labelling is missed;
- the defects found, with WCAG references.

## Known limitations
- Browser-notification wording at OS level (Focus or Do Not Disturb) is outside the app's control.
- Status badges always carry text. Charts have a table view, or the same values in a table beside them.
