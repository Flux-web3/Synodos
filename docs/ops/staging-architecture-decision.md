> **Phase 2 update, 23 Nov 2026:** hosting compliance, Cloudflare compatibility tests, the alternative
> providers and the security audit are in
> [phase2-hosting-compliance-assessment.md](phase2-hosting-compliance-assessment.md). The decisions below
> are unchanged; dated notes mark corrections.

# Staging architecture decision — Vercel + Supabase + GitHub reassessment (input to DEC-011)

**Date:** 23 Nov 2026 · **Engineering record:** [ADR-014](../adr/014-zero-cost-staging-topology.md)

**Founder constraints:**

- exactly **$0** spend;
- preferred stack **Vercel + Supabase + GitHub** (as FortaFlow);
- staging must support **external testers**;
- Render is not a requirement;
- Observe + Paper only;
- nothing deployed or provisioned without authorisation.

**Status labels used below:**

- **Verified:** checked in this repository or account, read-only.
- **Implemented and locally tested.**
- **Verified against a real provider:** not yet achieved for anything here.
- **Assumed.**
- **Unverified.**
- **Blocked.**
- **Requires founder approval.**

**Outcome in one paragraph.** The recommended target is **one Vercel project** with the Fastify API
running in-process, behind the existing same-origin proxy, plus **Supabase PostgreSQL** (Supavisor
transaction pooler) and **GitHub Actions**. The code changes it needs are implemented and tested locally.

Hosting it at $0 for external testers is **Blocked**:

1. Vercel's Hobby plan is limited to non-commercial personal use.
2. Your Supabase free-project allowance is already used by FortaFlow.
3. No SYNODOS-approved sender is configured for this $0 phase. The available Resend credential belongs to FortaFlow and must not be reused; Supabase's default sender is not intended for production delivery.

Until you decide on those, **local-only staging** is the working environment. It needs no external
testers, terms or spend.

## 1. Baseline (Verified, 23 Nov 2026)

| Item | State |
| --- | --- |
| `main` | `f11c3aa`: PR #2 (WP3 zero-cost Render + Neon preparation) merged by the founder at 07:36 UTC. Post-merge CI run 45132339042 green |
| Open PRs | None before this work |
| Branch protection | Not active ("Branch not protected", 0 rulesets). Procedural control in [branch-protection.md](branch-protection.md) §5 |
| Migrations on `main` | 0001–0010. This work adds 0011 |
| Vercel account (read-only) | One team, "My Personals". The plan tier is **not exposed** by the connector (**Unverified**) |
| Supabase account (read-only) | One org, "FortaFlow Org", plan **free**, with **2 active projects** (`fortaflow-staging`, "Flux-web3's Project"), PostgreSQL 17 |
| Resend (earlier read-only) | Free plan; 0 domains; only key named "FortaFlow" (**not to be reused**) |

PR #2 engineering **kept and reused**:

- migrations 0009/0010 and the lockdown scripts;
- owner/runtime separation;
- the proxy secret and client-IP chain;
- the argon2 bound (now corrected, §5.4);
- password-reset fail-closed;
- readiness;
- encrypted backup/restore (hardened, §7);
- CI checks;
- the procedural release control.

**Render-specific parts removed:** the Blueprint draft. The launcher is kept for local-only staging.

## 2. Provider research (current official sources; see §10)

**Access note.** Direct fetches of vercel.com and supabase.com are blocked by this environment's network
policy. Evidence comes from:

- Vercel's own documentation index (Vercel MCP);
- Supabase's own documentation search (Supabase MCP);
- search excerpts of the official pages.

### Vercel

