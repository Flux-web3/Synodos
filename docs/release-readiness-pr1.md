# PR #1 — Final independent review and release-readiness assessment (WP1)

> **Outcome (recorded 23 Nov 2026):** the owner merged PR #1 on 22 Nov 2026 at 21:15 UTC as `e61fe8b`. Post-merge `main` CI passed ([run 45071095762](https://github.com/Flux-web3/Synodos/actions/runs/45071095762)). Branch protection was **not** active at merge and is still not active. Later WP3 work (migration 0009, the client-IP chain, verification scripts) is **not** part of PR #1.

**Date:** 22 Nov 2026
**Baseline reviewed:** `5a257c1` (hosted CI run 45064037567, 3/3 green), 169 files
**Result commit:** the WP1 fix commit that follows this document on `ccr-96db0a47-351uhr`; its hosted
run is reported on the PR.

**Method:**

- Line-by-line reading of every security-, money- and data-integrity-bearing path:
  - the paper service and evaluation, the risk service, data rights, capability and the state machine;
  - auth, sessions, CSRF and proxy-secret hooks;
  - the web proxy and CSP;
  - migrations 0001–0007, grants and startup checks;
  - report service, exports and CSV;
  - config, mailer and CI.
- Every claim was then exercised against PostgreSQL 16 with real role privileges.
- Each fix has a regression test that was **mutation-checked**: removing the fix makes the test fail.

Classification:

- **Defect:** confirmed wrong behaviour, fixed here.
- **Recommendation:** improvement, not a defect.
- **Accepted risk:** known, documented, with a trigger for revisiting.

## 1. Confirmed defects (fixed in this package)

| ID | Sev. | File:line (at `5a257c1`) | Evidence | Actual impact | Correction | Regression test |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | **High** | `apps/api/migrations/0007_least_privilege.sql:23-25,36-37` | The runtime role held table-wide `UPDATE` on `orders`, `positions`, `portfolios`, `users`, `sessions`, `trade_reports`. As `synodos_app`, `UPDATE orders SET quantity = 1, limit_price = 0.01, side = 'SELL'` and `UPDATE positions SET user_id = …` succeeded | A compromised or buggy runtime (SQL injection, logic bug) could rewrite executed order economics, move a position to another tenant, or change a portfolio's owner or starting cash. The triggers only protected append-only tables and report identity, so the audit trail would no longer agree with the orders it describes | **Migration 0008**: column-level `UPDATE` grants limited to the columns the application maintains. New guard triggers: order identity and terms immutable, terminal statuses final, `filled_quantity` monotonic, no deletes; position identity immutable and closed positions final; portfolios immutable. The triggers bind **every role, including the owner** | `db.test.ts` "runtime role cannot rewrite order terms…", "lifecycle guards bind every role…", "a closed position is final…" |
| R2 | Medium | `apps/api/src/db/startupChecks.ts:21` | `pg_get_userbyid(relowner) = current_user` only detects the owner itself. A runtime role granted membership in the owner role (e.g. `GRANT synodos TO synodos_app`) passed the check while being able to `DISABLE TRIGGER` | The fail-loud deployed startup check could be satisfied by an over-privileged role, defeating D3 | Use `pg_has_role(current_user, relowner, 'MEMBER')`. Also reject a runtime that can `UPDATE orders.quantity` or `positions.user_id` | `db.test.ts` "a role that inherits the owner is rejected…" (LOGIN role `synodos_owner_member`, test clusters only) |
| R3 | **High** (Supabase only) | `0007_least_privilege.sql:46-55` | The revocation covered only objects existing at migration time, did not touch `service_role`, did not remove schema `USAGE`, and left default privileges in place. Supabase's default privileges re-grant `anon`/`authenticated`/`service_role` on every new table. Emulated locally: after `ALTER DEFAULT PRIVILEGES … GRANT ALL ON TABLES TO anon…`, a new table was readable by `anon` | On Supabase, any table added by a later migration would be exposed through the Data API until someone noticed. This is the exposure DEC-011 told us not to assume was safe | `apply_app_grants()` (re-run after every migration) now revokes table, sequence and function privileges, **default privileges** and schema access from `anon`, `authenticated` and `service_role` | `db.test.ts` "Supabase Data API roles have no access, now or on tables created later". It emulates Supabase defaults, applies the lockdown and creates a table afterwards. **Still unverified on a real Supabase project**: see the WP3 lockdown checklist |
| R4 | Low | `apps/api/src/auth/service.ts:265-301` | `confirmPasswordReset` ran argon2id **before** checking the token. A failure of the `PASSWORD_CHANGED` mail after the reset committed returned 500 | (a) Invalid tokens cost a full hash each (CPU amplification within the rate limit). (b) The user was told the reset failed when it had succeeded, which invites retries and support load | Validate the token first (re-checked under lock). The post-commit notification is best effort, and a failure is audited as `auth.notification_failed` | `auth.test.ts` "an invalid token is refused before hashing, and a failed notification does not fail a committed reset" |
| R5 | Low | `apps/web/src/app/api/[...path]/route.ts:39` | `PATH_SEGMENT` accepted `.` and `..` | Not exploitable today: every API route is at the root, so normalisation cannot reach anything unreachable. It is a latent re-targeting primitive if the API is ever mounted under a prefix | Dot segments are refused | Covered by review. There is no reachable behaviour to assert, because browsers normalise dot segments before sending |

