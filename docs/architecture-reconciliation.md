# Architecture and scope reconciliation — 22 November 2026

**Status: recommendations only.** None of these decisions is approved. Nothing was switched, provisioned
or rewritten. Sources:

- Notion 14 (DEC-011, DEC-016, DEC-017, read 22 Nov 14:37)
- Notion 19 (MVP Scope & Documentation Reconciliation Audit, 14:43)
- Platform Architecture (3 Nov, corrected 14:40)
- Supabase vs Render review (3 Nov)
- ADR-004, ADR-005, ADR-012 in this repository

## 0a. Vercel + Supabase reassessment (23 Nov 2026, later): current

## 0b. Signal-to-Paper implementation update (24 Nov 2026)

The signal-led Observe + Paper scope recorded in DEC-016 is now implemented on synthetic fixtures in open, unmerged PR [#5](https://github.com/Flux-web3/Synodos/pull/5), stacked on open PR [#4](https://github.com/Flux-web3/Synodos/pull/4). PR #5 current head is `02f67e50178d424e5f4daa90849c8f7490c9abcd`; hosted CI [45456750761](https://github.com/Flux-web3/Synodos/actions/runs/45456750761) passed all three required jobs on that exact head. The implementation-code test snapshot on earlier head `d888846` passed [45395168486](https://github.com/Flux-web3/Synodos/actions/runs/45395168486). Neither PR is merged or deployed.

Delivered in PR #5: immutable Signal Registry/version lifecycle; Exact/reviewed-Equivalent/Related/Unverified matching; venue-isolated SignalVenueAction plans; synthetic underlying and venue fixtures; current-rights revalidation at display, alert and paper-entry time; in-app/browser alerts; signal-linked paper entry with report-before-submit; system-attributed exits; synthetic settlement; forecast scoring and look-ahead-guarded replay; signal feed/detail, watchlist and performance UI. Data remains synthetic; forecasts are experimental and uncalibrated; scoring is diagnostic only. There is no live route, venue write client, signer, venue account connection, custody or dormant live path. Commercial data rights and jurisdictional classification remain unresolved. PWA installability/offline, Web Push and email are not part of the current MVP.

The 22–23 November architecture analysis below remains as decision history. Its status statements are superseded where this addendum records later implementation evidence; DEC-011 remains Open and the hosted target remains local-only under the $0 constraint.

- **Founder direction:** Vercel + Supabase + GitHub (the FortaFlow pattern); $0; external testers; Render
  not required.
- **Target:**
  - one Vercel project with the Fastify API in-process behind the same-origin proxy;
  - Supabase PostgreSQL through the Supavisor transaction pooler;
  - GitHub Actions.

  Implemented and locally tested
  ([decision](ops/staging-architecture-decision.md), [ADR-014](adr/014-zero-cost-staging-topology.md)).
- **Blocked at $0:**
  - Vercel Hobby is "non-commercial personal use only";
  - both Supabase free-project slots are used by FortaFlow Org;
  - there is no free hosted email.
- **Working mode** until the founder decides: local-only staging.
- **Supabase Auth is not adopted.** Custom sessions remain. There is no architectural benefit that
  justifies a migration, and the Data API stays disabled.

## 0. WP3 zero-cost correction (23 Nov 2026) — superseded by §0a

- **Binding founder constraint:** internal staging and the current phase cost **exactly $0**.
  - The 22 Nov recommendation (Option B, Render PostgreSQL, about $33/month) and every paid scenario are
    **withdrawn**.
  - Options A and B in §2 below are kept **only as history**. Neither is requested.
- **Engineering recommendation for DEC-011 (founder decides):**
  - **Hosting:** one **Render Free** web service runs the web app and the API (the API on loopback only).
  - **Database:** **Neon Free** PostgreSQL 16.
  - **Fallbacks:** **local-only** staging, or **Supabase Free** after its real-project verification.
  - Evidence and comparison: [ops/staging-architecture-decision.md](ops/staging-architecture-decision.md),
    [ADR-014](adr/014-zero-cost-staging-topology.md).
- **Vercel is no longer in the staging path.** Hobby is excluded by its terms, and Pro costs money.
  Cloudflare Pages/Workers Free cannot run the server-side proxy, CSP nonces and session checks without
  weakening them.
- **Email:** hosted email is disabled under $0. No domain, no provider and no reuse of the FortaFlow Resend
  key. The API and UI now state that password-reset email is unavailable.
- **Supabase lockdown work (0007–0009, the verification package) is retained.**
  - It is harmless on Neon: the Data API role checks report INFO when the roles don't exist.
  - It is mandatory if Supabase becomes the fallback.
  - The regression tests are unchanged and still run in CI.
- **Unchanged from 22 Nov:**
  - DEC-003A/003B, DEC-004 and DEC-005 do not change the Observe + Paper release.
  - The invented IDs DEC-018 to DEC-020 stay withdrawn.

## 1. What changed in Notion after Sprint 0

| Change | Effect on this repository |
| --- | --- |
| **DEC-016 confirmed**: MVP is a signal-led, mobile-first responsive web application with **Observe and Paper modes only**. PWA installation/offline support is outside the current MVP. No live execution, customer venue-account connection, venue authorization, wallet signing or custody in this release; the application does have its own SYNODOS-account login | Consistent with ADR-010 and the code (no live path exists). SYNODOS application identity is distinct from the user's existing prediction-market account. The longer-term product direction includes user-authorized venue connections and permitted trade/order execution through venue-approved APIs, delegated authorization or wallet signing, without venue passwords or withdrawal/transfer authority. See [venue account authorization model](venue-account-authorization.md). The product centre of gravity moves from "user-entered trade ideas" to **system-generated, versioned signals** mapped to venue listings (`SignalVersion`, `SignalVenueAction`; Notion 17). Sprint 0 built the initial paper-trading and reporting foundation. As at this 22 Nov snapshot, **the signal registry did not yet exist**; PR #5 subsequently implements the signal registry and paper loop (see §0b). |
| New backlog items SYN-78 to SYN-89 (signal registry, crypto data pipeline, threshold contracts, venue matcher, evaluators, responsive web workspace, alerts, signal↔paper integration, outcome scoring, rights items; PWA install/offline deferred) | Plan in [next-sprint-plan.md](next-sprint-plan.md). SYN-87/88 are Blocked (legal/data rights), so all signal work proceeds on synthetic/replay fixtures |
| DEC-017 (underlying crypto data provider) opened | No provider integrated. The mock remains SYNTHETIC |
| Platform architecture: Supabase PostgreSQL is the proposed hosted database; SYNODOS-owned sessions remain the current identity model, Supabase Auth is not adopted, and PostgreSQL RLS is deferred | ADR-004 and ADR-012: tenant isolation currently relies on service-layer `user_id` scoping and negative tests; RLS is a future defence-in-depth control, not an implemented control. **DEC-011 remains Open** |
| Duplicate provider-rights database marked NON-CANONICAL (not deleted) | No repository impact |

## 2. DEC-011 — hosting and database (Open)

**Current position — 25 November 2026:** the proposed target is one Vercel project serving Next.js with the Fastify API embedded in-process behind the same-origin `/api` proxy, Supabase PostgreSQL through Supavisor transaction mode (`:6543`), and GitHub Actions CI. This supersedes the earlier Render API/worker and Neon staging proposals. PR #3's embedded architecture is merged; PR #4's hosting-gate hardening and PR #5's Signal-to-Paper implementation remain open and unmerged. PR #5 is synthetic-data/paper-only. Nothing is deployed or provisioned.

Hosted staging remains blocked under the founder's $0 constraint: Vercel Hobby is non-commercial, the account-wide Supabase Free project slots are occupied, and no SYNODOS-approved sender/domain is configured. DEC-011 remains Open. Current work is local and CI only. Supabase PostgreSQL is a target, not a deployed project; Supabase Auth is not adopted; tenant isolation is service-layer `user_id` scoping; RLS is deferred, and real-project roles, TLS, pooler and Data API settings remain unverified. See ADR-014 and the staging operations documents.

**Historical options matrix — pre-23 November reassessment only (superseded; not current candidates):**

| Option | For | Against |
| --- | --- | --- |
| **Historical A. Vercel web + Render API/workers + Supabase PostgreSQL** (superseded) | Managed Postgres with PITR add-on. Supabase Auth and RLS are available later. Matches the documented recommendation | Two vendors on the data path (Render ↔ Supabase latency; Supavisor session-mode connection limits). The Data API must be locked down (migration 0007 revokes `anon`/`authenticated`; **unverified on Supabase**). Cross-vendor egress |
| **Historical B. Vercel web + Render API/workers + Render PostgreSQL** (superseded) | One vendor for API, workers and DB: private network, simpler connections, no exposed Data API | No managed auth or RLS tooling. Notion requires a benchmark/ADR before choosing it |
| **Historical C. Defer** (pre-reassessment snapshot) | Nothing to pay for yet. The code runs unchanged on A or B | Staging cannot exist until decided |

**Historical (22 Nov, superseded by §0):** approve **A for staging only**, on the free or lowest tier, behind an explicit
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

Its remaining gaps are email verification, MFA and a production mailer. Per-account lockout is also a documented residual gap. Distributed PostgreSQL rate limiting was implemented in migration 0011 and verified in the PR #4 hardening/CI work; do not list it as outstanding.

| Option | For | Against |
| --- | --- | --- |
| **Keep custom sessions** (recommended for MVP and private beta) | Already working and tested. No tokens in the browser. Portable across A and B. Revocation is immediate | Email verification, MFA and the mailer must be built: Resend adapter, a verification-token table and a TOTP flow. That is roughly one sprint of work |
| **Adopt Supabase Auth** | Email verification, OAuth, MFA and the mail flow come managed. Pairs with RLS via `auth.uid()` | Rewrites the auth layer and tests. Couples identity to option A. Moves to JWTs with their revocation semantics. Migrating existing users requires verifying that the stored argon2id hash format can be imported (**not verified**). It is a significant architecture change, so it needs approval |

**Current direction:** keep SYNODOS-managed sessions. Email verification and MFA remain pre-beta hardening items. A production mail adapter/sender is not selected or configured; Resend is only a candidate and any sender/domain requires separate approval and appropriate processor terms. Never reuse FortaFlow credentials. Revisit Supabase Auth only if OAuth or SSO becomes a requirement. If Supabase is approved for the database, RLS can be added without Supabase Auth by setting a per-request `app.current_user_id` GUC from the authenticated API session. RLS is deferred and is not part of the current implementation; service-layer tenant scoping and negative tests are the current controls.

## 4. Sprint scope (decision A-3)

Sprint 0 pulled forward foundations from Sprints 1–6:

- SYN-8, 9, 10: auth, schema, adapter contract
- SYN-25, 27, 28, 29: EV and fees, paper simulator, costs, RiskService
- SYN-51, 52, 56, 57: reports

DEC-016 re-sequenced the work toward signals. The pre-build milestone in [next-sprint-plan.md](next-sprint-plan.md) is now a historical plan: its synthetic Signal-to-Paper scope (PostgreSQL outbox, immutable signals and venue actions, paper entry/report linkage, synthetic settlement, scoring/replay and performance view) is implemented on open, unmerged PR #5. Do not schedule that scope again as unstarted work. Current PR #5 head `02f67e50178d424e5f4daa90849c8f7490c9abcd` passed hosted CI run [45456750761](https://github.com/Flux-web3/Synodos/actions/runs/45456750761) on all three required jobs; PR #5 remains unmerged and undeployed. Remaining engineering hardening is lease heartbeat, per-claim ownership tokens, graceful worker drain and bounded per-proposition fan-out. Licensed real data, regulatory clearance and real-world calibration remain blocked.

## 5. Decisions needed from the owner

| # | Decision | Recommended | Blocks |
| --- | --- | --- | --- |
| A-1 | DEC-011 stack | **Reassessed (23 Nov):** one Vercel project (in-process API) + Supabase + GitHub. Hosted use blocked by Vercel Hobby terms and Supabase slots → founder decision; local-only meanwhile | Any hosted staging |
| A-2 | Identity | Keep custom sessions. Email verification and a mail provider are deferred by the $0 constraint (reset email honestly disabled) | Private beta |
| A-3 | Next milestone scope | [next-sprint-plan.md](next-sprint-plan.md) | Sprint planning |
| A-6 | Branch protection on `main` and secret manager | Require PR, the 3 CI checks and one review; no force-push | Merge safety |
| — | Mail provider and DPA | **Deferred** ($0 phase; no domain). Do not reuse the FortaFlow key | Email features, private beta |
| — | DEC-009 / DEC-015 / DEC-017 | Unchanged (legal/data) | Any real market data |
