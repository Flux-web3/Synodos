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
| F9 | "Performance" and "Forecast analytics" do not say whose performance | Medium | **Performance**: _Your forecasts_ and _Model & signals_ |
| F10 | Trade history, reports and decision log are scattered | Medium | Section tabs under **Portfolio** |
| F11 | No dark theme; hard-coded colours | High | Two designed themes from one token set |
| F12 | New users get zeros and no next step | High | Getting-started list driven by real account state |
| F13 | Settings is one long page | Medium | Grouped sections with in-page navigation |
| F14 | Market history exists in the API and is never drawn | Medium | Price chart with table view |
| F15 | Unread alerts are invisible outside the dashboard | Medium | Unread count on a bell in the header |

## Second audit, 24 December 2026

The finished redesign was re-audited with a populated account (5 forecasts, 4 paper trades, 3 watched events, 4 alerts) on
30 screens, both themes and five widths. What it still got wrong:

| # | Problem | Severity | Resolution |
| --- | --- | --- | --- |
| R1 | A list that failed to load also said it was empty ("No events match") | High | Failures show the error and **Try again**, never an empty message |
| R2 | On phones, tables hid columns or broke dates one word per line | High | Each row becomes a block of labelled values. Two Model & signals tables were missed at first: see R12 |
| R3 | Unknown addresses got an unstyled page, partly blocked by our own security policy; missing records were dead ends | High | Styled 404 and error pages; "Market not found" with a link to the list |
| R4 | Internal codes used as copy (`USER_ESTIMATE`, `MAX_LOSS_LIMIT`, `140580 min`) | High | Plain words everywhere; the code stays beneath where a report is an audit record |
| R5 | Ask prices did not say which side; ask and midpoint shared one line in the trade report | High | "Market ask, NO"; midpoint on its own line, marked "not a price you can trade" |
| R6 | Raw 6 to 10 digit numbers in scores and evidence | Medium | Scores to 4 places, probabilities as percentages |
| R7 | The watchlist showed no estimate, only wording | Medium | Estimate, ask and difference on every watched event |
| R8 | "Live" described synthetic data | Medium | "Current signals", "Forecasts made as data arrived (synthetic)" |
| R9 | Reasons for "No trade" and publication gates squeezed into slivers | Medium | Reasons sit on their own line |
| R10 | Disabled buttons did not say why | Medium | Paper exit and browser notifications explain what is missing |
| R11 | Link targets of 21 px; chart axis titles and dates colliding | Medium | At least 24 px; axis text spaced and shortened on narrow screens |
| R12 | Found in the final review: on phones, the Model & signals score and reliability tables still hid columns, including Observed YES. They only appear once forecasts are scored, so the audit account never showed them | Medium | Labelled blocks, with mean forecast and Observed YES side by side; tested with filled tables at five widths in both themes |

## Information architecture

| Previous | Now | Section tab | URL (unchanged) |
| --- | --- | --- | --- |
| Dashboard | **Home** | | `/dashboard` |
| _(none)_ | **Analyse** | | `/analyse` (new) |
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
6. **Monitor.** Watch → see estimate against ask → opt in to alerts → inbox showing expired and superseded items.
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