Fixture changes caused by R1 (not test weakening): two auth tests set `sessions.absolute_expires_at`
and `password_reset_tokens.expires_at` **as the runtime role**. The runtime correctly lost those
privileges, so those fixtures now use the owner pool. The assertions are unchanged.

## 2. Recommendations (not defects)

| ID | Area | File:line | Observation | Recommendation | When |
| --- | --- | --- | --- | --- | --- |
| C1 | Client IP / rate limiting | `route.ts:52-53`, `apps/api/src/app.ts:59` | The web proxy forwards the incoming `X-Forwarded-For`. The API trusts `TRUST_PROXY_HOPS` hops. For Vercel → Render the correct value is expected to be **2** (Render edge + Vercel function egress); the staging boot drill used 1. Wrong values give either one shared IP for all users or spoofable IPs | Prefer an explicit header: the web proxy sets `x-synodos-client-ip` from Vercel's trusted client-IP header, and the API reads it only on proxy-authenticated requests. Until then, verify the hop count during the staging benchmark | WP3 / first staging week |
| C2 | Supply chain | `.github/workflows/ci.yml:38-40,76,101-103,113,80` | Actions pinned to major tags; gitleaks image pinned to a tag, not a digest | Pin to full commit SHAs and an image digest, managed by Dependabot. **This session cannot resolve SHAs:** GitHub access here is limited to this repository. It is an owner/maintainer task with exact steps in [ops/branch-protection.md](ops/branch-protection.md) §3 | Before staging |
| C3 | Auth | `auth/service.ts:94` | Registration returns 409 for an existing email (account enumeration) | Move to "check your email" once email verification exists (owner identity direction (22 Nov, unnumbered)) | WP4 (email verification) |
| C4 | Auth | `auth/service.ts` (reset request) | A reset request for an existing account does extra DB and mail work, which is a timing signal | Enqueue the reset mail through the job outbox (WP4) so response time is constant | WP4 |
| C5 | Rate limiting | `app.ts:71` | In-memory store; per-instance only | Shared store (Postgres or Redis) before more than one API instance | Before scaling |
| C6 | MFA | — | Not implemented (by decision) | Evaluate before private beta. **Not claimed anywhere as implemented** | Pre-private-beta |

## 3. Accepted risks

