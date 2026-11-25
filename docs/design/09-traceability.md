# 09 — Design-to-requirements traceability matrix

Columns:

- **Req:** Notion PRD FR or decision.
- **Design:** screen numbers in [06](06-screen-specifications.md) and journeys in [03](03-user-journeys.md).
- **Components:** from [05](05-design-system.md).
- **API:** from [08](08-engineering-handoff.md).
- **Implementation:** current repository status.
- **Test evidence:** existing tests, or the planned test for WP4.

| Req | Requirement (short) | Design | Components | API | Implementation | Test evidence |
| --- | --- | --- | --- | --- | --- | --- |
| FR-001 | SYNODOS account: register, verify, sign in/out, reset, sessions | 01–04, J1 | Auth forms, Callout | auth/* + verify-email | Implemented except verification | `auth.test.ts`; E2E sign-in. Verification: planned |
| FR-004 / DEC-016 | Observe + Paper only; no live path | Trust bar, mode card, 04, 20, J9 | TrustBar, PAPER badge | `user_settings.mode` | Paper-only enforced in DB + risk; mode setting planned | `db.test.ts` "LIVE mode cannot be stored"; risk `MODE_PAPER_ONLY` |
| FR-013 / FR-055 | Freshness, stale gates, kill switch | 07 gates, 23 states, J8 | GateChecklist, Callout | quote age in previews; signal kill-switch CLI | Freshness gate and signal kill-switch backend/CLI implemented in PR #5; operator UI remains follow-up | PR #5 API/CLI and signal tests; CI 45456750761 |
| FR-014 | Search, filter, watchlists | 06 | Chips, SignalCard | `/signals`, watchlist | Signal filters and watchlist implemented in PR #5 on synthetic fixtures; broader market screener remains separate work | PR #5 signal E2E; current head CI run 45456750761 |
| FR-021 / FR-090 | Resolution terms; ambiguity → abstain | 08 | Evidence tab terms table | signal/market detail APIs | Synthetic threshold-event semantics and matching implemented in PR #5; real venue resolution samples and source rights remain blocked | PR #5 domain/API tests; CI 45456750761 |
| FR-022 / FR-027 | Probability with uncertainty; immutable forecasts | 07, 18 | PlanLadder, Confidence card | forecast/signal APIs | Persisted synthetic forecasts and uncertainty metadata implemented in PR #5; models remain experimental and UNCALIBRATED | PR #5 scoring/replay tests; CI 45456750761 |
| FR-024 / FR-025 | Executable YES/NO, depth-weighted EV after costs | 07, 12, 14 | VenueActionRow, EntrySheet | `/paper/preview` | **Implemented** (domain EV, book walk) | `ev.test.ts`, `trading.test.ts` |
| FR-040–047 | Scalp: TP/SL/max hold, no resolution conversion | 11, J4 | PlanLadder (scalp), scalp banner | signal evaluator and paper APIs | Scalp round-trip economics pre-existed on main; experimental Price-scalp signal evaluator and venue-specific action plan implemented on synthetic fixtures in PR #5 | PR #5 domain/API and scalp E2E tests; CI 45456750761 |
| FR-050–057 | Paper state machine, ledger, limits, P&L | 12, 15, 16, 17 | EntrySheet, LimitMeter, Timeline | `/paper/*`, `/portfolio` | **Implemented** | `trading.test.ts`, `position.test.ts`, mutation check |
| FR-061 | Explain accepted/rejected orders | 12, 23 | GateChecklist | preview / 422 RISK_REJECTED | **Implemented** | `trading.test.ts` rejects |
| FR-063 / FR-096 | Model quality; all published signals tracked | 18, J7 | Reliability chart, cohorts table | `/performance` | Synthetic forecast scoring, reliability metrics and walk-forward replay implemented in PR #5. Calibration on real licensed data remains unproven; synthetic metrics are diagnostic only | PR #5 API/E2E tests; CI 45456750761 |
| FR-064 / FR-092 | Alerts: version-aware, opt-in, never execute | 19, 21, J5 | Alert list, Switch | `/alerts`, `/alerts/preferences` | Opt-in in-app and browser Notification API alerts implemented in PR #5; no Web Push, email or SMS in current MVP | PR #5 alert tests and signal E2E; CI 45456750761 |
| FR-066–073 | TDR before submission; lifecycle; exports | 17, J3, J6 | Timeline, integrity badge | `/reports/*` | **Implemented** (PDF pending) | `reports.test.ts`, `trading.test.ts` (mutation-checked) |
| FR-080 / FR-078 | Data rights fail closed; unavailable state | 07 (unavailable row), 13, 22, 23 | VenueActionRow (unavailable), rights badge | signal APIs and `rightsState` | Fail-closed rights gate and reason-coded withholding/unavailable states implemented in PR #5; real provider rights are not granted and remain blocked | PR #5 rights-current, API and E2E tests; CI 45456750761 |
| FR-085 | Versioned immutable signals | 07, 10 | Timeline, version badges | `/signals/:id` | Immutable Signal Registry and version lifecycle implemented in PR #5 on synthetic fixtures | PR #5 domain/API tests; CI 45456750761 |
| FR-086 | Actionable entry/exit/stop/expiry or NO_TRADE reason | 06, 07, 11 | PlanLadder, StateBadge | signal API | Experimental Probability/value and Price-scalp evaluators with entry/exit/invalidation/expiry and reason-coded no-trade states implemented on synthetic data in PR #5 | PR #5 domain/API tests; CI 45456750761 |
| FR-087 | Match grades; Related/Unverified never actionable | 07 venue rows | MatchGradeBadge | venue matches | EXACT / reviewed EQUIVALENT / RELATED / UNVERIFIED matching implemented; non-actionable grades enforced in app and DB in PR #5 | PR #5 domain/API/DB negative tests; CI 45456750761 |
| FR-088 | Listing found ≠ eligible ≠ executable | 07 AccessTriad, 22 | AccessTriad | signal APIs | Listing found, user eligibility UNKNOWN and order executability NOT_AVAILABLE_IN_MVP are represented separately in PR #5 | PR #5 API/E2E tests; CI 45456750761 |
| FR-089 / FR-091 | Underlying data separate by product; volume = evidence | 09 | Underlying charts (one axis each) | signal detail/underlying APIs | Synthetic Spot, perpetual and index observations/features implemented in PR #5; real licensed provider and production features remain blocked | PR #5 domain/API tests; CI 45456750761 |
| FR-093 | Mobile-first responsive web; PWA install/offline deferred | All mobile screens, 07 doc | Tab bar, bottom sheet | — | Mobile-first responsive web experience implemented in PR #5; PWA installability/offline is outside current MVP | PR #5 mobile E2E 390 px; CI 45456750761 |
| FR-094 | Paper entry frozen to signal version | 12, J3 | EntrySheet frozen notice | `POST /signals/:id/actions/:actionId/paper-entry` | Signal-linked paper entry freezes signal/action versions and report snapshot before submission in PR #5; synthetic only | PR #5 report-before-entry tests and signal E2E; CI 45456750761 |
| FR-097 | Per-venue action plans, never copied | 07, 12 | VenueActionRow per venue | venue-actions | Venue-isolated SignalVenueAction plans implemented in PR #5; synthetic venue books/fees only | PR #5 isolation tests; CI 45456750761 |
| owner identity direction (22 Nov, unnumbered) | Custom sessions + email verification + Resend | 01–03, 20 | — | verify-email | Sessions implemented; verification planned | — |
| Venue auth model | SYNODOS login ≠ venue login; no venue passwords; future connections scoped, no withdrawal | 01 copy, 20/22 disabled slot | Callout, disabled button | none in MVP | See the identity and venue-authorization audit | See that audit's tests |
