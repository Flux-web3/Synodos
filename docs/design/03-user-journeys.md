# 03 — User journeys and interaction flows

Each journey lists its trigger, steps, decision points, failure branches and the screens involved
(prototype routes in brackets). Diagrams are Mermaid, so they render on GitHub.

## J1 — Registration, verification and onboarding (FR-001, owner identity direction (22 Nov, unnumbered))

```mermaid
flowchart LR
  R[Register: email, passphrase, disclosure ack] -->|201 + session| V{Email verified?}
  V -- no --> VO[Verify screen: resend with cooldown<br/>Observe allowed; paper and alerts locked]
  VO -->|single-use link, 30 min| V
  V -- yes --> M[Choose mode: Observe / Paper]
  M --> RG[Region allowlist check]
  RG -- region not allowed --> X[Signals unavailable in region<br/>account and settings only]
  RG -- allowed --> TZ[Time zone + alert consent] --> H[Home]
```

- Screens: `#/register`, `#/verify`, `#/onboarding`, `#/home`.
- Failure states:
  - passwords don't match (inline);
  - email already registered (generic message after verification ships);
  - link expired (resend);
  - region not allowed (explicit, not silent).

## J2 — Discover and evaluate a Probability signal (FR-085–088, FR-095)

```mermaid
flowchart TD
  F[Signals feed: filter by state/strategy/category] --> C[Signal card: state, model P, best ask, net edge, venues actionable]
  C --> D[Signal detail]
  D --> L[Price-vs-plan chart + entry/target/stop ladder]
  D --> VN[Venue listings: grade, own plan, 3 access states]
  D --> EV[Evidence for/against + resolution terms]
  D --> UM[Underlying market: spot and perp kept separate]
  D --> G{Publication gates all pass?}
  G -- yes --> A[Paper trade best plan / per-venue Paper trade]
  G -- no --> W[WATCH or NO_TRADE with reason codes; no paper action]
```

- Screens: `#/signals` → `#/signal/SIG-1042` (tabs).
- Decision aids: the confidence card (calibration cohort with n) and the gates checklist.

## J3 — Paper entry from a signal (FR-094, FR-066)

```mermaid
sequenceDiagram
  actor U as User
  participant UI as Entry sheet
  participant API as API
  participant DB as DB
  U->>UI: Paper trade (venue action SVA, signal v3)
  UI->>API: POST preview (signalVersion, venueAction, qty, limit, TIF)
  API-->>UI: expected fill, fees, cost, max loss, net EV, risk checks
  alt risk REJECT
    UI-->>U: Rejected — no order created (failed checks listed)
  else ALLOW
    U->>UI: Submit paper entry (idempotency key reused on retry)
    UI->>API: POST entry
    API->>DB: COMMIT report + frozen snapshot (signal version, venue action) + AUTHORIZED order
    API->>API: simulate
    API-->>UI: report id, fill result
    UI-->>U: Navigate to Trade Decision Report
  end
```

- Screens: `#/signal/SIG-1042/paper/SVA` → `#/report/TDR-7781`.
- Edge cases:
  - stale quote at submit: re-preview required;
  - partial or no fill: the report shows UNFILLED;
  - double tap: the same idempotency key replays.

## J4 — Price-scalp lifecycle (FR-040–047)

```mermaid
stateDiagram-v2
  [*] --> WATCH
  WATCH --> ENTRY_TRIGGERED: entry range hit on fresh data
  ENTRY_TRIGGERED --> EXPIRED: valid-until passes
  ENTRY_TRIGGERED --> PaperOpen: user paper-enters (user overlay)
  PaperOpen --> EXIT_TRIGGERED: take-profit / stop / imbalance flip / max hold
  EXIT_TRIGGERED --> PaperClosed: simulated exit filled
  PaperOpen --> PaperClosed: user exits manually
  note right of PaperOpen: never converts into a hold-to-resolution position
```

- Screen: `#/signal/SIG-1051`. The scalp banner restates "price move, not outcome forecast".

## J5 — Signal lifecycle (global) and alerts (FR-085, FR-092)

```mermaid
stateDiagram-v2
  [*] --> WATCH
  WATCH --> NO_TRADE: hard gate fails (rights, ambiguity, stale)
  WATCH --> ENTRY_TRIGGERED
  ENTRY_TRIGGERED --> EXIT_TRIGGERED
  ENTRY_TRIGGERED --> INVALIDATED
  ENTRY_TRIGGERED --> EXPIRED
  WATCH --> CANCELLED
  EXIT_TRIGGERED --> [*]
  INVALIDATED --> [*]
  EXPIRED --> [*]
```

- Every transition, and every revision (a new version), can raise an alert. Alerts are version-tagged, deduplicated per (user, signal, version, kind) and expire with the signal.
- Alerts deep-link to the signal version that raised them. They never contain an "execute" action.
- Screens: `#/alerts`, `#/settings/notifications`.

## J6 — Exit, settlement and report closure (FR-034, FR-071)

```mermaid
flowchart LR
  O[Open paper position] -->|exit rule or manual| X[Simulate exit: qty, min bid, reason]
  X --> C{Filled?}
  C -- fully --> CL[CLOSED, realized P&L from fills]
  C -- partly --> O
  O -->|market resolves - SYNTHETIC| S[Settlement job: 1.00 / 0.00 per contract; VOID refunds cost]
  S --> ST[SETTLED report, forecast scored]
```

- Screens: `#/report/TDR-7781` (exit card, lifecycle timeline) and `#/paper`.

## J7 — Performance review (FR-027, FR-063, FR-096)

The user opens Performance and sees a synthetic-outcomes warning, then four tiles: Brier, BSS vs base
rate, log loss and n. Next come the reliability diagram (with a table view and a count histogram), the
cohorts table (small-sample badges) and forward signal outcomes, including untraded signals.
**Decision aid:** compare a model cohort against the market-implied baseline and the user's own estimates.

## J8 — Degraded data and kill switch (FR-055, FR-013)

When quotes go stale, the affected signals drop to WATCH and an alert is raised. Detail pages show a
stale callout with the age and the limit, and paper entry is blocked. An operations kill switch shows a
global "publication paused" banner: existing exit rules still apply and new entries are disabled.
Screen: `#/states`.

## J9 — Observe-only user (DEC-016 modes)

The user reads the same signals, evidence, venues and performance. Paper actions are replaced by
"You're in Observe mode — switch to Paper in Settings to simulate." No hidden paper state exists for
Observe users.
