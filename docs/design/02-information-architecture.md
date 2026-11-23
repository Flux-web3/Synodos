# 02 — Information architecture & navigation

## 1. Object model (what users navigate)

```mermaid
erDiagram
  SIGNAL ||--o{ SIGNAL_VERSION : "immutable versions"
  SIGNAL_VERSION ||--o{ VENUE_MATCH : "graded Exact/Equivalent/Related/Unverified"
  VENUE_MATCH ||--o| SIGNAL_VENUE_ACTION : "only Exact or reviewed Equivalent"
  SIGNAL_VERSION ||--o{ EVIDENCE_ITEM : "for / against"
  SIGNAL_VERSION ||--o| FORECAST : "probability strategy"
  SIGNAL_VENUE_ACTION ||--o{ PAPER_TRADE : "frozen at entry"
  PAPER_TRADE ||--|| TRADE_DECISION_REPORT : "created before the simulated order"
  TRADE_DECISION_REPORT ||--o{ FILL : "simulated"
  FORECAST ||--o| RESOLUTION : "synthetic until rights clear"
  LISTING ||--o{ VENUE_MATCH : "a venue market/outcome"
```

## 2. Sitemap

```mermaid
flowchart TD
  A[Sign in / Register] --> V[Verify email] --> O[Onboarding: mode, region, time zone, alerts] --> H
  H[Home workspace]
  H --> S[Signals feed]
  S --> SD[Signal detail]
  SD --> T1[Plan & venues]
  SD --> T2[Evidence & resolution terms]
  SD --> T3[Underlying market]
  SD --> T4[Versions & audit]
  T1 --> PE[[Paper entry sheet]] --> R[Trade Decision Report]
  H --> M[Markets - Observe] --> MD[Market detail] --> SD
  H --> P[Paper portfolio] --> R
  P --> TH[Trade history & decision log] --> R
  H --> PF[Performance: calibration, cohorts, signal outcomes]
  H --> AL[Alerts centre]
  AL --> SD
  H --> ST[Settings: account & security, mode & region, risk policy, notifications, data & venues]
```

## 3. Navigation model

| Level | Desktop (≥ 1100 px) | Tablet (761–1099 px) | Mobile (≤ 760 px) |
| --- | --- | --- | --- |
| Global | Left rail (232 px): Home, Signals, Markets, Paper portfolio, Performance · Alerts, Settings · Mode card | Same rail; the content grid collapses to one column | Bottom tab bar: Home, Signals, Markets, Paper, More |
| Utility | Top bar: search (`/`), theme, alerts bell (unread dot), account | Same | Compact top bar: back or brand, title, PAPER badge, alerts |
| Trust | Trust bar above everything: SYNTHETIC DATA · PAPER ONLY · data as-of | Same | Same; wraps to two lines |
| Section | Tabs (signal detail, settings) | Tabs, scrollable | Tabs, scrollable |
| Task | Right-side sheet (paper entry) | Right-side sheet | Bottom sheet (92 vh) |

The persistent rail and tab bar keep the five primary destinations one tap away. Detail pages use
breadcrumbs on desktop and a back button on mobile.

## 4. Route map (target) and relation to today's routes

| Target route | Screen | Today | Change |
| --- | --- | --- | --- |
| `/login`, `/register`, `/forgot-password`, `/reset-password` | Auth | Exists | Restyle; add the paper-only disclosure |
| `/verify-email`, `/onboarding` | Verification, onboarding | — | **New** (owner identity direction (22 Nov, unnumbered)) |
| `/dashboard` → `/home` | Home workspace | `/dashboard` | Redesign around signals needing attention |
| `/signals`, `/signals/[id]`, `/signals/[id]/v/[version]` | Feed, detail | — | **New** (needs the signal API) |
| `/markets`, `/markets/[marketId]` | Observe | Exists | Add signal links and the rights state |
| `/portfolio` | Paper portfolio | Exists | Add limit meters and drawdown |
| `/trades`, `/reports/[id]` | History, TDR | Exists | Add signal link and SETTLED |
| `/performance` | Analytics | — | **New** (scoring read model) |
| `/alerts` | Alerts centre | — | **New** |
| `/settings/*` | Settings | `/settings` (single page) | Split into tabs; add notifications and mode |
| `/probability`, `/scalp` | Own-thesis workspaces | Exist | Keep as the "Own thesis" track, pending owner decision D-1 |

## 5. Labelling rules

- **"Paper trade"**, **"Simulate exit"**, **"Submit paper entry"**: never bare "Buy" or "Sell".
- Strategy labels: **Probability / value**, **Price scalp**. A scalp page always restates "not an outcome forecast".
- Venue access: **Listing found**, **Your eligibility**, **Order executability**. These are never collapsed into one "available" flag.
- Data provenance: **SYNTHETIC**, **Rights not cleared**, **Stale (age / limit)**.
