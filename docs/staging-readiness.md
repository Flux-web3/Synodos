# Staging readiness — updated 23 November 2026 (WP3 zero-cost correction)

> **Binding constraint (founder, 23 Nov 2026):** the initial staging environment costs **exactly $0**.
>
> - Every earlier paid estimate is withdrawn; **none is required**.
> - Selected design (input to DEC-011):
>   - [ADR-014](adr/014-zero-cost-staging-topology.md) and [ops/staging-architecture-decision.md](ops/staging-architecture-decision.md);
>   - cost [ops/staging-cost-model.md](ops/staging-cost-model.md);
>   - operations [ops/staging-operations-runbook.md](ops/staging-operations-runbook.md);
>   - consolidated report [ops/wp3-staging-preparation.md](ops/wp3-staging-preparation.md).

**Status: staging is NOT provisioned.** No account or project was created, nothing was deployed, no card
was added and no cost was incurred.

## 1. Target architecture (zero-cost; pending the founder's DEC-011 decision)

```
Browser ──HTTPS──▶ Render FREE web service "synodos-staging"   (one container, 512 MB, sleeps when idle)
                   scripts/staging/start-single-service.mjs
                     ├─ Next.js  (public $PORT)   nonce CSP; server session checks; no secrets in client code
                     │    /api/* proxy adds x-synodos-proxy-auth: <INTERNAL_PROXY_SECRET>
                     │    env allowlist: no DATABASE_* in this process
                     ▼
                     └─ API (Fastify) on 127.0.0.1:4000 ONLY — not reachable from the internet
                          proxy secret still required (defence in depth); in-process reconciler
                          ▼ TLS verify-full, role synodos_app (least privilege, created with SQL)
                   Neon FREE PostgreSQL 16 (scale-to-zero; suspends at quota, never bills)
                     ▲ owner credential (neondb_owner) used ONLY from the owner's workstation
                       for migrations and encrypted backups. It is never stored on Render
```

Paper only, synthetic data only. The deterministic mock provider is used; no venue or crypto data source
is connected (DEC-015, DEC-017; SYN-87/88 Blocked).

## 2. Environment separation

| | local | test / CI | internal staging ($0) | production (future, separate decision) |
| --- | --- | --- | --- | --- |
| `APP_ENV` | `local` | `test` | `staging` | `production` |
| Migrations | auto at startup (owner URL) | auto / global setup | **owner step from a workstation**; the server only verifies | release step |
| DB TLS | `disable` allowed | `disable` allowed | `verify-full` | **`verify-full` only** |
| Runtime role | `synodos_app` (warning if over-privileged) | `synodos_app` | `synodos_app` (**fatal** if over-privileged) | same |
| Proxy secret | optional | E2E test value | **required** (≥ 32 chars) | required |
| Cookies | not Secure | not Secure | Secure `__Host-` | Secure `__Host-` |
| Mail | console (stdout) | memory | **none: hosted email disabled.** The API reports `passwordResetEmail:false`; reset returns 503 | provider + DPA (future) |
| Backups | — | — | manual encrypted `pg_dump` (`age`) | managed + PITR (future) |
| Data | synthetic | synthetic | synthetic, labelled | not approved |
| Databases | `synodos_dev` | `synodos_test`, `synodos_e2e`, `neondb_test` (emulation) | dedicated Neon project | dedicated project |

Staging and production must never share a database, credentials or proxy secret.

## 3. Secrets and configuration inventory

Full reference: [ops/staging-environment-matrix.md](ops/staging-environment-matrix.md) and [environment.md](environment.md).

| Variable | Secret? | Consumer | Staging source |
| --- | --- | --- | --- |
| `DATABASE_URL` (role `synodos_app`) | **Yes** | API process | Render env (secret) |
| `DATABASE_MIGRATION_URL` (owner) | **Yes** | owner workstation only | **Never on Render.** The launcher refuses to start if it is present |
| `INTERNAL_PROXY_SECRET` | **Yes** | both processes of the one service | Render env (secret); `openssl rand -hex 32` |
| `synodos_app` password | **Yes** | used once by `create-app-role.sql` | owner password manager |
| Backup private key (`age`) | **Yes** | restore only | offline, with the owner |
| `WEB_ORIGIN`, `PUBLIC_WEB_URL` | No | API | `https://<service>.onrender.com` |
| `API_ORIGIN` | No | web | **set by the launcher** (`http://127.0.0.1:4000`); an override is refused |
| `TRUST_PROXY_HOPS` | No | API | `0` |
| `TRUSTED_CLIENT_IP_HEADER` | No | web | **unset** until verified on Render (runbook §5 step 4) |
| `STAGING_BASE_URL` | No | GitHub Actions variable | enables the daily health check |

