# 08 — Engineering handoff: existing APIs, required capabilities, gaps

**Status note (24 November 2026):** This handoff was authored as a pre-implementation design baseline on 22 November. PR #1 has since been merged. PR #5 has implemented the synthetic Observe + Paper signal loop described below: signal feed/detail, immutable versions, venue matching/actions, signal-linked paper entry/report, watchlist, in-app/browser alerts and synthetic performance/scoring. PR #5 is open/unmerged and not deployed. The remaining requirements below must be read against that implementation status; PWA install/offline, Web Push and email are not current MVP scope.

## 1. Screen → API map

| Screen | Exists (PR #1) | Required (new) |
| --- | --- | --- |
| Auth | `POST /auth/register`, `/auth/login`, `/auth/logout`, `GET /auth/session`, reset request/confirm, change | `POST /auth/verify-email/request`, `POST /auth/verify-email/confirm` (single-use, expiring, revocable tokens), `email_verified_at` gate on paper and alert endpoints (owner identity direction (22 Nov, unnumbered)). Resend adapter behind `MAIL_TRANSPORT=resend` |
| Onboarding | `PUT /settings/preferences` (time zone, TIF) | `user_settings.mode` (`OBSERVE`/`PAPER`), `region`, region allowlist check, onboarding-completed flag |
| Home | `/portfolio`, `/reports`, `/decisions` | `GET /home/summary` (counts by signal state, alerts unread, limit usage), or client composition |
| Signals feed / detail | **Exists in PR #5 (synthetic)**: feed, detail, versions, venue actions, evidence/underlying views | Remaining: rights-cleared real-provider coverage and any later licensed source adapter |
| Watchlist | **Exists in PR #5**: user-scoped watchlist APIs and UI | Future enhancements only if new requirements are approved |
| Paper entry from signal | **Exists in PR #5**: signal/action version is frozen into the report snapshot; report commits before simulator submission | Live execution remains absent; real-data availability and model validation remain blocked |
| Markets | `GET /markets`, `/markets/:id`, `/markets/:id/history` | Add `signalIds`, `rightsState` |
| Portfolio | `GET /portfolio` | Drawdown series; per-strategy budget usage; `SETTLEMENT` ledger entries |
| Reports | `GET /reports`, `/reports/:id`, JSON/CSV exports, `POST /paper/reports/:id/exit` | `SETTLED` status, a settlement event, the signal link; PDF later |
| Performance | **Exists in PR #5 on synthetic data**: persisted forecasts/resolutions, scoring/replay and performance view | Real licensed data, representative resolved outcomes and genuine calibration are not available; synthetic scores are diagnostics only |
| Alerts | **Exists in PR #5**: opt-in in-app inbox and browser Notification API, version/kind-aware dedupe and rate limits | Web Push, email and SMS are deferred; browser notifications are not a Web Push service |
| Settings → venue connections | — | **Not in this release.** The disabled slot only; see [venue-account-authorization.md](../venue-account-authorization.md) |

## 2. Backend capabilities the design depends on (WP4 order)

1. **Durable job outbox + worker** (ADR-005 next step). This is the prerequisite for settlement, alert fan-out, the reconciler move and the mail outbox.
2. **Immutable forecasts** (SYN-22): one record per probability preview or entry, and per published probability signal version.
3. **Synthetic resolution + idempotent settlement** (SYN-32): settles positions, closes forecasts and writes SETTLEMENT ledger rows.
4. **Scoring read model** (SYN-24), reusing `packages/domain/src/scoring/forecast.ts` unchanged.
5. **Signal registry** (SYN-78) with versioning, then venue matching (SYN-81) and venue actions (SYN-89). All on synthetic fixtures.
6. **Alerts** (SYN-84): in-app first; PWA push after a security review.
7. **Email verification + Resend** (owner identity direction (22 Nov, unnumbered)). The DPA must be reviewed before any real email is sent.

## 3. Frontend implementation notes

- Port the tokens into `globals.css` and keep existing class names where possible, because the E2E selectors depend on accessible names, not classes.
- Build components in `apps/web/src/components/`: StateBadge, MatchGradeBadge, PlanLadder, VenueActionRow, AccessTriad, GateChecklist, EntrySheet, LimitMeter, Timeline, Chart primitives.
- Server components fetch through the existing runtime proxy (`serverApiHeaders`). No new client secrets.
- Self-host Inter via `next/font/local`. The CSP needs no font-src change.
- Add axe checks and mobile-viewport E2E projects (Pixel 7, iPhone 14) to Playwright.

## 4. Known design debts / open questions

- **D-1:** keep or remove the "Own thesis" user-estimate track (see 01, I-1). This needs an owner decision.
- PDF export (A-4) stays disabled with an explanation.
- The kill switch needs an operator surface (internal admin), which is not designed here.
