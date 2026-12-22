# Staging readiness — updated 23 November 2026 (Vercel + Supabase reassessment)

> **Founder direction:** Vercel + Supabase + GitHub (the FortaFlow pattern), exactly **$0**, external
> testers, Render not required.
>
> **Decision record:** [ops/staging-architecture-decision.md](ops/staging-architecture-decision.md) ·
> [ADR-014](adr/014-zero-cost-staging-topology.md) · cost [ops/staging-cost-model.md](ops/staging-cost-model.md) ·
> operations [ops/staging-operations-runbook.md](ops/staging-operations-runbook.md) · variables
> [ops/staging-environment-matrix.md](ops/staging-environment-matrix.md)

> **Phase 2 assessment, 23 Nov 2026:** [ops/phase2-hosting-compliance-assessment.md](ops/phase2-hosting-compliance-assessment.md).
>
> - No compliant, sustainable $0 host for external testers is verified.
> - Cloudflare Workers Free is technically unsuitable (tested).
> - Recommendation for approval: local-only now, send the written enquiries
>   ([ops/provider-enquiries.md](ops/provider-enquiries.md)), then Path A if confirmed. Netlify is the
>   fallback, to be verified first.

**Status: hosted staging is NOT provisioned and is BLOCKED at $0.** *22 Dec 2026:* a Vercel project now exists, but its only
deployment failed and it has no variables or database ([state, configuration and go-live list](ops/hosting-configuration.md)).


- **B1:** Vercel Hobby is limited to non-commercial personal use.
- **B2:** both Supabase free-project slots are used by FortaFlow Org.
- **B3:** there is no free hosted email.

The target architecture is **implemented and locally tested**. The working environment is local-only
staging. No account or project was created, nothing was deployed, and no card was added.

## 1. Target architecture

```
Browser ──HTTPS──▶ Vercel project (root apps/web, one function per route; Fluid compute)
                     ├─ proxy.ts: staging access gate (APP_ENV=staging) → nonce CSP → login redirect
                     └─ /api/[...path] route + (app) layout ──apiFetch()──▶ Fastify API IN-PROCESS
                          (apps/api/dist/serverless.js: no listen(), memoised init, verify-only startup,
                           proxy secret + CSRF + sessions + shared rate limits, request-triggered reconcile)
                          ▼ TLS verify-full, role synodos_app, DATABASE_POOL_MODE=transaction
                   Supabase PostgreSQL via Supavisor transaction pooler (:6543); Data API DISABLED
                     ▲ owner `postgres` used ONLY from the owner's workstation (session pooler :5432)
                       for migrations, verification and encrypted backups. Never stored on Vercel/GitHub
Vercel Cron (daily) ──Bearer CRON_SECRET──▶ /api/internal/reconcile (idle-period backstop)
```

Paper only and synthetic data only. No venue connection, credential or live path exists.

## 2. Environment separation

| | local | test / CI | hosted staging (blocked) | production (future decision) |
| --- | --- | --- | --- | --- |
| `APP_ENV` | `local` | `test` | `staging` (access gate on) | `production` |
| API runtime | long-running process (`server.ts`) | process, **and** embedded (E2E second pass) | embedded serverless (`serverless.ts`) | decided later |
| Migrations | auto at startup | global setup | **owner step from a workstation** (session pooler) | release step |
| DB connection | direct | direct; transaction pooler in a CI step | Supavisor transaction mode | — |
| Rate-limit store | memory | memory; postgres in tests | **postgres (required)** | postgres |
| Reconciliation | 30 s timer | timer / tests | request-triggered (30 s) + daily cron | — |
| Mail | console | memory | none: reset 503, operator links | provider + DPA |
| Backups | — | drills | manual encrypted `pg_dump` | managed + PITR |
| Data | synthetic | synthetic | synthetic, labelled | not approved |

## 3. Readiness checklist

| Item | Status |
| --- | --- |
| Serverless request handler (no listen, memoised init, fail-closed 503, no timers) | **Implemented and locally tested** (`serverless.test.ts`) |
| Single-project embedded API: full journey | **Implemented and locally tested** (E2E embedded mode; also in CI) |
| Vercel packaging (API bundle, migrations, dependencies traced into functions) | **Implemented; tested locally** since 22 Dec 2026 with Vercel's own builder and a test that starts the API from the packaged files. The earlier "verified" claim was wrong: transitive dependencies were missing. Unverified on Vercel |
| `vercel.json` (install, build order, daily cron, duration) | **Implemented and validated by tests. Unverified on Vercel** |
| Reconciliation without timers (request-triggered + bearer trigger through the gate) | **Implemented and locally tested** (mutation-checked) |
| Shared rate limiting across instances (migration 0011) | **Implemented and locally tested** (cross-instance + concurrency; mutation-checked) |
| Rate-limit lifecycle (proxy secret before limiter) | **Verified** against the installed Fastify / `@fastify/rate-limit` sources and tests |
| Argon2 limiter (atomic handoff, bounded queue) | **Implemented and locally tested** (adversarial schedule; mutation-checked) |
| Transaction-pooler compatibility | **Locally simulated** (PgBouncer, full suite 122/122). **Unverified on Supavisor** |
| Supabase role model (non-superuser owner, Data API roles, legacy defaults) | **Locally emulated** (PASS, full suite). **Unverified on a real project** ([checklist](ops/supabase-security-verification.md) §4) |
| Staging access gate for testers | **Implemented and locally tested** (unit + E2E; mutation-checked). Attempt counter **shared across instances** since 23 Nov (API + E2E tests; mutation-checked) |
| Gate in **embedded** mode with the full staging configuration (TLS `verify-full`, two instances) | **Implemented and tested** locally; runs in CI (`test:e2e:embedded-staging`, 8 tests). Unverified on Vercel and Supabase |
| Gate lockout operations (alert log, operator reset) | **Implemented, tested locally and in CI** (API with real PostgreSQL, CLI spawn tests, embedded-staging E2E). The reset is **staging-only** and transactional with its audit event. The event is system-recorded and operator-initiated, **not individually authenticated** (revision 3) |
| Local first-layer limiter: no single-client global drain (S16) | **Implemented, unit-tested** (mutation-checked) |
| Account recovery without email | **Implemented and locally tested** (`admin:reset-link`) |
| Encrypted backup / fail-closed restore | **Implemented and drilled locally** |
| Branch protection | Not active; procedural control |
| Hosted deployment | **Blocked** (B1, B2): founder decisions |

## 4. Blockers and decisions

| # | Item | Owner |
| --- | --- | --- |
| B1 | Vercel Hobby terms ("non-commercial personal use only"): stay local, ask Vercel in writing, or approve Pro (outside $0) | **Founder** |
| B2 | Supabase free-project slots: pause or delete a FortaFlow-org project, and create a separate SYNODOS org | **Founder** |
| B3 | No hosted email at $0: operator-assisted recovery accepted, or a later spending decision | Founder (informational) |
| B1/B2 evidence | Written answers to the drafted enquiries ([ops/provider-enquiries.md](ops/provider-enquiries.md)), not yet submitted | **Founder** |
| B5 | Supabase restore window: 90 days (docs, 23 Nov) vs 1 year (earlier note). Ask Supabase (enquiry Q6) | Founder |
| B4 | Real-project verification (Supabase checklist §4) and first-deploy verification (packaging, TLS, pooler) | Engineering, after B1/B2 |
