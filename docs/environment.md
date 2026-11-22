# Environment variables

All variables are validated at startup (`apps/api/src/config.ts`); invalid configuration aborts the process
and reports variable **names** only, never values. `.env.example` contains local placeholders only. Deployed
values belong in the platform secret manager (Render / Vercel environment settings) and must never be committed.

## API (`apps/api`)

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `APP_ENV` | yes | — | `local`, `test`, `staging`, `production` |
| `HOST` / `PORT` | no | `127.0.0.1` / `4000` | Use `0.0.0.0` on Render |
| `LOG_LEVEL` | no | `info` | `silent` disables logging (tests) |
| `DATABASE_URL` | yes | — | **Secret.** Supabase from Render: Supavisor **session** pooler, port 5432 |
| `DATABASE_SSL` | no | `disable` | `require` or `verify-full`; `disable` is rejected in staging/production |
| `DATABASE_POOL_MAX` | no | `10` | Size against the pooler's connection limit |
| `DATABASE_STATEMENT_TIMEOUT_MS` | no | `10000` | |
| `WEB_ORIGIN` | yes | — | Exact browser origin of the web app (CSRF origin check); must be https when deployed |
| `PUBLIC_WEB_URL` | yes | — | Base for links in emails |
| `SESSION_IDLE_HOURS` | no | `12` | Sliding idle expiry |
| `SESSION_ABSOLUTE_DAYS` | no | `7` | Absolute expiry |
| `COOKIE_SECURE` | no | true when deployed | Cannot be false in staging/production |
| `AUTH_RATE_LIMIT_PER_MINUTE` | no | `10` | Per IP, per auth route; in-memory (single instance) |
| `TRUST_PROXY_HOPS` | no | `0` | Trusted reverse-proxy hops in front of the API. Must match the real chain (e.g. Vercel → Render). `0` ignores `X-Forwarded-For` |
| `PASSWORD_RESET_TTL_MINUTES` | no | `30` | |
| `PAPER_STARTING_CASH` | no | `10000` | Simulated capital for new portfolios |
| `PROVIDER_TIMEOUT_MS` | no | `3000` | Market-data provider call timeout |
| `MAIL_TRANSPORT` | no | `console` | `console` prints dev mail in local/test only; `memory` for tests. No production mailer yet |
| `MIGRATIONS_DIR` | no | auto | Override migrations location |

Test-only: `TEST_DATABASE_URL` (integration tests; database name must end in `_test`), `E2E_DATABASE_URL`
(Playwright; must end in `_e2e`). The reset scripts refuse any other database name.

## Web (`apps/web`)

| Variable | Required | Notes |
| --- | --- | --- |
| `API_ORIGIN` | yes (production) | Server-side only. Read **at runtime** by the `/api/*` route handler and the session check, so one build can be promoted across environments. Defaults to `http://127.0.0.1:4000` only in `next dev` |

No secret is ever exposed to the browser: there are no `NEXT_PUBLIC_*` variables.
