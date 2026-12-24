# 4. Implementation, status and QA

Built 23 Dec 2026, audited and refined 24 Dec 2026, on top of the PR #11 branch (`feat/build6-close-paper-loop`), because `main` lacks the open PR stack
#4–#11. PR #10 (crypto fundamentals) is not included. Nothing is merged or deployed.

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

Run locally on the final code, 24 Dec 2026. Hosted CI was not run.

| Command | Result |
| --- | --- |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` | Pass |
| `pnpm test:unit` | 192 domain and 14 venue tests pass |
| `pnpm test:scripts` (includes theme tokens) | 28 pass |
| `pnpm test:integration` on PostgreSQL 16 | 287 pass in 19 files |
| `pnpm test:e2e` (Playwright, Chromium) | 99 pass, 0 fail, 0 retried. Run as two isolated halves (60 and 39) with separate databases and ports |

- **Accessibility:** axe (WCAG 2.0 to 2.2 A and AA, plus best practice) finds no violations on every route in light, every
  route in dark at 1280 and 390 px, and detail pages in dark at 390 px and light at 820 px. Details:
  [accessibility.md](../../accessibility.md).
- **Responsive:** 30 screens with a populated account, both themes, at 320, 390, 820, 1100 and 1440 px: no sideways page
  scroll. Screens were also inspected by eye in both themes; not every combination was.

**Tests changed because the design changed**

| Test | Change | Why it still verifies the same thing |
| --- | --- | --- |
| Brier score in `paper-loop` | `0.144400` → exactly `0.1444` | Same score; also fails if extra digits return |
| Reliability range | `0.6` → `60%–70%` | Same bucket, shown as a percentage |
| Tab and permission wording in `build3`; "small sample" capitalised | New wording | Same controls |
| Missing signal in `accessibility` | Heading "Signal" → "Signal not found" | The announced alert is still required |
| Section tab visibility in `shell` | 95% visible instead of 100% | Chromium reported 99.8% for a fully visible tab: sub-pixel rounding |

## Known limitations

- **Not tested:** Safari, Firefox, physical devices, screen readers, real browser zoom, real users.
- Every estimate and price is synthetic and the model is uncalibrated. The calibration views were only seen with a handful
  of scored forecasts.
- Some sentences come from the API as written there, including model evidence, methodology notes and refusal reasons. Their
  wording can only be improved in the API.
- The watchlist makes one small request per watched event. If lists grow long, the estimate belongs in the watchlist response.
- Saved analyses are lost on sign-out. This is deliberate until retention rules are decided.

## Reference captures

Fictional data, final code. Desktop: [Home](screens/home-light.png) · [Event](screens/event-light.png) ·
[Analysis report](screens/report-dark.png) · [Trade report](screens/trade-report-light.png) · [Your forecasts](screens/forecasts-dark.png).
Tablet: [Signal](screens/signal-tablet-light.png) · [Portfolio](screens/portfolio-tablet-dark.png).
Phone: [Home](screens/home-phone-dark.png) · [Markets](screens/markets-phone-light.png) · [Watchlist](screens/watchlist-phone-dark.png) ·
[Analysis report](screens/report-phone-light.png).