| Question | Finding | Label |
| --- | --- | --- |
| Next.js 16 support | First-party framework | Verified (docs) |
| Fastify 5 as Vercel Functions | Fastify is a supported backend framework: zero-config entrypoint files such as `src/index.ts` or `server.mjs` on Fluid compute. We do **not** use it: the API runs in-process in the web function instead (§3) | Verified (docs) |
| One project or two | One is possible and preferable: no public API URL, one invocation per request, one cold start. Two would expose a second public URL guarded only by the proxy secret | Analysis |
| pnpm monorepo | Root directory `apps/web`; install `pnpm install --frozen-lockfile`; build the API bundle first (`apps/web/vercel.json`, validated by tests) | Implemented, locally validated |
| Function duration (Hobby) | Current Hobby page lists a maximum of 300 s with Fluid compute; an older page says 60 s. We set `maxDuration: 30` | Verified (docs, conflicting older page) |
| Concurrency and DB | Fluid compute reuses instances and runs concurrent requests per instance, so DB pools persist per instance. Use Supabase's transaction pooler; keep `DATABASE_POOL_MAX` small (2–3) | Verified (docs) / Assumed (sizing) |
| Cron | Hobby: **at most once per day**; more frequent expressions fail at deploy. Crons call a path with `Authorization: Bearer $CRON_SECRET` | Verified (docs) |
| Client IP | `x-forwarded-for` is **overwritten by Vercel** ("does not forward external IPs to prevent IP spoofing") | Verified (docs) |
| Preview / tester access | Standard Deployment Protection covers preview URLs; production URLs are public. Password Protection is a paid feature. **The app-level staging access gate replaces it at $0** | Verified (docs) / Implemented |
| Env isolation | Per-environment variables (Production / Preview / Development). Server-only unless `NEXT_PUBLIC_` (we have none) | Verified (docs) |
| **Hobby commercial use** | "Hobby teams are restricted to non-commercial personal use only. All commercial usage of the platform requires either a Pro or Enterprise plan." Commercial usage = "any Deployment that is used for the purpose of **financial gain of anyone involved in any part of the production** of the project". SYNODOS is a commercial product (pricing hypotheses in DEC-007). Its staging for external testers is, on this wording, commercial usage | **Blocked (B1)**. Vercel support can rule on borderline cases; nothing in writing obtained |

### Supabase

| Question | Finding | Label |
| --- | --- | --- |
| Keep our data layer | Yes. Plain PostgreSQL through `pg`; no Supabase client, Auth or RLS needed (ADR-004) | Verified (code) |
| Connection for Vercel Functions | Shared pooler (**Supavisor**) **transaction mode, port 6543, IPv4**: "for serverless and edge functions". **No prepared statements** in transaction mode | Verified (docs) |
| Connection for migrations, pg_dump | Direct `db.<ref>.supabase.co:5432` is **IPv6 only on Free**. From an IPv4-only workstation use **Supavisor session mode (:5432)**, which supports the session advisory lock our migrator uses | Verified (docs) |
| PostgreSQL version | Existing FortaFlow projects run **PG 17** (account listing). Our migrations target 15+ (CI runs 16) | Verified (account) / Unverified on 17 |
| TLS | SSL enforcement setting; server root certificate downloadable for `verify-full` (`DATABASE_SSL_CA_FILE`) | Verified (docs) / Unverified (real chain) |
| Pool limits | Pool size is shared between session and transaction modes; the client limit depends on compute size. Free (Nano/Micro) limits are small, so keep the app pool small | Verified (docs) |
| Migrations on a real project | Supabase-shaped emulation passes: non-superuser `postgres` owner, Data API roles, legacy default privileges; migrations ×2, lockdown, 15/15 refusals, full suite | Implemented and locally tested; **not on a real project** |
| Owner/runtime separation | `postgres` has CREATEROLE (not superuser), so `create-app-role.sql` works. A BYPASSRLS runtime role is rejected by lockdown R1 and the startup check (emulated) | Implemented and locally tested |
| Data API | Can be **disabled** (Dashboard → Integrations → Data API → Enable Data API off). Default privileges for new tables are moving to revoke-by-default; our migrations revoke regardless | Verified (docs) |
| Free limits | 500 MB database per project (read-only above); 1 GB file storage; 5 GB egress + 5 GB cached egress (org); **2 active Free projects per Owner/Admin across all organisations**; paused projects don't count | Verified (docs) |
| Pausing | Free projects with low activity over 7 days may be **paused**, with warning e-mails; a paused project can be restored for up to ~~**1 year**~~ (**superseded/conflicting**, see note; current planning value **90 days**) | Originally recorded as "Verified (docs, updated Nov 2026)". **Note 23 Nov 2026 (Phase 2):** the Supabase docs read via the docs tool on 23 Nov state a **90-day** restore window (since 2024-06-24). Conflicting sources; plan on 90 days until Supabase confirms ([phase2 assessment](phase2-hosting-compliance-assessment.md) §5) |
| Backups | Free: **no downloadable backups, no PITR**. Our own encrypted `pg_dump` (§7) | Verified (docs) |
| Cron | Supabase Cron (`pg_cron`) on all plans, sub-minute capable; `pg_net` for HTTP calls | Verified (docs) |
| Built-in email | Default SMTP sends **only to org team members**, rate-limited, "not meant for production use". Custom SMTP needs a provider (and a domain) | Verified (docs) |
| Free-plan commercial use | Supabase's ToS describes access as use for the customer's internal business purposes, makes the service non-sublicensable and restricts making the Services available to third parties. It does not clearly answer this exact case: SYNODOS using Supabase only as a backend database for a commercial multi-tenant SaaS, with SYNODOS users never receiving Supabase access. No explicit Free-tier commercial permission or prohibition located | **Unverified. Do not infer permission or prohibition; obtain written Supabase confirmation for this exact backend use case** |
| **Free-project slot** | Both free slots are in use by FortaFlow | **Blocked (B2): requires founder approval** |

