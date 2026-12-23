# 4. Implementation, status and QA

Built 23 Dec 2026 on top of the PR #11 branch (`feat/build6-close-paper-loop`), because `main` lacks the open PR stack
#4–#11. PR #10 (crypto fundamentals) is not included. Nothing is merged or deployed.

## What works, and what does not

| Capability | Status | Notes |
| --- | --- | --- |
| New navigation, header search, phone bottom bar and menu | Implemented | |
| Light, dark and system themes | Implemented | Device setting, cookie |
| Home: estimates, triggered signals, watched events, limits, record, getting started | Implemented | Real account state only |
| Analyse: paste text or type, confirm, compare, input checks, evidence, export | Implemented | Deterministic code in `packages/domain/src/analysis` |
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

Run locally on 23 Dec 2026. Hosted CI was not run.

| Check | Result |
| --- | --- |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` | Pass |
| Unit: domain, venues | 192 and 14 pass |
| `pnpm test:scripts` (includes theme tokens) | 28 pass |
| API integration on PostgreSQL 16 | 287 pass |
| Playwright, Chromium | 91 pass, run as two isolated halves; one new assertion was corrected and its file rerun |
| axe (WCAG 2.2 AA rules) | No violations: every route in light, and in dark at 1280 and 390 px |
| Overflow | None at 320, 390, 820 and 1440 px on the routes checked |

Not done: screen-reader testing, Safari and Firefox, physical phones, testing with real users.

## Reference captures

Fictional data. [Home](screens/home-light.png) · [Home, phone](screens/home-phone-dark.png) ·
[Event](screens/event-light.png) · [Report](screens/report-dark.png) · [Report, phone](screens/report-phone-light.png)
