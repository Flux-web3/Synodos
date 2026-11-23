# WP3 — Zero-cost staging preparation (consolidated report)

> **Reassessment, 23 Nov 2026 (later): Vercel + Supabase + GitHub.** The founder set the preferred stack to
> Vercel + Supabase + GitHub. Render is not a dependency, and external testers are the goal. The Render
> Free + Neon Free topology below is **superseded**.
>
> - **New target:** one Vercel project with the API in-process, plus Supabase and GitHub.
>   - Implemented and locally tested on the reassessment branch.
>   - Hosting is **blocked at $0** by Vercel Hobby's non-commercial terms and by the Supabase free-project
>     slots, which are taken by FortaFlow.
> - See [staging-architecture-decision.md](staging-architecture-decision.md) and
>   [ADR-014](../adr/014-zero-cost-staging-topology.md).
> - **PR #2 engineering kept and reused:**
>   - 0009/0010 and the lockdown scripts;
>   - owner/runtime separation;
>   - the proxy secret;
>   - the argon2 bound, now with a corrected handoff;
>   - reset fail-closed;
>   - readiness;
>   - encrypted backups, now fail-closed on restore;
>   - CI checks;
>   - the procedural release control.
> - The Render Blueprint draft was removed. The launcher now serves local-only staging. The Neon emulation
>   became `provider-emulation-test.sh` (Supabase + Neon).
>
> The remainder of this document records the WP3 work as performed.

**Dates:** 22 Nov 2026 (preparation) and 23 Nov 2026 (**zero-cost correction**)
**Branch:** `ccr-96db0a47-351uhr` on top of merged `main` (`e61fe8b`). It reaches `main` through a new,
separate WP3 pull request.

**Binding constraint (founder, 23 Nov 2026):** the initial staging environment and the current development
phase cost **exactly $0**.

- The paid scenarios produced on 22 Nov (about $33, $40, $59, $138 and $247 a month) are **withdrawn**.
- Nothing in this package needs spending, a card, a trial, a domain or paid email.

**Staging is NOT provisioned.** No account, project, database or service was created at any vendor. No
card was added.

## 1. Deliverables

| Document | Purpose |
| --- | --- |
| [staging-architecture-decision.md](staging-architecture-decision.md) | $0 options compared (five), decision rules, evidence, terms, staging vs production |
| [../adr/014-zero-cost-staging-topology.md](../adr/014-zero-cost-staging-topology.md) | Engineering decision (revised): one Vercel project with in-process API + Supabase |
| [staging-cost-model.md](staging-cost-model.md) | $0 bill of materials, free-allowance budget, card policy, features sacrificed |
| [staging-environment-matrix.md](staging-environment-matrix.md) | Every variable × environment for the single-service topology |
| [staging-operations-runbook.md](staging-operations-runbook.md) | Free monitoring, setup, encrypted backup/restore, release procedure, smoke test, incidents |
| [branch-protection.md](branch-protection.md) §5 | Procedural release control while protection is unavailable at $0 |
| [supabase-security-verification.md](supabase-security-verification.md) | Kept. Applies only if Supabase Free replaces Neon |
| [../staging-readiness.md](../staging-readiness.md), [../architecture-reconciliation.md](../architecture-reconciliation.md) | Reconciled |

## 2. Findings and changes

