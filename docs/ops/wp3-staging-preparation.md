# WP3 — Zero-spend staging preparation (consolidated report)

**Date:** 22 Nov 2026
**Branch:** `ccr-96db0a47-351uhr`, restarted from `main` after the merge (see below)

**Baseline verified at start:** head `92b91dc`, base `main` `0de52ad`, mergeable `clean`, 0 reviews.
Hosted run [45068635237](https://github.com/Flux-web3/Synodos/actions/runs/45068635237) passed all three
checks on `92b91dc`.

**State change during WP3:**

- The owner merged PR #1 on 22 Nov 2026 at 21:15 UTC as merge commit `e61fe8b`, which contains exactly `92b91dc`.
- Post-merge `main` CI passed: [run 45071095762](https://github.com/Flux-web3/Synodos/actions/runs/45071095762).
- `main` was **not protected** at merge time, and still is not (re-verified 23 Nov: "Branch not protected", 0 rulesets).
- The WP3 work had not yet been committed, so it is not in PR #1. It is committed on top of `e61fe8b` and needs a
  **new** pull request, which will be opened only when the owner asks.

**Staging is NOT provisioned. Staging is NOT ready.** This package makes it *preparable*. Nothing was
deployed, purchased or created at any vendor.

## 1. Deliverables

| Document | Purpose |
| --- | --- |
| [staging-architecture-decision.md](staging-architecture-decision.md) | Supabase vs Render PostgreSQL vs free tiers; recommendation; DEC-011 left to the founder |
| [staging-cost-model.md](staging-cost-model.md) | Unit prices with sources; S1/S2/S3 scenarios; free-tier risks |
| [supabase-security-verification.md](supabase-security-verification.md) | Executable checks, real-project procedure, acceptance template, remediation |
| [staging-environment-matrix.md](staging-environment-matrix.md) | Every variable × environment, classification, secret generation, client-IP chain |
| [staging-operations-runbook.md](staging-operations-runbook.md) | Monitoring, backups, restore drill, deploy/rollback, incidents, rotation, acceptance criteria |
| [../staging-readiness.md](../staging-readiness.md), [../architecture-reconciliation.md](../architecture-reconciliation.md) | Reconciled with the above |

## 2. Findings and changes in WP3

| ID | Finding | Evidence | Change | Tests |
| --- | --- | --- | --- | --- |
| W1 | **L2:** `anon`, `authenticated` and `service_role` could still resolve schema `public` through PostgreSQL 15+'s default `USAGE` for PUBLIC. 0007/0008 revoked only the per-role grants | New `scripts/db/verify-lockdown.sql` reported L2 FAIL on the dev database. `pg_namespace.nspacl` showed `=U/pg_database_owner` | Migration **0009** revokes PUBLIC's schema access. The runtime role keeps an explicit grant | `db.test.ts` Data API test, which fails without 0009 (mutation-checked) |
| W2 | **Test fidelity:** test setup recreated `public` *without* the default PUBLIC grant, so W1 was invisible to CI | ACL comparison of the dev, test and template databases | `globalSetup.ts` and `reset-test-db.ts` recreate `public` as PostgreSQL ships it (`pg_database_owner`, USAGE for PUBLIC) | Full suite green on the realistic schema |
| W3 | **Client IP behind Vercel → Render:** hop counting depends on Render's undocumented `X-Forwarded-For` handling (it appends to it). With `TRUST_PROXY_HOPS=0`, all users would share one auth rate-limit bucket (lock-out). With a guessed count, the IP could be spoofed | Vercel documents that it overwrites `x-forwarded-for`. Render's article and a community demo show appending | The web proxy asserts `x-synodos-client-ip` from the configured platform header (`TRUSTED_CLIENT_IP_HEADER`). The API trusts it **only** with a valid proxy secret, and the rate limiter keys on it. Recommendation: `TRUST_PROXY_HOPS=0` | 3 API tests (one mutation-checked) and 1 E2E test through the real proxy |
| W4 | Verification was not continuous | — | CI quality job runs both lockdown scripts after migrating | Hosted run on the WP3 commit |
| W5 | Script bug found while rehearsing: the LIVE-mode probe was data-dependent (a false FAIL on an empty DB) | Fresh-database rehearsal | Probe uses a literal row; checks now pass on empty and populated DBs | Rehearsal re-run |
| W6 | Invented decision IDs (DEC-018/019/020) from the previous package | WP3 instruction | Withdrawn in repository docs and the Notion 14 engineering section; DEC-011 note set to "Open — awaiting founder decision" | — |

## 3. Status ledger

| Category | Items |
| --- | --- |
| **Completed and verified (local + CI evidence)** | Migration 0009 and the realistic test schema. Client-IP chain (API + E2E). Lockdown scripts PASS on empty and populated DBs (dev and a fresh staging-mode drill DB). Staging-mode boot rehearsal: `db:migrate:deploy` → 9 migrations, readiness 200, direct call 403, graceful shutdown. No secrets in client chunks. Ruleset JSON check names match the CI job names. 219 tests green locally. Hosted CI on `92b91dc` green |
| **Completed, not independently verified** | Cost figures and platform behaviour taken from search-indexed vendor pages (direct fetches blocked). Vercel's single-IP `x-forwarded-for` at the route handler. Render pre-deploy and health-gated deploy semantics |
| **Outstanding** | Lockdown on a **real Supabase project** (if A is chosen). Provider-native PITR restore drill. Alerting and log drain. Staging smoke test. Dual-key proxy-secret rotation. Shared rate-limit store before more than one instance. Email verification and mailer |
| **Blocked by platform permissions** | Branch protection and rulesets: GitHub API writes are refused for this session (HTTP 403). The state is verified **inactive**; PR #1 was merged without it. Owner applies [branch-protection.md](branch-protection.md) |
| **Awaiting founder decision** | **DEC-011** (A: Supabase vs B: Render PG; B is recommended for internal staging). Mail provider (Resend) and DPA review. D-1 own-thesis track (design package) |
| **Owner actions (zero or low cost)** | Resend sender domain (domain ownership + DNS), a separate SYNODOS Resend key/account (do not reuse the FortaFlow key), DPA review |
| **Requires spending approval** | Any vendor account or plan: Vercel Pro (Hobby is excluded under its ToS), Render instances, a database plan, Resend (if beyond free), a GitHub plan if needed for protection |
| **Owner authorization (zero cost)** | Creating and deleting one throwaway Supabase **Free** project to run the verification package (only if A is preferred) |

## 4. Vendor account inspection (read-only, 23 Nov 2026, via the owner-connected Render and Resend connectors)

Only `list`/`get` calls were made. Nothing was created, changed or sent.

| Vendor | Observed | Implication |
| --- | --- | --- |
| Render | 1 workspace; **0 services; 0 Postgres instances** | Nothing provisioned; consistent with "staging not provisioned". The workspace plan tier is not exposed by the connector. A draft blueprint is prepared at [render.staging.draft.yaml](render.staging.draft.yaml) and **not applied** |
| Resend | **Free plan**: 100 emails/day, 3,000/month, 3 domains, 10 req/s; usage 0; **0 sending domains** | A verified sender domain is required before any SYNODOS email. That means owning a domain and changing DNS, both owner actions |
| Resend | **1 API key, named "FortaFlow"** | It belongs to a different project. **SYNODOS must not reuse it** (project separation). Staging needs its own *sending-only, domain-restricted* key, created by the owner once the domain and DPA review are done. Sharing one Free account also means sharing the 100/day quota with FortaFlow, so a separate Resend account or team for SYNODOS is recommended |
| Vercel, Supabase | Not inspected: no connector access used | — |

## 5. Boundaries preserved

These were re-verified by the identity-audit tests in the green suite:

- SYNODOS login is the only login;
- no venue credentials, wallet, signing or venue connection;
- no live path (`LIVE_EXECUTION_RELEASED = false`);
- synthetic data only;
- Observe + Paper.

No security control was relaxed. WP3 tightened two: W1 and W3.
