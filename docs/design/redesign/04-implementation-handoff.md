# 4. Implementation, status and QA

Built 23 Dec 2026; audited, refined and closed 24 Dec 2026. It sits on the PR #11 branch (`feat/build6-close-paper-loop`),
because `main` lacks the open PR stack #4–#11. PR #10 (crypto fundamentals) is not included. Nothing is merged or deployed.

## What works, and what does not

| Capability | Status | Notes |
| --- | --- | --- |
| New navigation, header search, phone bottom bar and menu | Implemented | |
| Light, dark and system themes | Implemented | Device setting, cookie |
| Home: estimates, triggered signals, watched events, limits, record, getting started | Implemented | Real account state only |
| Analyse: paste text or type, confirm, compare, input checks, evidence, export | Implemented | Deterministic code in `packages/domain/src/analysis` |
| Estimate against ask on watched events | Implemented | Reads the existing signals endpoint |
| Readable tables on phones, plain words for codes, 404 and error pages, retry on failure | Implemented | [Audit list](02-experience-architecture.md#second-audit-24-december-2026) |
| Analyse from a catalogue event or market | Implemented | Prefills prices, rules and deadline |
| Event page: estimate and range, price, evidence, revisions, price history | Implemented | On synthetic data |
| Market sorting, search and filters | Implemented | |
| Saved analyses | Partial | This browser only, until sign-out. No sync, no monitoring of changes |
| Screenshots | Partial | Shown beside the form to copy from. No automatic reading |
| Supporting and contradicting evidence from the engine | Partial | Displayed when present; today's model records context only |
| Session management | Partial | Changing password ends other sessions. No session list |
| Market comparison | Partial | Listings of one event side by side. No comparison across events |
| SYNODOS estimate for a submitted event | Needs a backend | The engine covers catalogue events only |
| Source research and automatic extraction from images | Needs a backend | Also needs consent and retention decisions |
| Email verification, reset email | Needs a mail provider | |
| Real market data | Needs data rights | All current data is synthetic |
| Venue account connection, live orders | Not offered | Stated in Settings; ADR-010 still applies |

## Screens

| Screen | Question it answers first | Main states covered |
| --- | --- | --- |
| Home | What needs my attention? | New account, active account, kill switch, load error |
| Analyse | What is this event worth, and what is missing? | Empty, read with unread lines, invalid, no estimate, linked estimate, saved, storage refused |
| Discover, Markets | What can I study? | No match, withheld by data rights, halted, resolved |
| Event | Where do we differ from the market, and why? | No live estimate, delisted, withheld, resolved |
| Signals, Signal | Is there a rule-based entry, and what ends it? | Triggered, watch, no trade, expired, superseded, offline |
| Watchlist, Alerts | What changed? | Nothing watched, alerts off, expired, superseded |
| Portfolio and its tabs | What do I hold, and why? | No positions, pending execution, settled, rejected |
| Performance | Were the forecasts any good? | No scored forecasts, small sample |
| Settings | What have I agreed to? | Version conflict, validation, saved |

## Components

| File (`apps/web/src`) | Role |
| --- | --- |
| `lib/nav.ts`, `components/AppShell.tsx` | Single source for destinations and section tabs; shell |
| `components/Probability.tsx` | `ProbabilityScale`, `Readout`, `ScaleLegend`: every estimate-against-price view |
| `components/PriceChart.tsx` | Bid–ask history with crosshair and table |
| `components/ui.tsx` | `TableScroll records`, `LoadFailure`, `ErrorNotice`, `EmptyState`, `RiskChecks`, `Coded` |
| `lib/labels.ts` | Words for API codes, plurals, durations, tidy numbers |
| `components/Filters.tsx` | Search and filters; collapses on phones |
| `components/analyse/`, `lib/analyses.ts`, `lib/analysisExport.ts` | Analyse steps, device storage, export |
| `lib/theme.ts`, `components/ThemeControl.tsx` | Theme |
| `app/globals.css` | Tokens and all styles |

## Rules for the next engineer

- Import `@synodos/domain/analysis` or `/decimal` in client code. The package index pulls in Node's crypto.
- No inline `style` in server-rendered markup: the content security policy blocks it. SVG attributes are fine.
- Dark tokens are written twice in `globals.css`; `apps/web/test/theme.test.mjs` fails if they differ.
- Keep the value engine and the scalp engine in separate panels.
- Never show a SYNODOS estimate for an event the engine did not analyse. `e2e/analyse.spec.ts` asserts this.
- Finding similar catalogue events sends single search words from the question to our own API. Nothing else leaves the page.

## QA evidence

Run on 24 Dec 2026 from a clean clone of the final code, commit `69af2af`. Later commits change documentation only.

| Command | Result |
| --- | --- |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` | Pass |
| `pnpm test:unit` | 192 domain and 14 venue tests pass |
| `pnpm test:scripts` (includes theme tokens) | 28 pass |
| `pnpm test:integration` on PostgreSQL 16 | 287 pass in 19 files |

**Browser tests** (Playwright, Chromium, no retries). CI defines all three modes:

| Mode | What it runs | Command | Result |
| --- | --- | --- | --- |
| Standard | Web app and API as separate processes | `pnpm test:e2e` | 100 pass |
| Embedded | API inside the web app, as one Vercel project | `E2E_API_MODE=embedded pnpm test:e2e` | 87 pass, 1 skipped |
| Embedded staging | Two embedded instances with staging settings: access gate, verified TLS | `pnpm --filter @synodos/web test:e2e:embedded-staging` | 9 pass |

The embedded skip is older than the redesign: it tests direct API calls, and that mode has no separate API. Embedded mode also
leaves out the 12 staging-gate tests, which the third mode replaces.

- **Accessibility:** axe (WCAG 2.0 to 2.2 A and AA, plus best practice) finds no violations on every route in light, every
  route in dark at 1280 and 390 px, detail pages in dark at 390 px and light at 820 px, and Model & signals with scores in
  both themes at 320, 390, 768, 820 and 1280 px. Details: [accessibility.md](../../accessibility.md).
- **Responsive:** 30 screens with a populated account, both themes, at 320, 390, 820, 1100 and 1440 px: no sideways page
  scroll. Screens were also inspected by eye in both themes; not every combination was.

### Hosted status

- **Application build: passes**, locally and inside Vercel's own build log.
- **Hosted preview deployment: fails.** Vercel builds each pushed branch automatically. The attempts for `4aa203a` and
  `38ebf0f` failed. The log for `38ebf0f` ends in `STATIC_BUILD_NO_OUT_DIR`: Vercel looks for a `public` output folder, which
  is a project setting. The base commit `4d73491` fails with the same error, so the redesign did not cause it. No hosted
  version of the redesign exists.
- **Hosted CI:** has not run on this branch.

### Changed tests

**Assertions changed in existing tests**

| File | Change | Effect |
| --- | --- | --- |
| `accessibility` | Page titles and navigation names; `/analyse` added; the current link is looked up by its destination | Still requires `aria-current="page"` exactly, on all 15 routes |
| `accessibility` | Proposition page title "Proposition" → "Event"; missing signal heading "Signal" → "Signal not found" | New wording; the announced alert is still required |
| `accessibility` | Keyboard test reloads the page before tabbing, instead of focusing `body` | Same journey, from a clean start |
| `accessibility` | Reflow test adds `/analyse` and `/markets`; focus test checks the top and bottom bars | Stricter |
| `build3` | Tab "All live" → "All current"; permission shown as "blocked", "not allowed yet" or "allowed" | New wording, same controls |
| `critical-journeys` | Opens Markets through Discover, and Trade history through Portfolio | New navigation, same pages |
| `critical-journeys` | "RESEARCH MONITORING ONLY" → "Research monitoring only" | New wording |
| `paper-loop` | Brier score `0.144400` → exactly `0.1444` on screen; the API check still expects `0.144400` | Also fails if extra digits return |
| `paper-loop` | Opens Performance; reliability range `0.6` → `60%–70%`; "small sample" → "Small sample" | Same page, bucket and warning |
| `pwa-security` | Cache versions v1 and v2 → v2 and v3 | Follows the offline page's new version |

**Tests added**

| File | Tests |
| --- | --- |
| `accessibility` (5) | Every route in dark at 1280 and 390 px; detail pages at 390 px dark and 820 px light; Model & signals with scores |
| `analyse` (4) | Paste to saved report; removal at sign-out; screenshot stays local; start from a catalogue event |
| `shell` (12) | Theme; header search; phone menu; getting started; market sorting; section tab in view; 404; missing records; phone tables at 390 and 320 px; watchlist estimate; failed lists |
| `apps/web/test/theme.test.mjs` (2) | The two dark-theme copies match; every colour token exists |
| `packages/domain/test/event-analysis.test.ts` (11) | Text extraction, comparison, input checks and word matching |

The section-tab test accepts 95% visible: Chromium reports 99.8% for a fully visible tab. No test was removed or newly skipped.

## Known limitations

- **Not tested:** Safari, Firefox, physical devices, screen readers, real browser zoom, real users.
- Every estimate and price is synthetic and the model is uncalibrated. Well-filled calibration tables were checked with
  made-up test responses; real accounts here hold a handful of scored forecasts.
- Some sentences come from the API as written there, including model evidence, methodology notes and refusal reasons. Their
  wording can only be improved in the API.
- The watchlist makes one small request per watched event. If lists grow long, the estimate belongs in the watchlist response.
- A server error whose JSON body has an unexpected shape reads as "could not be reached". The Settings load error has no
  **Try again** button.
- No automated test covers the crash page, or load failures on Home, Portfolio, Trade history, Watchlist, Performance and
  Settings. They were forced by hand once and showed an error, never a false "empty".
- Trade reports are not in the phone and tablet accessibility scans.
- Saved analyses are lost on sign-out. This is deliberate until retention rules are decided.

## Reference captures

Fictional data, final code. Desktop: [Home](screens/home-light.png) · [Event](screens/event-light.png) ·
[Analysis report](screens/report-dark.png) · [Trade report](screens/trade-report-light.png) · [Your forecasts](screens/forecasts-dark.png).
Tablet: [Signal](screens/signal-tablet-light.png) · [Portfolio](screens/portfolio-tablet-dark.png).
Phone: [Home](screens/home-phone-dark.png) · [Markets](screens/markets-phone-light.png) · [Watchlist](screens/watchlist-phone-dark.png) ·
[Analysis report](screens/report-phone-light.png) ·
Model & signals, filled with made-up test scores: [light](screens/model-signals-phone-light.png),
[dark](screens/model-signals-phone-dark.png).