No `NEXT_PUBLIC_*` variables exist. Startup errors name variables, never values (tested).

## 4. Deployment sequence (staging)

Exact commands: [ops/staging-operations-runbook.md](ops/staging-operations-runbook.md) §2 and §4.

1. **Once:** create the runtime role with SQL as the Neon owner, using `scripts/db/create-app-role.sql`.
   Never use the Neon console for it: console roles join `neon_superuser` and are refused (tested).
2. **Per release:**
   1. the change is merged with three green checks;
   2. record the SHA;
   3. take an encrypted backup;
   4. `db:migrate:deploy` from the workstation using the owner URL;
   5. `verify-lockdown.sql` and `verify-runtime-negative.sql`.
3. **Deploy:** a Render manual deploy of the recorded SHA (`autoDeploy` off). The build is
   `pnpm install --frozen-lockfile && pnpm build`; the start command is
   `node scripts/staging/start-single-service.mjs`.
4. **The server refuses to start** (exit 1) if any of these holds:
   - migrations are pending, modified or unknown;
   - the runtime role is over-privileged;
   - the configuration is invalid;
   - `DATABASE_MIGRATION_URL` is present on the host.
5. **Health check:** `/api/health/ready` (proxied). It covers the web tier, the API, Neon and migration
   sync.
6. **Smoke test:** runbook §5.

## 5. Staging safety controls (enforced in code or by the database)

- Paper only: `CHECK (mode = 'PAPER')`, no live adapter, venues not execution-eligible (ADR-010).
- Synthetic data only: the mock provider labels every market "fictional"; the UI shows "Simulated market data".
- Append-only history holds even against the application: the runtime role cannot DELETE, TRUNCATE,
  ALTER or disable triggers, and cannot execute `apply_app_grants()` (check R7; migration 0010).
- The API is not internet-facing in staging (loopback). The proxy secret is still required.
- Password hashing is bounded to 2 concurrent argon2id operations per process, so login bursts cannot
  exhaust the 512 MB instance.
- No venue-account connection or customer trading authorization exists in the current MVP. SYNODOS
  application login is enabled. No venue passwords, seed phrases or private keys are collected. Future
  venue-issued API authorization is governed by the [venue account authorization model](venue-account-authorization.md)
  and is not implied by staging readiness.

## 6. Readiness checklist

| Item | Status |
| --- | --- |
| Fail-loud startup (migrations, privileges, configuration, owner credential on host) | **Verified locally** (tests + staging-mode launcher drill) |
| Neon-compatible privileges (non-superuser owner): migrations, lockdown, runtime refusals, full integration suite; console-style roles rejected | **Verified in emulation** locally, and added to CI. **Not yet run on a real Neon project** |
| Single-service launcher (loopback API, env isolation, crash propagation, memory < 512 MB) | **Verified locally** |
| Honest email capability (API 503, no token, UI notice) | **Verified** (API tests, mutation-checked; E2E) |
| Encrypted backup and restore | **Verified locally** (drill passed; it found and fixed the 0010/R7 gap). No managed backup or PITR claimed |
| TLS `verify-full` | Implemented and tested. **Not verified against Neon's real certificate** |
| Hosted CI green | Recorded on the WP3 pull request |
| Trusted client-IP header on Render | **Unverified; left unset** (fails safe: one shared bucket) |
| Branch protection | **Not active.** May be unavailable at $0 on a private repo. Procedural control in [ops/branch-protection.md](ops/branch-protection.md) §5 |
| Accounts, projects, secrets | **Not provisioned** (owner action after DEC-011; all free, no card) |
| Monitoring | Daily GitHub Actions check (inert until `STAGING_BASE_URL` is set) and free dashboards |
| Provider terms for internal pre-release testing | **Owner review required** (Render and Neon; [decision record](ops/staging-architecture-decision.md) §6) |

## 7. Blockers and decisions (none requires spending)

| # | Item | Owner | Needed for |
| --- | --- | --- | --- |
| B-1 | DEC-011: approve the zero-cost topology (or choose local-only) | Founder | Creating free accounts |
| B-2 | Read the Render and Neon terms for internal pre-release testing | Founder | Same |
| B-3 | Mail: **deferred by the $0 constraint.** Hosted email is disabled honestly; no domain or provider in this phase | — | Not needed for internal staging |
| B-4 | Branch protection: try once on Free. Otherwise the procedural control applies (no upgrade, no public repo) | Repo owner | Safe merges |
| B-5 | Supabase real-project verification: needed **only** if Supabase Free replaces Neon | Owner + engineering | Fallback only |
| B-6 | Single-instance constraint (in-memory rate limit, in-process reconciler) | Engineering | Scaling, not internal staging |
