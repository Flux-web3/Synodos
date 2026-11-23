# Staging readiness — 22 November 2026 (updated in WP3)

> **WP3 update.** The zero-spend preparation package is in [ops/wp3-staging-preparation.md](ops/wp3-staging-preparation.md):
> [architecture decision](ops/staging-architecture-decision.md), [cost model](ops/staging-cost-model.md),
> [environment matrix](ops/staging-environment-matrix.md), [Supabase verification](ops/supabase-security-verification.md)
> and [operations runbook](ops/staging-operations-runbook.md). **DEC-011 awaits the founder's decision.** Real Supabase
> verification is outstanding. Branch protection is inactive. The mail provider is unresolved.

**Status: staging is NOT provisioned.** No account was created, nothing was deployed, and no costs were
incurred. This document describes the target staging environment, what the code already enforces, and
what blocks it. Commands referenced here are verified in [runbooks.md](runbooks.md).

## 1. Target architecture (pending DEC-011 — see [architecture-reconciliation.md](architecture-reconciliation.md))

```
Browser ──HTTPS──▶ Vercel: apps/web (Next.js)                      no secrets in client code; nonce CSP
                     │  /api/* runtime proxy adds x-synodos-proxy-auth: <INTERNAL_PROXY_SECRET>
                     │  and x-synodos-client-ip (from Vercel's overwritten X-Forwarded-For)
                     ▼
                   Render Web Service: apps/api (Fastify)            APP_ENV=staging, TRUST_PROXY_HOPS=0
                     │  rejects any request without the proxy secret (except /health, /health/ready)
                     │  in-process: paper engine + stale-order reconciler (moves to a worker next milestone)
                     ▼ TLS verify-full, role synodos_app (least privilege)
                   PostgreSQL 16 (Supabase, Supavisor SESSION mode :5432 — or Render PG)
                     ▲ owner credential used ONLY by the release step (db:migrate:deploy)
```

Paper only, synthetic data only. Staging uses the deterministic mock provider; no venue or crypto data
source is connected (DEC-015, DEC-017; SYN-87/88 Blocked).

## 2. Environment separation

| | local | test / CI | staging | production |
| --- | --- | --- | --- | --- |
| `APP_ENV` | `local` | `test` | `staging` | `production` |
| Migrations | auto at startup (owner URL) | auto / global setup | **explicit release step**; the server only verifies | same as staging |
| DB TLS | `disable` allowed | `disable` allowed | `require` or `verify-full` | **`verify-full` only** |
| Runtime role | `synodos_app` (warning if over-privileged) | `synodos_app` | `synodos_app` (**fatal** if over-privileged) | same |
| Proxy secret | optional | E2E uses a test-only value | **required** (≥ 32 chars) | required |
| Cookies | not Secure | not Secure | Secure `__Host-` | Secure `__Host-` |
| Mail | console (stdout) | memory | **none yet** (blocker B-3) | none yet |
| Data | synthetic | synthetic | synthetic, labelled | not approved |
| Databases | `synodos_dev` | `synodos_test`, `synodos_e2e` (reset scripts refuse other names) | dedicated project | dedicated project |

Staging and production must never share a database, credentials or proxy secret.

## 3. Secrets and configuration inventory

Full variable reference: [environment.md](environment.md).