### GitHub

| Question | Finding | Label |
| --- | --- | --- |
| CI on private repo, Free | Runs succeed (2,000 min/month). The new CI adds about 3–4 min per run (emulations, pooler, embedded E2E) | Verified (runs) |
| Branch protection / rulesets | Not active (`protected: false`; no rulesets). GitHub docs require Pro+ for private repositories; connected account plan not visible. The integration cannot write admin settings | Verified (API, 23 Nov); plan gate documented in `branch-protection.md` |
| Owner credentials | **Never** stored as repository secrets. Migrations and backups run from the owner's workstation (session pooler). Vercel holds only runtime-tier secrets | Decision |

## 3. Backend: what serverless requires, and what was built

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| No `listen()`; correct init | `apps/api/src/serverless.ts`: memoised init per instance; `app.ready()`; dispatch via `inject()` (full lifecycle) | `test/serverless.test.ts`: 8 concurrent first requests → 1 init; contract test (cookies, CSRF, session, headers, 404, 204) |
| No duplicate startup work | Startup verification shared with `server.ts` (`runtime.ts`), run once per instance; never migrates | Same |
| Fail closed | Deployed + problem (migration drift, over-privileged role, memory rate-limit store, missing CRON_SECRET, missing role timeout in transaction mode) → 503 to every request, no config leakage, retry after back-off | Tests (503 bodies checked for leaks; back-off counted) |
| Shutdown | No timers. The pool releases idle clients (`idleTimeoutMillis`); a pool `'error'` listener stops a server- or pooler-closed idle connection crashing the instance (**pre-existing defect fixed**) | Test emits a pool error, then queries |
| Proxy boundary | **Embedded mode**: the Next.js `/api/[...path]` handler and the `(app)` layout call `apiFetch()`, in-process when `API_EMBEDDED_MODULE` is set, else HTTP to `API_ORIGIN` (local dev, CI). Proxy secret, CSRF and IP assertion unchanged | Full E2E suite in **embedded mode** (CI + local) |
| One or two projects | **One**: no API URL exists, so nothing can bypass the proxy | — |

## 4. Background reconciliation (§6 of the brief)

The reconciler (`trading/reconciler.ts`) is idempotent and concurrency-safe:

- rows are locked with `FOR UPDATE SKIP LOCKED` in the trading path's lock order;
- TTLs are re-checked under the lock;
- it writes report events and audit records.

Stale `AUTHORIZED` or `UNKNOWN` orders arise only when a request dies mid-trade. Until they are resolved,
they hold that user's reservation and keep the report unresolved.

| Option | Frequency at $0 | Assessment |
| --- | --- | --- |
| **Request-triggered sweep** (chosen, primary) | At most once per `RECONCILE_INTERVAL_MS` (30 s) per instance, whenever requests arrive. The same cadence as the server timer | Covers every period in which anyone can observe or trade. **Implemented and tested** (stranded order resolved by the next request after TTL + interval; mutation-checked) |
| **Vercel Cron → `/internal/reconcile`** (chosen, backstop) | Once a day (Hobby) | Bounds idle-period staleness at 24 h. Bearer `CRON_SECRET`, constant-time; exempt from the access gate; forwarded for that path only. **Implemented and tested** (E2E through the gate) |
| Supabase `pg_cron` + `pg_net` → same endpoint | Down to every minute | Optional: stores the bearer secret in Supabase Vault. Not needed for correctness |
| Reimplement in SQL / `pg_cron` only | — | Rejected: duplicates domain state transitions in SQL |