| ID | Finding | Evidence | Change | Tests |
| --- | --- | --- | --- | --- |
| W1 | **L2:** the Data API roles could resolve schema `public` through PUBLIC's default USAGE | `verify-lockdown.sql` L2 FAIL on the dev DB | Migration **0009** | `db.test.ts` (mutation-checked) |
| W2 | Test setup hid W1 | ACL comparison | Realistic `public` schema in test setup | Full suite |
| W3 | Client IP behind a proxy | Platform docs and community reports | Proxy-asserted `x-synodos-client-ip`, trusted only with the proxy secret | 3 API + 1 E2E |
| W4 | Verification not continuous | — | CI runs both lockdown scripts | Hosted CI |
| W5 | LIVE probe was data-dependent | Fresh-DB rehearsal | Literal-row probe | Rehearsal |
| W6 | Invented decision IDs (DEC-018/019/020) | WP3 instruction | Withdrawn | — |
| **Z1** | Static hosting (Cloudflare Pages) cannot run the app | `proxy.ts` nonce CSP, `(app)/layout.tsx` server session check, `api/[...path]/route.ts` runtime proxy. Workers Free: 10 ms CPU, 3 MB | Cloudflare rejected; no security control removed | — |
| **Z2** | Render Free services **cannot receive private-network traffic**, so a separate free API would be public. 750 free hours cover one service | Render private-network docs | **Single-service launcher**: API on 127.0.0.1; owner credential refused on the host; allowlisted web env; crash propagation | 4 launcher unit tests + staging-mode drill |
| **Z3** | **Neon's owner is not a superuser.** CI's owner is, which could hide superuser-only steps. Role attributes (CREATEROLE) are not inherited through `neon_superuser` membership | Emulation first failed at `create-app-role.sql`, before it was corrected to Neon's real owner shape | `scripts/db/provider-emulation-test.sh` (then `neon-emulation-test.sh`) reproduces the Neon role shape; **new CI step** | Migrations ×2, lockdown PASS, 15/15, integration 97/97 |
| **Z4** | A runtime role created in the Neon console (member of `neon_superuser`) can read and write everything | Emulation step 5 | Documented: create the role **with SQL**. Existing checks already reject it | Lockdown FAILs R4–R6; startup check reports 4 problems |
| **Z5** | The UI and API implied email works where it cannot: deployed reset returned 202 "a reset link has been sent" with no transport | `ConsoleMailer` logs "not sent" when deployed | `Mailer.deliverable`; `GET /auth/capabilities`; reset fails closed with **503 `EMAIL_DELIVERY_UNAVAILABLE`** before any lookup or token; forgot-password UI shows an honest notice and fails closed if capabilities can't be fetched | 3 API tests (mutation-checked) + 1 E2E |
| **Z6** | Concurrent argon2id hashes (19 MiB each) were unbounded. 8 concurrent logins took the API to 169 MB on a 512 MB instance shared with Next.js | Memory measurement in the drill | At most **2** concurrent argon2id operations per process (queue) | Test (mutation-checked). 20-login burst: API peak 127 MB |
| **Z7** | **Restore gap:** `pg_restore --no-privileges` recreated `apply_app_grants()` with PUBLIC EXECUTE. The owner-side lockdown did not detect it; the runtime negative suite did | Backup/restore drill | **Migration 0010** (the function re-revokes itself on every run); **check R7** in `verify-lockdown.sql` | `db.test.ts` (mutation-checked without 0010); R7 proven to FAIL, then PASS |
| **Z8** | No zero-cost backup tooling | — | `backup-encrypted.sh` (`pg_dump` → `age` public key; no plaintext on disk) and `restore-encrypted.sh` (empty target only; checksum; single transaction; re-grant; lockdown) | Drill: restore PASS, counts equal, overwrite refused |
| **Z9** | No free monitoring | — | `.github/workflows/staging-health.yml`: daily, inert until `STAGING_BASE_URL` is set; checks readiness, auth boundary and email honesty | Workflow syntax runs in CI on the PR |

## 3. Status ledger

| Category | Items |
| --- | --- |
| **Completed and verified locally** | Z2–Z8: Neon emulation, launcher drill (loopback API, env isolation, refusals, crash propagation, SIGTERM), memory under 512 MB, email honesty (API + UI), argon2id bound, encrypted backup/restore drill, migration 0010 and R7. Gates (§5) |
| **Completed, verified by hosted CI** | Recorded on the WP3 pull request (the new Neon-emulation CI step runs there for the first time) |
| **Needs a real free project (owner)** | Neon actual role attributes, TLS `verify-full` against Neon's chain, cold-start times, Render build/start, Render client-IP header, free quotas in practice |
| **Owner review** | Render and Neon terms for internal pre-release testing ([decision record](staging-architecture-decision.md) §6) |
| **Blocked by platform permissions** | Branch protection API writes (HTTP 403 for this session). It may also be unavailable at $0 on a private repo. The procedural control applies |
| **Awaiting founder decision** | DEC-011: approve the zero-cost topology or choose local-only. D-1 own-thesis track (design package) |
| **Deferred by the $0 constraint (not requested)** | Hosted email (domain, provider, DPA); managed backups/PITR; per-client rate limit across instances; custom domain |

## 4. Vendor account inspection (read-only, 23 Nov 2026)

Only `list`/`get` calls were made.

| Vendor | Observed | Implication |
| --- | --- | --- |
| Render | 1 workspace; 0 services; 0 Postgres. The plan tier and payment-method state are not exposed by the connector | Owner confirms the workspace has **no card** and **no other free service** before creating the staging service |
| Resend | Free plan; 0 domains; **one key named "FortaFlow"** | **Not used.** No SYNODOS email in this phase |
| Neon, Supabase, Cloudflare | Not inspected; no account access used | — |

## 5. Verification run (local, 23 Nov 2026)

- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: clean.
- `pnpm test`: domain 104, venues 14, API 97, launcher 4.
- `pnpm build`: clean.
- `pnpm test:e2e`: 10/10.
- Neon emulation: PASS.
- Backup/restore drill: PASS.
- Exact counts and the hosted CI run are recorded on the pull request.

## 6. Boundaries preserved

- SYNODOS login is the only login.
- No venue credentials, wallet, signing or venue connection.
- No live path (`LIVE_EXECUTION_RELEASED = false`; DB `CHECK (mode = 'PAPER')` unchanged).
- Synthetic data only.
- Observe + Paper.
- No security control was weakened for free hosting. Four were tightened: Z2 (API off the internet), Z5,
  Z6 and Z7.
