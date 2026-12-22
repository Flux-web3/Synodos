# Staging environment matrix and secrets inventory

**Target:** one Vercel project with the API in-process, plus Supabase
([ADR-014](../adr/014-zero-cost-staging-topology.md)).

**Status:** reference specification.

- **No staging environment exists.** No credential has been generated or stored.
- Hosting is blocked (B1, B2) until the founder decides.
- Values below are placeholders or non-secret defaults.

**Classification:**

- **PUB:** public configuration.
- **SEC:** application secret.
- **INFRA:** infrastructure credential.
- **OPT:** optional with a safe default.
- **TEST:** test-only.

None of these variables reaches the browser; there are no `NEXT_PUBLIC_*` variables. In embedded mode the
API runs **inside the web function**, so the server-side environment of that one Vercel project holds both
the web and the API variables. They are server-only and covered by the bundle scans in E2E
(`staging-gate.spec.ts`).

## 1. Vercel project (root `apps/web`): server-side environment

| Variable | Class | Local | CI / E2E | Vercel staging | Notes |
| --- | --- | --- | --- | --- | --- |
| `APP_ENV` | PUB | `local` | `test` | `staging` | Turns on every fail-loud check and the **staging access gate** |
| `API_EMBEDDED_MODULE` | PUB | unset (HTTP to `API_ORIGIN`) | embedded E2E: absolute path | `../api/dist/serverless.js` (relative to the function's working directory; **verify on the first real deploy**) | Selects in-process API dispatch (`src/lib/apiTransport.ts`) |
| `API_ORIGIN` | PUB | `http://127.0.0.1:4000` | `http://127.0.0.1:4100` | unset (embedded) | HTTP mode only |
| `DATABASE_URL` | **INFRA** | `synodos_app` local | `synodos_app` CI | `synodos_app` @ **Supavisor transaction pooler** `aws-<region>.pooler.supabase.com:6543`, `sslmode` per `DATABASE_SSL` | Runtime role only; startup refuses an owner/BYPASSRLS/over-privileged role |
| `DATABASE_POOL_MODE` | PUB | `session` | `session` (pooler job: `transaction`) | **`transaction`** | Transaction poolers reject startup parameters; requires the role-level `statement_timeout` (startup refuses without it) |
| `DATABASE_POOL_MAX` | OPT | `10` | — | `2`–`3` | Per Fluid-compute instance |
| `DATABASE_SSL` / `DATABASE_SSL_CA_FILE` | PUB | `disable` | `disable` | `verify-full` + Supabase server root certificate | The CA file must be packaged (verify on deploy) |
| `DATABASE_MIGRATION_URL` | **INFRA** | owner placeholder | owner placeholder | **NEVER set on Vercel** | Owner workstation only (session pooler :5432) |
| `RATE_LIMIT_STORE` | PUB | `memory` | `memory` / `postgres` in tests | **`postgres`** | Required for serverless (startup refuses `memory`) |
| `CRON_SECRET` | **SEC** | unset | E2E test literal | `openssl rand -hex 32` | Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`; without it `/internal/reconcile` does not exist. Required for serverless |
| `INTERNAL_PROXY_SECRET` | **SEC** | optional | E2E literal | `openssl rand -hex 32` | Still required: the in-process API enforces it on every request |
| `STAGING_ACCESS_SECRET` | **SEC** | unset (gate off) | E2E literal (gated stack) | `openssl rand -base64 32` (≥ 43 chars, ≥ 10 distinct, ≠ proxy secret) | Shared with invited testers **out of band**; rotate to revoke everyone |
| `WEB_ORIGIN` / `PUBLIC_WEB_URL` | PUB | `http://localhost:3000` | per stack | `https://<project>.vercel.app` | CSRF origin check; links in reset URLs |
| `TRUSTED_CLIENT_IP_HEADER` | PUB | unset | `x-forwarded-for` (emulated) | **`x-forwarded-for`** | Vercel overwrites it at the edge (Vercel docs); the API trusts the assertion only with the proxy secret |
| `TRUST_PROXY_HOPS` | PUB | `0` | `0` | `0` | — |
| `MAIL_TRANSPORT` | PUB | `console` | `memory` | `console` → `deliverable=false` | Reset requests return 503; UI says email is unavailable |
| `AUTH_RATE_LIMIT_PER_MINUTE` | OPT | `10` | test values | `10` | Shared Postgres buckets per client IP |
| `RECONCILE_INTERVAL_MS`, `ORDER_*_TTL_MS` | OPT | defaults | defaults | **defaults (unchanged)** | Request-triggered sweep cadence = interval |
| `INTEL_PIPELINE_MODE` | PUB | `inline` | `inline` | **`worker`**, with a worker process on its own host | [hosting-configuration.md](hosting-configuration.md) §3 and §5 list the worker's own variables |
| `LOG_LEVEL` | OPT | `info` | `silent` / `warn` | `info` | Credential redaction (top level and nested) |

Project settings:

- root directory `apps/web`;
- `apps/web/vercel.json`: install, build (API bundle first), one daily cron, `maxDuration` 30 s;
- `next.config.ts` traces `../api/dist`, `../api/migrations` and the API's dependencies into the functions;
  the trace manifest is verified locally.

## 2. Supabase project (dashboard settings, not variables)

| Setting | Value |
| --- | --- |
| Organisation | **A separate SYNODOS org** (not "FortaFlow Org"), created only after one existing account-wide Free-project slot has been freed by explicitly pausing a current project |
| Data API | **Disabled** (Integrations → Data API) |
| SSL enforcement | On |
| Runtime role | `synodos_app`, created **with SQL** by `postgres` (`scripts/db/create-app-role.sql`, including `ALTER ROLE … SET statement_timeout`) |
| Supabase Auth, Storage, Realtime | Not used |

## 3. Client-IP chain

```
Browser ─▶ Vercel edge (OVERWRITES x-forwarded-for with the client IP)
             └─▶ same function: /api route handler reads TRUSTED_CLIENT_IP_HEADER, validates a literal IP,
                 sets x-synodos-client-ip, adds x-synodos-proxy-auth
                   └─▶ in-process Fastify: proxy-secret hook (instance-level onRequest) sets trustedClientIp
                         └─▶ rate limiter (route-level onRequest) keys on it → shared Postgres bucket
```

A client-supplied `x-synodos-client-ip` is never forwarded. Without the proxy secret the API answers 403
before the limiter runs (tested).

## 4. Secret generation (owner, later, straight into the Vercel dashboard)

```bash
openssl rand -hex 32        # INTERNAL_PROXY_SECRET
openssl rand -hex 32        # CRON_SECRET
openssl rand -base64 32     # STAGING_ACCESS_SECRET (share with testers out of band; never in a URL or chat)
openssl rand -base64 33     # synodos_app password (used once with create-app-role.sql)
age-keygen -o synodos-backup.key   # backup key; private key stays offline
```

- The owner (`postgres`) password and the session-pooler URL live **only in the owner's password
  manager**: never in Vercel, GitHub or the repository.
- **Never reuse FortaFlow's credentials, keys or Resend key.**

## 5. Never configured

- Venue credentials of any kind; a live-trading flag (`LIVE_EXECUTION_RELEASED` is a constant).
- `NEXT_PUBLIC_*` secrets.
- The owner credential on Vercel or in GitHub secrets.
- A Supabase service-role key or anon key anywhere in SYNODOS: the Data API is not used.
- A payment method on any provider during the $0 phase.