**TTLs (`ORDER_AUTHORIZED_TTL_MS`, `ORDER_UNKNOWN_TTL_MS`) and the interval are unchanged.**

## 5. Rate limiting and distributed execution

| Limiter | Shared across instances? | Decision |
| --- | --- | --- |
| API auth routes (`/auth/*`, 10/min/IP) | **Must be** (brute force multiplies with instances; resets on cold start) | **Postgres store** (migration 0011), required for serverless. Test: two instances share one budget, the memory store does not; 25 concurrent increments → exactly 1..25; mutation-checked |
| API `/internal/reconcile` (10/min) | Same store | Same |
| Staging access-gate attempts (web tier, 5 per client / 20 overall per 15 min) | Yes | **Updated 23 Nov 2026 (Phase 2):** shared. The web tier keeps its in-memory first layer and also consults the API's PostgreSQL counter (`POST /internal/staging-gate/attempt`, slots from 0011), so the cap holds across instances and restarts; any failure denies. `/api/internal/*` is not forwarded from browsers (except the cron trigger). Previously per instance (N× with N instances). **Revision 2:** over-limit clients no longer count toward the global cap; embedded-mode E2E across two instances. **Revision 3:** same rule in the in-memory first layer (S16) |
| Argon2 concurrency (2 per process, queue ≤ 16) | Per instance by design (memory guard) | Corrected handoff race (deterministic adversarial test; mutation-checked); controlled 503 on overload |

**Client IP on Vercel:** Vercel overwrites `x-forwarded-for`, so the web proxy asserts it and the API
trusts it only with the proxy secret. Lifecycle proof against the installed sources (Fastify 5.12.8,
`@fastify/rate-limit` 11.3.0):

- instance-level `onRequest` hooks run before route-level ones (`lib/route.js:396-397`);
- the limiter is a route-level `onRequest` hook (`index.js:13,234-241`);
- tests show that refused direct calls never reach the limiter, and that forged headers cannot split
  buckets.

## 6. Options compared (all at $0 infrastructure)

| Criterion | **A. One Vercel project (web + in-process API) + Supabase + GitHub** (recommended target) | B. Vercel web + separate Vercel Fastify API + Supabase | C. Vercel web + Supabase Edge Functions | D. Local-only staging (current working environment) |
| --- | --- | --- | --- | --- |
| Monthly cost | $0 on Hobby + Free | $0 on Hobby + Free | $0 | $0 |
| Commercial-use permission | **Blocked (B1)** on Hobby; Supabase Free **unverified pending written confirmation** | Blocked (B1) | Supabase Free **unverified pending written confirmation**; the Vercel web tier is still B1 | Not applicable |
| Engineering effort | Done (this PR) | Similar + a second project and URL hardening | **Rewrite** (Deno; no Fastify, `pg` or native argon2) | Done |
| Compatibility | Full (E2E in embedded mode) | Full | Low | Full |
| Security | Best: no API URL; gate + SYNODOS login | Public API URL (proxy-secret protected) | New runtime surface | Not reachable |
| DB connections | Transaction pooler; small pool per instance (tested via PgBouncer) | Same | Same | Direct |
| Background work | Request-triggered + daily cron | Same | Supabase cron | Server timer |
| Availability | Cold starts; Supabase pauses after 7 idle days | Two cold starts | Edge cold starts | Only while running |
| External testing | Yes, once B1–B2 are resolved (gate + operator recovery) | Same | Same | **No** |
| Backup / recovery | Own encrypted `pg_dump` (no free PITR) | Same | Same | Same |
| Scalability | Fluid compute; shared limits; one reconciler sweep per instance | Same | Edge limits | One machine |
| Path to production | Vercel Pro + Supabase Pro: config only | Same | Rewrite back | Move to A |

**Recommendation:**

- **A is the target architecture.** It is implemented and tested.
- **D is the operating mode until you resolve B1 and B2.** Vercel Hobby cannot legitimately host SYNODOS
  staging for external testers. "Free" is not "commercially permitted".

## 7. Data protection

- **Backups:** `scripts/db/backup-encrypted.sh` streams `pg_dump` into `age` with a public key, so no
  plaintext touches disk. The checksum is mandatory on restore. On Supabase, use the session pooler
  (IPv4).