| Variable | Secret? | Consumer | Staging source |
| --- | --- | --- | --- |
| `DATABASE_URL` (role `synodos_app`) | **Yes** | API | Render secret env |
| `DATABASE_MIGRATION_URL` (owner) | **Yes** | release step only | Render secret env, ideally scoped to the pre-deploy command |
| `INTERNAL_PROXY_SECRET` | **Yes** | API and web (same value) | Render and Vercel secret env; generate with `openssl rand -hex 32` |
| `DATABASE_SSL_CA_FILE` | No (public CA) | API | file in the deploy image or secret file |
| `synodos_app` password | **Yes** | used once by `scripts/db/create-app-role.sql`; embedded in `DATABASE_URL` | secret manager |
| `WEB_ORIGIN`, `PUBLIC_WEB_URL`, `API_ORIGIN` | No | API / web | env |
| `TRUST_PROXY_HOPS` | No | API | `0` (WP3: hop counting through Render's edge is undocumented) |
| `TRUSTED_CLIENT_IP_HEADER` | No | web | `x-forwarded-for` on Vercel only (Vercel overwrites it) |
| Everything else in `.env.example` | No | API | env defaults |

No `NEXT_PUBLIC_*` variables exist, so nothing reaches the browser bundle. Startup errors name variables,
never values (tested).

## 4. Deployment sequence (staging)

1. **Once per cluster** (administrator): create the runtime role with a secret password:
   `psql "$ADMIN_URL" -v app_password="$SYNODOS_APP_DB_PASSWORD" -f scripts/db/create-app-role.sql`.
2. **Build**: `pnpm install --frozen-lockfile && pnpm build`.
3. **Release step** (Render pre-deploy command): `pnpm --filter @synodos/api db:migrate:deploy`, using
   `DATABASE_MIGRATION_URL`. A non-zero exit aborts the deploy. This was verified for an unreachable
   database and for checksum mismatches.
4. **Start**: `pnpm --filter @synodos/api start`. The server refuses to start (exit 1) if:
   - migrations are pending, modified or unknown;
   - the runtime role is over-privileged;
   - configuration is invalid or missing.
5. **Health check**: Render health check path `/health/ready`. It returns 503
   `migrations_out_of_sync` if the schema drifts while running.
6. **Web**: deploy `apps/web` with `API_ORIGIN` and `INTERNAL_PROXY_SECRET`. `API_ORIGIN` is read at runtime,
   so one build is promoted between environments.
7. **Smoke test** ([runbooks.md](runbooks.md) §4): readiness is 200, a direct API call is 403, register
   and log in to the **SYNODOS application** through the web (not a venue account), and one probability
   paper trade produces a `VERIFIED` report.

The boot drill that proves steps 3–5 against the built artifact is recorded in
[audit-2026-11-22.md](audit-2026-11-22.md) §4.

## 5. Staging safety controls (enforced in code or by the database)

- Paper only: `CHECK (mode = 'PAPER')`, no live adapter, venues not execution-eligible (ADR-010).
- Synthetic data only: the mock provider labels every market "fictional"; the UI shows "Simulated market data".
- Append-only history holds even against the application, because the runtime role cannot DELETE,
  TRUNCATE, ALTER or disable triggers.
- Direct API access is refused. The client IP is trusted only when asserted by the proxy-authenticated web tier (`x-synodos-client-ip`, WP3); rate limits are per end user.
- No venue-account connection or customer trading authorization is present in the current MVP. SYNODOS application login is enabled. No venue passwords, seed phrases or private keys are collected. Future venue-issued API authorization is governed by [venue account authorization model](venue-account-authorization.md) and is not implied by staging readiness.

## 6. Readiness checklist

| Item | Status |
| --- | --- |
| Fail-loud startup (migrations, privileges, configuration) | **Verified** (boot drill + tests) |
| Readiness endpoint reflects migration drift | **Verified** (test) |
| Least-privilege runtime role and grants | **Verified** locally and in CI |
| TLS `verify-full` with CA pinning option | Implemented and tested. **Not verified against a real provider certificate** |
| Release-step migration without dev dependencies | **Verified** (`db:migrate:deploy`) |
| Backup and restore procedure | **Verified locally** (pg_dump/pg_restore drill). Provider PITR not verified |
| Hosted CI green on all 3 jobs | **Verified** on `92b91dc`, run [45068635237](https://github.com/Flux-web3/Synodos/actions/runs/45068635237). The WP3 commit's run is recorded on the PR |
| Database lockdown scripts (`verify-lockdown.sql`, `verify-runtime-negative.sql`) | **Verified locally** (PASS after migration 0009). **Not run on any provider** |
| Supabase Data API lockdown on a real project | **Outstanding** (owner authorization for a throwaway Free project needed) |
| Trusted client-IP chain | Implemented and tested (API + E2E). Vercel behaviour per its docs; **staging smoke test pending** |
| Branch protection on `main` | **Inactive** (GitHub API: "Branch not protected", no rulesets; verified 22 Nov). Owner action: [ops/branch-protection.md](ops/branch-protection.md) |
| Staging accounts, projects and secrets | **Not provisioned** (needs approval) |
| Production mailer | **Not implemented**; provider choice and DPA review unresolved |
| DEC-011 (stack) | **Awaiting founder decision**. WP3 recommends Render PostgreSQL for internal staging ([decision record](ops/staging-architecture-decision.md)) |
| Monitoring and alerting | **Not configured**. Structured JSON logs and request ids exist; see runbooks §7 |

## 7. Blockers and approvals required

| # | Blocker | Owner | Needed for |
| --- | --- | --- | --- |
| B-1 | DEC-011 stack decision | Founder | Creating any staging resource |
| B-2 | Cost approval for staging. Estimates: S1 ≈ $33/month, S2 ≈ $40–59/month, S3 ≈ $138–247/month ([cost model](ops/staging-cost-model.md)). Vercel Hobby is excluded (non-commercial ToS) | Founder | Provisioning |
| B-3 | Mail provider (Resend) account, DPA and adapter | Founder + engineering | Password reset and email verification in staging |
| B-4 | Branch protection: PR required, 3 CI checks, conversations resolved, 0 approvals until a second reviewer exists | Repo owner | Safe merges |
| B-5 | Supabase verification of migrations 0007–0009 and the Data API ([package](ops/supabase-security-verification.md)) | Owner authorization + engineering | Option A only |
| B-6 | Single-instance constraint: in-memory auth rate limit and in-process reconciler | Engineering | Scaling beyond one API instance |
