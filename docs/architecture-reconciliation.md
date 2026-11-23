# Architecture and scope reconciliation — 22 November 2026

**Status: recommendations only.** None of these decisions is approved. Nothing was switched, provisioned
or rewritten. Sources:

- Notion 14 (DEC-011, DEC-016, DEC-017, read 22 Nov 14:37)
- Notion 19 (MVP Scope & Documentation Reconciliation Audit, 14:43)
- Platform Architecture (3 Nov, corrected 14:40)
- Supabase vs Render review (3 Nov)
- ADR-004, ADR-005, ADR-012 in this repository

## 0. WP3 update (22 Nov 2026, later)

- **DEC-011 is Open and awaiting the founder's decision.** The owner's 22 Nov instruction gave Option A as
  the *working planning direction*. The WP3 instruction confirms the decision itself is unresolved.
- **WP3 changes the engineering recommendation for internal staging to Render PostgreSQL** (Option B
  below). The reasons:
  - Supabase Auth is no longer wanted (owner identity direction);
  - the Data API is an extra exposure class with real-project verification still outstanding (found
    gap L2, fixed by migration 0009);
  - B costs about $33/month against about $52 for A.

  Full comparison: [ops/staging-architecture-decision.md](ops/staging-architecture-decision.md). Option A
  remains viable once [ops/supabase-security-verification.md](ops/supabase-security-verification.md) passes.
- New founder decisions in Notion 14 since §1 was written:
  - **DEC-003A/003B:** the first venue to give complete written approval is integrated. Kalshi is
    waitlisted.
  - **DEC-004:** per-venue authorization mechanism.
  - **DEC-005:** live product offers Manual (default) or opt-in Autonomous mode. Post-MVP only.
  - None changes the Observe + Paper release.
- Earlier drafts labelled the owner's identity, milestone and branch-protection directions DEC-018 to
  DEC-020. **Those IDs were invented and have been withdrawn.** They are recorded as unnumbered owner
  directions until the owner assigns IDs.

## 1. What changed in Notion after Sprint 0

| Change | Effect on this repository |
| --- | --- |
| **DEC-016 confirmed**: MVP is a signal-led, mobile-first responsive web/PWA with **Observe and Paper modes only**. No live execution, customer venue-account connection, venue authorization, wallet signing or custody in this release; the application does have its own SYNODOS-account login | Consistent with ADR-010 and the code (no live path exists). SYNODOS application identity is distinct from the user's existing prediction-market account. The longer-term product direction includes user-authorized venue connections and permitted trade/order execution through venue-approved APIs, delegated authorization or wallet signing, without venue passwords or withdrawal/transfer authority. See [venue account authorization model](venue-account-authorization.md). The product centre of gravity moves from "user-entered trade ideas" to **system-generated, versioned signals** mapped to venue listings (`SignalVersion`, `SignalVenueAction`; Notion 17). Sprint 0 built the paper-trading and reporting back end that signals will feed. **The signal registry itself does not exist yet** |
| New backlog items SYN-78 to SYN-89 (signal registry, crypto data pipeline, threshold contracts, venue matcher, evaluators, PWA workspace, alerts, signal↔paper integration, outcome scoring, rights items) | Plan in [next-sprint-plan.md](next-sprint-plan.md). SYN-87/88 are Blocked (legal/data rights), so all signal work proceeds on synthetic/replay fixtures |
| DEC-017 (underlying crypto data provider) opened | No provider integrated. The mock remains SYNTHETIC |
| Platform Architecture corrected: Supabase PostgreSQL/Auth/RLS is the **proposed** system of record; Render PostgreSQL is fallback only after a benchmark/ADR | Matches ADR-004 (portable PostgreSQL). **DEC-011 remains Open** |
| Duplicate provider-rights database marked NON-CANONICAL (not deleted) | No repository impact |

## 2. DEC-011 — hosting and database (Open)

| Option | For | Against |
| --- | --- | --- |
| **A. Vercel web + Render API/workers + Supabase PostgreSQL** (Notion default) | Managed Postgres with PITR add-on. Supabase Auth and RLS are available later. Matches the documented recommendation | Two vendors on the data path (Render ↔ Supabase latency; Supavisor session-mode connection limits). The Data API must be locked down (migration 0007 revokes `anon`/`authenticated`; **unverified on Supabase**). Cross-vendor egress |
| **B. Vercel web + Render API/workers + Render PostgreSQL** (fallback) | One vendor for API, workers and DB: private network, simpler connections, no exposed Data API | No managed auth or RLS tooling. Notion requires a benchmark/ADR before choosing it |
| **C. Defer** (current state) | Nothing to pay for yet. The code runs unchanged on A or B | Staging cannot exist until decided |

