# 2. Audit, information architecture and journeys

Audited 23 December 2026 from the running Build 6 application at 1440 px and 390 px, its code and its 79 end-to-end tests.

## UX problems and what we do about them

| # | Problem in the previous UI | Severity | Resolution |
| --- | --- | --- | --- |
| F1 | No way to submit your own event, the core product promise | Critical | New **Analyse** flow |
| F2 | "Discover" and "Market discovery" are two unrelated-looking front doors to the same universe | High | One **Discover** area: Events and Markets |
| F3 | 14 equal navigation items in 6 groups | High | 8 primary destinations with section tabs |
| F4 | Phone navigation is a sideways-scrolling strip with most items off-screen | High | Bottom bar with five destinations and a full menu |
| F5 | On a phone, filters fill the first screen before any signal | High | Filters collapse behind one button |
| F6 | The estimate is a sentence; you cannot see it against the price | High | One comparison scale used everywhere |
| F7 | Two to three stacked warning panels push content below the fold | Medium | One-line data strips; same wording, still always visible |
| F8 | Dashboard shows a count of signals but none of them | High | Home shows the signals, watched events and risk limits |
| F9 | "Performance" and "Forecast analytics" do not say whose performance | Medium | **Performance**: *Your forecasts* and *Model & signals* |
| F10 | Trade history, reports and decision log are scattered | Medium | Section tabs under **Portfolio** |
| F11 | No dark theme; hard-coded colours | High | Two designed themes from one token set |
| F12 | New users get zeros and no next step | High | Getting-started list driven by real account state |
| F13 | Settings is one long page | Medium | Grouped sections with in-page navigation |
| F14 | Market history exists in the API and is never drawn | Medium | Price chart with table view |
| F15 | Unread alerts are invisible outside the dashboard | Medium | Unread count on a bell in the header |

## Information architecture

| Previous | Now | Section tab | URL (unchanged) |
| --- | --- | --- | --- |
| Dashboard | **Home** | | `/dashboard` |
| *(none)* | **Analyse** | | `/analyse` (new) |
| Discover | **Discover** | Events | `/discover` |
| Market discovery | Discover | Markets | `/markets` |
| Signals | **Signals** | | `/signals` |
| Watchlist | **Watchlist** | | `/watchlist` |
| Alerts | **Alerts** | | `/alerts` |
| Probability workspace | **Portfolio** | Probability workspace | `/probability` |
| Scalp workspace | Portfolio | Scalp workspace | `/scalp` |
| Portfolio | Portfolio | Positions | `/portfolio` |
| Trade history | Portfolio | Trade history | `/trades` |
| Trade reports | Portfolio | Trade reports | `/reports` |
| Forecast analytics | **Performance** | Your forecasts | `/analytics` |
| Performance | Performance | Model & signals | `/performance` |
| Settings | **Settings** | | `/settings` |

Phone and tablet bar: Home, Discover, Analyse, Signals, More. No URL was removed, so alerts, bookmarks and reports
still resolve. Crypto fundamentals (PR #10, unvalidated) would become a third Discover tab.

## Journeys

1. **Account.** Register, sign in, recover. Registration lands on Home with a five-step list, not a questionnaire.
   Email verification and reset email are described as unavailable where no mail provider exists.
2. **First visit.** Each getting-started step completes only when the account really did it.
3. **Analyse an event.** Describe → confirm → report. Paste text or type; optionally keep a screenshot open beside
   the form. Extracted values are marked and must be confirmed. Export, or save on this device.
4. **Find a market.** Search and filter → event → estimate against each venue → analyse, watch or forecast.
5. **Study an event.** Estimate and uncertainty → venue comparison → resolution → evidence → what would change it → history.
6. **Monitor.** Watch → opt in to alerts → inbox showing expired and superseded items.
7. **Paper portfolio.** Positions → exit → report; decision log includes refusals.
8. **Reports and performance.** Filter, export, and scores with sample size and baseline.
9. **Alerts.** Inbox first, preferences beside it.
10. **Settings.** Display, profile, risk, notifications, security, data sources.

## Decisions that shape the build

- **No backend was invented for event analysis.** There is no extraction, research or estimation service for submitted
  events. The flow does deterministic work it can do properly and says "not available" for the rest.
- **Screenshots never leave the page.** They are a transcription aid held in memory. No upload, no automatic reading.
- **Saved analyses live on the device** until sign-out, because retention and consent rules for user-submitted content
  are still undecided. Export is the durable copy.
- **Venue names are plain text.** No outbound venue links, per the recorded regulatory position.
