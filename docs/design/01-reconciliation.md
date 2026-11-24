# 01 — Product reconciliation (WP2 input)

Sources, read on 22 Nov 2026:

- Notion 01 PRD v0.2, FR-001…FR-097
- Notion 17 Signal Intelligence & Venue-Mapped Paper Trading Specification
- Notion 14 Decisions: DEC-016 confirmed, DEC-011 working direction
- Notion 19 MVP Scope & Documentation Reconciliation Audit
- Notion 13 Trade Decision Reports
- The repository at PR #1 head: routes, API and screens

**Status update (24 November 2026):** The table below records the PR #1 baseline on 22 November; it is not the current implementation state. Open PR #5 now implements the synthetic Signal Registry/version lifecycle, venue matching and `SignalVenueAction` plans, signal-linked paper entry/report freezing, synthetic settlement/scoring/replay, in-app/browser alerts, and the responsive signal/performance UI. PR #5 current head is `02f67e50178d424e5f4daa90849c8f7490c9abcd`; hosted CI run [45456750761](https://github.com/Flux-web3/Synodos/actions/runs/45456750761) passed. PR #5 remains open/unmerged and is not deployed. All data remains synthetic; models are experimental and uncalibrated; no live order path or venue account connection exists. PWA install/offline and Web Push remain outside the current MVP.

## 1. What the product must be (canonical)

The product is a **mobile-first responsive web application** with **Observe and Paper modes only** (DEC-016). PWA installation/offline is not current MVP scope. Its
core object is a **versioned, immutable signal** (Probability/value or Price scalp). Each signal is mapped
to venue listings with explicit match grades, and each Exact or reviewed-Equivalent listing carries its own
**SignalVenueAction**: venue-specific entry, exit, stop, max-hold and costs.

Every signal must answer five questions (spec 17 §1):

1. What is forecast?
2. Why is SYNODOS signalling?
3. What are the exact entry, exit, invalidation and expiry conditions?
4. Which venues list a matching contract?
5. How did it perform in a disclosed paper simulation?

## 2. What the repository does today

| Area | PR #1 baseline (22 Nov 2026) | Gap at that baseline |
| --- | --- | --- |
| Primary object | **User-entered trade idea**. The user types their own probability in the Probability workspace or a scalp plan in the Scalp workspace | No signal registry, signal versions, venue matching or SignalVenueAction (SYN-78, 81, 82, 89) |
| Market discovery | Market list and detail over synthetic markets | Becomes the secondary Observe surface; the primary surface is the signal feed |
| Paper trading | Fully working: report before submission, fills, exits, ledger, reconciler | Must accept a **signal version + venue action** as its input and freeze both (SYN-85) |
| Reports | TDR detail, history, decision log, JSON/CSV | Link to signal version; add SETTLED; add PDF later (A-4) |
| Portfolio | Cash, positions, ledger, unrealized at executable bid | Drawdown, strategy budgets, limit meters |
| Performance | **Does not exist** (scoring engine in the domain package only) | Forecast records, synthetic resolution, scoring read model (SYN-22/24/86) |
| Alerts | **Do not exist** | In-app alert centre; PWA push later (SYN-84) |
| Onboarding | Register leads straight to the dashboard | Email verification (owner identity direction (22 Nov, unnumbered)), mode choice, region, time zone |
| Mobile | Responsive, but a desktop-first shell | Bottom tab bar, bottom sheets, a PWA manifest |

## 3. Inconsistencies challenged (not silently implemented)

| # | Inconsistency | Evidence | Design position | Owner decision? |
| --- | --- | --- | --- | --- |
| I-1 | The spec says "a user can paper-enter **only** against a published signal version" (17 §8; FR-094). Yet the shipped app's core feature is **user-estimate** paper trades | `apps/web/src/app/(app)/probability`, `scalp` | Keep user-estimate trades as a separately labelled **"Own thesis"** track: secondary entry point, distinct badge, scored as the `USER_ESTIMATE` cohort. Signal-linked entry is primary. Rationale: they are already built and tested, they produce scoreable forecasts, and the user's own estimate is research, not advice. If you disagree, the design simply removes the entry point | **Yes — D-1** |
| I-2 | The owner's instruction labelled identity, milestone and branch-protection decisions DEC-012/013/014, which **collide** with existing Notion DEC-012 (scalp aggressiveness), DEC-013 (builder fee) and DEC-014 (payment processor) | Notion 14 | Record them as **unnumbered owner working directions (22 Nov)** — no new DEC IDs are invented; canonical numbering is preserved (correction made in WP3; an earlier draft used owner identity direction (22 Nov, unnumbered)/019/020) | Owner may assign official IDs |
| I-3 | The PRD onboarding asks the user to "choose Observe or Paper". Nothing defines what Observe hides | PRD §Core user journeys | Mode is an **account setting**. Observe hides paper entry and exit actions, replacing them with an explanation, and keeps every read surface. Switching mode never alters existing reports | No (design default) |
| I-4 | Signal state `ACTIVE_PAPER` is **per-user**, but signals are shared objects | Spec 17 §5 | Display the signal's global state (WATCH, ENTRY_TRIGGERED …) and overlay the user's relation separately ("You hold a paper position"). `ACTIVE_PAPER` and `CLOSED_PAPER` are presented as user overlays, not global states | Engineering decision; recorded in the handoff |
| I-5 | The mobile tab bar has room for 5 items, but there are 7 top-level areas | IA | Home · Signals · Markets · Paper · More (Performance, Alerts, Settings). Alerts is also on the top bar | No |
| I-6 | Venue names in mock data: showing real venue brands next to synthetic prices could read as real data | `CLAUDE.md` rule; DEC-015 | Synthetic venues are named "Synthetic Venue Alpha/Beta/Gamma". Real venues appear **only** in "rights not cleared — data unavailable" states, with **no** prices | No |
| I-7 | Email verification (FR-001) is not implemented, and MFA is a pre-beta requirement | owner identity direction (22 Nov, unnumbered) | Verification is designed in (blocked states: Observe allowed, paper and alerts locked). MFA is shown as "planned — not available", never as implemented | No |

## 4. Constraints the design enforces

- Every screen carries the **SYNTHETIC DATA · PAPER ONLY** trust bar, and every paper surface carries the PAPER badge. Neither is dismissible.
- There are no controls that suggest live execution:
  - no "Buy" or "Sell" without the "paper" qualifier;
  - no venue "connect account";
  - no deposit language.
- Every listing shows three access states separately:
  - Listing found;
  - Your eligibility (not verified);
  - Order executability (not tested).
- When rights are missing or data is stale, the design shows an explicit unavailable state. **No inferred numbers.**
- YES and NO prices are measured independently. NO is never displayed as 1 − YES.
- Numbers use decimal strings, tabular figures and an explicit sign; money is never coloured without a sign.