**Recommendation:** approve **A for staging only**, on the free or lowest tier, behind an explicit
cost-approval step. Treat the first staging week as the benchmark Notion requires: p95 latency from Render
to Supabase on the reconciler and report endpoints, connection counts under Supavisor session mode, and a
restore drill. Switch to B only if those measurements fail.

The code is already portable. ADR-004 holds: no `auth.*` schema and no Supabase extensions. The runtime
role is `synodos_app`, and TLS uses `verify-full` with a pinned CA file. Switching later is a connection
string change plus RLS work.

## 3. Identity — custom sessions vs Supabase Auth (decision A-2, Open)

**Scope distinction:** this section concerns identity for the SYNODOS application only. A user registers and signs in to SYNODOS; this does not authenticate to Polymarket, Kalshi, Opinion or another venue. Future venue-account authorization is a separate integration boundary, not a second username/password login. See [venue account authorization model](venue-account-authorization.md).

The current implementation (ADR-012) is verified by tests and E2E, and has been audited:

- argon2id hashing
- opaque 256-bit server-side sessions, stored hashed
- `__Host-` cookies
- CSRF header plus Origin check
- rotation and revocation
- password reset

Its gaps are email verification, MFA, a production mailer, and distributed rate limiting.

| Option | For | Against |
| --- | --- | --- |
| **Keep custom sessions** (recommended for MVP and private beta) | Already working and tested. No tokens in the browser. Portable across A and B. Revocation is immediate | Email verification, MFA and the mailer must be built: Resend adapter, a verification-token table and a TOTP flow. That is roughly one sprint of work |
| **Adopt Supabase Auth** | Email verification, OAuth, MFA and the mail flow come managed. Pairs with RLS via `auth.uid()` | Rewrites the auth layer and tests. Couples identity to option A. Moves to JWTs with their revocation semantics. Migrating existing users requires verifying that the stored argon2id hash format can be imported (**not verified**). It is a significant architecture change, so it needs approval |

**Recommendation:** keep custom sessions. Add the Resend mail adapter and email verification as the
pre-staging security item. Revisit Supabase Auth only if OAuth or SSO becomes a requirement. If Supabase is
chosen for the database, RLS can still be added without Supabase Auth: set a per-request
`app.current_user_id` GUC from the API session, as ADR-004 already proposes.

## 4. Sprint scope (decision A-3)

Sprint 0 pulled forward foundations from Sprints 1–6:

- SYN-8, 9, 10: auth, schema, adapter contract
- SYN-25, 27, 28, 29: EV and fees, paper simulator, costs, RiskService
- SYN-51, 52, 56, 57: reports

DEC-016 re-sequences the plan toward signals. The recommendation is to stop treating the old Sprint 1–6
sequence (Notion 10, which now marks the 77-item/479-point snapshot as historical) as the plan. Run the
next milestone in [next-sprint-plan.md](next-sprint-plan.md): durable jobs, paper settlement and forecast
or signal scoring. It closes the loop every signal feature depends on (signal, then paper trade, then
resolution, then score) and needs no external rights.

## 5. Decisions needed from the owner

| # | Decision | Recommended | Blocks |
| --- | --- | --- | --- |
| A-1 | DEC-011 stack | **Updated in WP3:** Option B (Render PostgreSQL) for internal staging; A if the founder prefers, after Supabase verification | Any staging environment |
| A-2 | Identity | Keep custom sessions; add Resend and email verification | Staging password reset; private beta |
| A-3 | Next milestone scope | [next-sprint-plan.md](next-sprint-plan.md) | Sprint planning |
| A-6 | Branch protection on `main` and secret manager | Require PR, the 3 CI checks and one review; no force-push | Merge safety |
| — | Resend (mail) account and its DPA | Approve the free tier for staging | Password reset and verification in staging |
| — | DEC-009 / DEC-015 / DEC-017 | Unchanged (legal/data) | Any real market data |