| ID | Risk | Why acceptable now | Revisit trigger |
| --- | --- | --- | --- |
| A1 | Between `execute()` and recording, the order sits in `AUTHORIZED`. The reconciler can expire it if the simulation outlives `ORDER_AUTHORIZED_TTL_MS`, and the late result is then refused (`OrderStateConflictError`). This path is tested | The paper simulation is synchronous and sub-millisecond; refusing a late result is the safe outcome | The worker/outbox design (WP4) moves to an explicit `SUBMITTING` lease |
| A2 | The synthetic data-rights policy expires `2027-12-31` (`packages/venues/src/registry.ts:204`). After that, every mock trade is refused | Intentional: it forces a deliberate review of the synthetic-data policy (fails closed) | Calendar reminder before expiry |
| A3 | Single API instance (in-process reconciler, in-memory rate limit) | Staging is internal-only | Before horizontal scaling |
| A4 | No RLS. Tenant isolation is in the service layer plus cross-tenant tests | Every user-owned query is scoped and tested; the runtime role cannot bypass grants | Before external users (private beta) |

## 4. Areas reviewed with no defect found

- **Paper only:**
  - `CHECK (mode = 'PAPER')` exists on portfolios, reports and orders;
  - `venues.execution_eligible` is `CHECK = false`;
  - there is no live adapter, flag or env var (repository grep for `LIVE` in non-test code returns nothing);
  - the risk service fails `MODE_PAPER_ONLY` for anything else.
- **Report before submission:** `paperService.ts:222-320` (Transaction A) precedes `executeAndRecord` (`:323`). Re-mutation-checked earlier: 3 tests fail when violated.
- **Decimals:**
  - every monetary write passes `assertAccountingScale`;
  - average-cost release is rounded once, and the final unit releases the residual;
  - the only `toNumber`/`Number` uses are counts, indices and times.
- **Risk and fail-closed:** missing inputs add failing checks (`missing()`); quote age must be ≥ 0 and ≤ max; unknown fee schedules reject; capability violations reject.
- **Data rights:**
  - every real venue is non-ALLOW by default;
  - `GRANTED` additionally requires a written reference, an effective date and an expiry;
  - derived uses take the most restrictive outcome.
- **Tenant isolation:**
  - report, decision, portfolio and export queries are keyed by `user_id`, or follow an ownership check (`reports/service.ts:88`);
  - idempotency keys are per user.
- **Exports:** CSV formula-injection neutralisation (`reports/csv.ts`); the user id is redacted; exports are audited.
- **Sessions and CSRF:**
  - 256-bit tokens, stored hashed;
  - `__Host-` cookies;
  - sliding idle expiry capped by absolute expiry;
  - revocation on logout, reset and change;
  - custom header plus Origin check; no CORS.
- **Proxy secret:**
  - timing-safe comparison;
  - exact-path health exemptions (`/health?x` is *not* exempt, so it is stricter);
  - required when deployed.
- **Deployment failure behaviour:** verified on the built artifact (unmigrated DB, owner role, missing secret, build newer than DB: all exit 1).
- **Dependencies:** `pnpm audit --audit-level high` reports no known vulnerabilities; the lockfile is frozen in CI.

## 5. Branch protection (owner branch-protection direction (22 Nov, unnumbered))

**Not active.** Attempting it returned
`HTTP 403 — Write access to this GitHub API path is not permitted through this proxy`, for both
`PUT /branches/main/protection` and `POST /rulesets`. A read confirms `main` is unprotected and has
no rulesets. The exact settings and an importable ruleset are in
[ops/branch-protection.md](ops/branch-protection.md) and
[ops/github-main-ruleset.json](ops/github-main-ruleset.json). Only the owner can apply them.

## 6. Recommendation

**Ready to merge once the WP1 fix commit shows 3/3 green hosted checks**, subject to the owner applying
branch protection first, or immediately after the merge.

No release-blocking defect remains open. The High findings R1 and R3 are fixed and tested; R3 still
needs verifying on a real Supabase project before staging traffic (WP3 gate). Merging does not deploy
anything.
