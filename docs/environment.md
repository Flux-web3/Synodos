# Environment variables

All variables are validated at startup (`apps/api/src/config.ts`); invalid configuration aborts the process
and reports variable **names** only, never values. `.env.example` contains local placeholders only. Deployed
values belong in the platform's environment settings (the Vercel project) and must never be committed.

**Staging target** ([ADR-014](adr/014-zero-cost-staging-topology.md)): one Vercel project. The API runs
in-process in the web function (`API_EMBEDDED_MODULE`), so that project's server-side environment holds the
variables of both tables below. Per-environment values:
[ops/staging-environment-matrix.md](ops/staging-environment-matrix.md).

The single-host launcher (`scripts/staging/start-single-service.mjs`) is used for local-only staging. It:

- runs a loopback API;
- forces `API_ORIGIN`;
- passes the web process an allowlist of variables;
- refuses to start with `DATABASE_MIGRATION_URL` present.

## API (`apps/api`)

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `APP_ENV` | yes | — | `local`, `test`, `staging`, `production` |
| `HOST` / `PORT` | no | `127.0.0.1` / `4000` | Set by the single-service launcher in staging (loopback API) |
| `LOG_LEVEL` | no | `info` | `silent` disables logging (tests) |
| `DATABASE_URL` | yes | — | **Secret.** Runtime connection as the least-privilege role `synodos_app` (never the owner; startup aborts when deployed). Current hosted target: Supabase Supavisor **transaction** pooler (`:6543`), `DATABASE_POOL_MODE=transaction`, `sslmode=verify-full`; role created with SQL, including role-level `statement_timeout`. No real Supabase connection has been verified. Local uses PostgreSQL directly. |
| `DATABASE_MIGRATION_URL` | owner workstation only | falls back to `DATABASE_URL` locally | **Secret.** Owner credential used only by `db:migrate` / `db:migrate:deploy`. For Supabase, use a direct or Supavisor **session-mode** connection (`:5432`) from the owner's workstation; never use the transaction pooler for migrations. Must differ from `DATABASE_URL` when deployed. **Never set on the staging host** (the launcher refuses to start) |
| `DATABASE_SSL` | no | `disable` | `disable` rejected in staging/production; `require` (encrypts, does not authenticate the server) allowed in staging only; **production requires `verify-full`** |
| `DATABASE_SSL_CA_FILE` | no | — | PEM path of the provider CA for `verify-full`. Only valid with `verify-full`; a missing/unreadable file aborts startup |
| `DATABASE_POOL_MAX` | no | `10` | Size against the pooler's connection limit |
| `DATABASE_STATEMENT_TIMEOUT_MS` | no | `10000` | |
| `WEB_ORIGIN` | yes | — | Exact browser origin of the web app (CSRF origin check); must be https when deployed |
| `PUBLIC_WEB_URL` | yes | — | Base for links in emails |
| `SESSION_IDLE_HOURS` | no | `12` | Sliding idle expiry |
| `SESSION_ABSOLUTE_DAYS` | no | `7` | Absolute expiry |
| `COOKIE_SECURE` | no | true when deployed | Cannot be false in staging/production |
| `AUTH_RATE_LIMIT_PER_MINUTE` | no | `10` | Per IP, per auth route; in-memory (single instance) |
| `TRUST_PROXY_HOPS` | no | `0` | Keep `0`. Hop counting is never used; The end-user IP comes from `x-synodos-client-ip`, which is trusted only on proxy-authenticated requests and keys the auth rate limit |
| `PASSWORD_RESET_TTL_MINUTES` | no | `30` | |
| `PAPER_STARTING_CASH` | no | `10000` | Simulated capital for new portfolios |
| `PROVIDER_TIMEOUT_MS` | no | `3000` | Market-data provider call timeout |
| `MAIL_TRANSPORT` | no | `console` | `console` prints dev mail in local/test only and is **undeliverable when deployed**. `GET /auth/capabilities` then reports `passwordResetEmail:false`, and reset requests return 503 `EMAIL_DELIVERY_UNAVAILABLE` without creating a token. `memory` for tests. No hosted mailer (zero-cost phase) |
| `MIGRATIONS_DIR` | no | auto | Override migrations location |
| `INTERNAL_PROXY_SECRET` | staging/production | — | **Secret**, ≥ 32 chars, identical on web and API (one variable in the single staging service). The API refuses any request without it (header `x-synodos-proxy-auth`) except `/health` and `/health/ready` |
| `RECONCILE_INTERVAL_MS` | no | `30000` | Stale-order reconciler period; `0` disables the periodic run (startup run still happens) |
| `ORDER_AUTHORIZED_TTL_MS` | no | `60000` | AUTHORIZED orders older than this are expired (never submitted) and their reservation released |
| `ORDER_UNKNOWN_TTL_MS` | no | `60000` | UNKNOWN orders older than this without fills become FAILED; with fills they are left for manual review |
| `CRON_SECRET` | serverless | — | **Secret** (≥ 32). Bearer for `GET/POST /internal/reconcile` (Vercel Cron). Unset → the route does not exist. Required for serverless |
| `RATE_LIMIT_STORE` | serverless | `memory` | `postgres` shares counters across instances (migration 0011); **required for serverless**. `memory` is per process |
| `DATABASE_POOL_MODE` | no | `session` | `transaction` for a transaction-mode pooler (Supabase Supavisor :6543): no startup parameters, so the role must carry `statement_timeout` (startup refuses otherwise). Migrations always use session mode |

Test-only: `TEST_DATABASE_URL` / `E2E_DATABASE_URL` (runtime role `synodos_app`) and `TEST_ADMIN_DATABASE_URL` /
`E2E_ADMIN_DATABASE_URL` (owner, used only to reset and migrate). Database names must end in `_test` / `_e2e`;
the reset scripts refuse any other name.

## Web (`apps/web`)

| Variable | Required | Notes |
| --- | --- | --- |
| `TRUSTED_CLIENT_IP_HEADER` | optional | Server-only. Set only to a platform header that the selected hosting edge is verified to overwrite with the actual client IP. The current target is Vercel, but no SYNODOS Vercel deployment exists and the edge behaviour is not yet verified in a real project. Keep it unset until the deployed-host spoofing/forgery test in the staging runbook §5 passes. When configured, the proxy validates the value and sends `x-synodos-client-ip`; unset means no assertion (safe default) |
| `INTERNAL_PROXY_SECRET` | staging/production | **Secret.** Same value as the API's; added server-side by the `/api/*` proxy and the session check |
| `API_ORIGIN` | yes (production); forced by the staging launcher | Server-side only. Read **at runtime** by the `/api/*` route handler and the session check, so one build can be promoted across environments. Defaults to `http://127.0.0.1:4000` only in `next dev` |
| `API_EMBEDDED_MODULE` | embedded mode | Path to `apps/api/dist/serverless.js`: the API is dispatched in-process (`src/lib/apiTransport.ts`) instead of over HTTP; `API_ORIGIN` unused |
| `APP_ENV` | staging | `staging` turns on the **staging access gate** (`src/lib/stagingGate.ts`) in front of every page and `/api/*` route |
| `STAGING_ACCESS_SECRET` | staging | **Secret** (≥ 43 base64/hex chars, ≥ 10 distinct, ≠ proxy secret). The gate fails closed (503) if missing or weak |
| `WEB_ORIGIN` | staging | Exact public origin; the access form's same-origin check |

No secret is ever exposed to the browser: there are no `NEXT_PUBLIC_*` variables.

Secret classification, consumers and staging sources: [staging-readiness.md](staging-readiness.md) §3.