- **Restore:** `scripts/db/restore-encrypted.sh`:
  - refuses a non-empty target or a missing or bad checksum;
  - re-applies grants (0010/0011);
  - runs the lockdown;
  - **on failure revokes the runtime role's CONNECT** (fail closed; drilled).
- **Drill (23 Nov, final code):**
  - source: the Supabase-shaped DB, 11 migrations;
  - encrypted file contains 0 plaintext markers;
  - restore: lockdown PASS (R5, R7), 15/15 refusals, counts equal on 7 tables;
  - failure drill: runtime CONNECT revoked;
  - missing checksum: refused.
- **No managed backups or PITR on Supabase Free** (**Verified**, docs).

## 8. External testing readiness (journey, at $0)

| Step | Works today (locally / embedded E2E) | Remaining for hosted testers |
| --- | --- | --- |
| Open URL | Staging access gate (key + signed cookie) | Hosting blocked (B1) |
| Register / log in | SYNODOS accounts; unchanged | — |
| Markets, research, paper trades, reports, positions, settings, log out / in | E2E-covered (`critical-journeys.spec.ts`, both modes) | — |
| Email verification | **None** (no provider at $0) | Accounts are unverified; acceptable for a closed, gated cohort |
| Forgotten password | **Operator-assisted**: `pnpm --filter @synodos/api admin:reset-link <email>` (identity verified out of band; single-use, 30 min, audited, never logged). The UI states email reset is unavailable | Manual, one operator |
| Invitations | Shared access key per cohort (rotate to revoke). No per-tester invites | Follow-up if the cohort grows |
| Isolation | Per-user scoping and cross-tenant tests (existing); synthetic data only; no live path | — |
| Account deletion / retention | Not implemented (`ON DELETE RESTRICT`; SYN-72). Staging data is synthetic; reset policy in the runbook | Document to testers |
| Error reporting | Structured logs with request ids (Vercel runtime logs) | No paid error tracker |

## 9. Decisions required (founder)

1. **B1 (Vercel terms).** Choose one:
   - **(a)** keep local-only staging (no cost, no testers);
   - **(b)** ask Vercel in writing whether pre-revenue staging with invited testers is permitted on Hobby;
   - **(c)** approve Vercel Pro. That is outside the $0 constraint and only you can change the constraint.
2. **B2 (Supabase slot).** Supabase's two-active-Free-project quota is counted per Owner/Administrator
   across all organisations. The founder must explicitly select one existing FortaFlow-org project to
   pause (preferred; paused projects do not count). Do not delete an existing project to free the slot.
   Then create a **separate SYNODOS organisation** for project separation; the new organisation does
   not bypass or increase the account-wide quota.
3. **Read the Supabase terms** to confirm commercial pre-release use on Free.
4. Whether FortaFlow's own Vercel deployment has the same Hobby issue is outside SYNODOS scope, but
   worth checking.

## 10. Sources

**Vercel:**

- [Fair use guidelines](https://vercel.com/docs/limits/fair-use-guidelines)
- [Hobby plan](https://vercel.com/docs/plans/hobby)
- [Fastify on Vercel](https://vercel.com/docs/frameworks/backend/fastify)
- [Backend frameworks](https://vercel.com/docs/frameworks/backend)
- [Request headers (`x-forwarded-for`)](https://vercel.com/docs/headers/request-headers)
- [Cron usage and pricing](https://vercel.com/docs/cron-jobs/usage-and-pricing)
- [Managing cron jobs (CRON_SECRET)](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs)
- [Function duration](https://vercel.com/docs/functions/configuring-functions/duration)
- [vercel.json](https://vercel.com/docs/project-configuration/vercel-json)
- [Deployment protection](https://vercel.com/docs/deployment-protection)

**Supabase:**

- [Connecting](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Pooling and limits](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits)
- [Project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)
- [Billing (2 free projects)](https://supabase.com/docs/guides/platform/billing-on-supabase)
- [Database size](https://supabase.com/docs/guides/platform/database-size)
- [Bandwidth](https://supabase.com/docs/guides/storage/serving/bandwidth)
- [Securing your API / disable Data API](https://supabase.com/docs/guides/api/securing-your-api)
- [Custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp)
- [Cron](https://supabase.com/docs/guides/cron)
- [pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)
- [Production checklist](https://supabase.com/docs/guides/deployment/going-into-prod)
- [Terms](https://supabase.com/terms)
