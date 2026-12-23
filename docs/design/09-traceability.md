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
| FR-013 / FR-055 | Freshness, stale gates, kill switch | 07 gates, 23 states, J8 | GateChecklist, Callout | quote age in previews | Freshness gate implemented; kill switch planned | risk unit tests (QUOTE_FRESH) |
| FR-014 | Search, filter, watchlists | 06 | Chips, SignalCard | `/signals?…`, watchlist | Planned | E2E filter journey (WP4) |
| FR-021 / FR-090 | Resolution terms; ambiguity → abstain | 08 | Evidence tab terms table | `/signals/:id/evidence` | Planned (SYN-19/80) | — |
| FR-022 / FR-027 | Probability with uncertainty; immutable forecasts | 07, 18 | PlanLadder, Confidence card | `forecasts` | Planned (SYN-22) | — |
| FR-024 / FR-025 | Executable YES/NO, depth-weighted EV after costs | 07, 12, 14 | VenueActionRow, EntrySheet | `/paper/preview` | **Implemented** (domain EV, book walk) | `ev.test.ts`, `trading.test.ts` |
| FR-040–047 | Scalp: TP/SL/max hold, no resolution conversion | 11, J4 | PlanLadder (scalp), scalp banner | — | Scalp round-trip implemented; scalp signals planned | `ev.test.ts` (scalp), E2E scalp gate |
| FR-050–057 | Paper state machine, ledger, limits, P&L | 12, 15, 16, 17 | EntrySheet, LimitMeter, Timeline | `/paper/*`, `/portfolio` | **Implemented** | `trading.test.ts`, `position.test.ts`, mutation check |
| FR-061 | Explain accepted/rejected orders | 12, 23 | GateChecklist | preview / 422 RISK_REJECTED | **Implemented** | `trading.test.ts` rejects |
| FR-063 / FR-096 | Model quality; all published signals tracked | 18, J7 | Reliability chart, cohorts table | `/analytics/forecasts` | Scoring engine implemented; storage planned | `scoring.test.ts` (11) |
| FR-064 / FR-092 | Alerts: version-aware, opt-in, never execute | 19, 21, J5 | Alert list, Switch | `/alerts` | Planned (SYN-84) | — |
| FR-066–073 | TDR before submission; lifecycle; exports | 17, J3, J6 | Timeline, integrity badge | `/reports/*` | **Implemented** (PDF pending) | `reports.test.ts`, `trading.test.ts` (mutation-checked) |
| FR-080 / FR-078 | Data rights fail closed; unavailable state | 07 (unavailable row), 13, 22, 23 | VenueActionRow (unavailable), rights badge | `rightsState` | Rights gate **implemented**; UI state planned | `rights.test.ts` |
| FR-085 | Versioned immutable signals | 07, 10 | Timeline, version badges | `/signals/:id/versions/:v` | Planned (SYN-78) | — |
| FR-086 | Actionable entry/exit/stop/expiry or NO_TRADE reason | 06, 07, 11 | PlanLadder, StateBadge | signal API | Planned | — |
| FR-087 | Match grades; Related/Unverified never actionable | 07 venue rows | MatchGradeBadge | venue matches | Planned (SYN-81) | — |
| FR-088 | Listing found ≠ eligible ≠ executable | 07 AccessTriad, 22 | AccessTriad | — | Design complete; planned | — |
| FR-089 / FR-091 | Underlying data separate by product; volume = evidence | 09 | Underlying charts (one axis each) | `/signals/:id/underlying` | Planned (SYN-79) | — |
| FR-093 | Mobile-first responsive web; PWA install/offline deferred | All mobile screens, 07 doc | Tab bar, bottom sheet | — | Mobile-first responsive web implemented; PWA install/offline outside current MVP (Build 4: code behind `PWA_ENABLED`, default off) | Mobile E2E 390 px; `staging-gate.spec.ts` PWA-off and kill-switch tests |
| FR-094 | Paper entry frozen to signal version | 12, J3 | EntrySheet frozen notice | entry v2 | Planned (SYN-85) | — |
| FR-097 | Per-venue action plans, never copied | 07, 12 | VenueActionRow per venue | venue-actions | Planned (SYN-89) | — |
| owner identity direction (22 Nov, unnumbered) | Custom sessions + email verification + Resend | 01–03, 20 | — | verify-email | Sessions implemented; verification planned | — |
| Venue auth model | SYNODOS login ≠ venue login; no venue passwords; future connections scoped, no withdrawal | 01 copy, 20/22 disabled slot | Callout, disabled button | none in MVP | See the identity and venue-authorization audit | See that audit's tests |
