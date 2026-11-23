# Staging environment matrix and secrets inventory (WP3)

**Status:** reference specification. **No staging environment exists.** No credential was generated
or stored. All values below are placeholders or non-secret defaults.

Classification:

- **PUB:** public, non-sensitive configuration.
- **SEC:** private application secret.
- **INFRA:** infrastructure credential (database or platform).
- **OPT:** optional; the default is safe.
- **TEST:** test-only.

None of these variables reaches the browser. There are no `NEXT_PUBLIC_*` variables. The web app reads
its server-only variables through `import 'server-only'` (`apps/web/src/lib/serverEnv.ts`).
**Verified 22 Nov 2026:** a grep of the production `.next/static` client chunks finds 0 occurrences of
`INTERNAL_PROXY_SECRET`, `x-synodos-proxy-auth`, `TRUSTED_CLIENT_IP_HEADER`, `x-synodos-client-ip`,
`API_ORIGIN` and `DATABASE_URL`.

> **Zero-cost topology (23 Nov 2026, [ADR-014](../adr/014-zero-cost-staging-topology.md)):**
>
> - Staging is **one Render Free web service**. `scripts/staging/start-single-service.mjs` runs both
>   processes from the same service environment.
> - The API child gets `HOST=127.0.0.1` and `PORT=API_INTERNAL_PORT` (default `4000`).
> - The web child gets an **allowlisted** environment: `INTERNAL_PROXY_SECRET`, `TRUSTED_CLIENT_IP_HEADER`,
>   `PATH`/locale and `NODE_OPTIONS_WEB`. `API_ORIGIN` is forced to the loopback API.
> - The database is **Neon Free**. Vercel and Supabase columns below apply only to the withdrawn paid
>   options and the Supabase fallback.

## 1. API (`apps/api`, API process of the single Render Free service)

| Variable | Class | Local | CI | Staging | Production | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `APP_ENV` | PUB | `local` | `test` | `staging` | `production` | `staging`/`production` turn on every fail-loud check |
| `HOST` / `PORT` | PUB | `127.0.0.1` / `4000` | — | **set by the launcher**: `127.0.0.1` / `API_INTERNAL_PORT` (the public `PORT` belongs to the web process) | separate decision | |
| `API_INTERNAL_PORT` | OPT | — | — | `4000` | — | Launcher only; must differ from `PORT` (enforced) |
| `LOG_LEVEL` | OPT | `info` | `silent` | `info` | `info` | Logs redact credentials (top level and nested) |
| `DATABASE_URL` | **INFRA** | `synodos_app` local placeholder | `synodos_app` CI placeholder | `synodos_app` @ **Neon** `?sslmode=verify-full`, created **with SQL** (console roles join `neon_superuser` and are refused). Supabase fallback: Supavisor session pooler, port 5432 | same | The runtime role must never be the owner (startup refuses) |
| `DATABASE_MIGRATION_URL` | **INFRA** | owner placeholder | owner placeholder | **Never set on Render.** Owner workstation only (migrations, backups); the launcher refuses to start if it is present | — | Must differ from `DATABASE_URL` when deployed (startup refuses) |
| `DATABASE_SSL` | PUB | `disable` | `disable` | **`verify-full`** (Neon: public CA chain, no CA file) | **`verify-full` only** (enforced) | |
| `DATABASE_SSL_CA_FILE` | PUB (a public CA) | — | — | path to the provider CA PEM | same | A missing file aborts startup. Supabase: download from Database Settings → SSL Configuration |
| `DATABASE_POOL_MAX` | OPT | `10` | — | `5` | sized to the pooler | Supabase Micro: 60 direct / 200 pooler clients (per Supabase docs) |
| `DATABASE_STATEMENT_TIMEOUT_MS` | OPT | `10000` | — | `10000` | `10000` | |
| `WEB_ORIGIN` | PUB | `http://localhost:3000` | — | `https://<staging-web-host>` | prod host | Must be https when deployed (enforced). Used for the CSRF Origin check |
| `PUBLIC_WEB_URL` | PUB | same | — | same | same | Links in emails |
| `INTERNAL_PROXY_SECRET` | **SEC** | unset (optional) | — (E2E uses a test-only literal) | **required**, ≥ 32 chars; set once on the single service | required | Both processes read the same variable. Rotation: [staging-operations-runbook.md](staging-operations-runbook.md) §7 |
| `TRUST_PROXY_HOPS` | PUB | `0` | `0` | **`0`** | `0` | Hop counting through Render's edge is undocumented, so keep `0` and use the trusted client-IP header instead (§3) |
| `COOKIE_SECURE` | OPT | false | false | true (default; false refused) | true | |
| `SESSION_IDLE_HOURS` / `SESSION_ABSOLUTE_DAYS` | OPT | `12` / `7` | — | same | same | |
| `AUTH_RATE_LIMIT_PER_MINUTE` | OPT | `10` | test values | `10` | `10` | Per trusted client IP. Until the header is verified on Render, all staging users share one bucket (fails safe). In-memory, single instance |
| `PASSWORD_RESET_TTL_MINUTES` | OPT | `30` | — | `30` | `30` | Not used in staging: reset requests return 503 `EMAIL_DELIVERY_UNAVAILABLE` before a token exists |
| `MAIL_TRANSPORT` | PUB | `console` (deliverable) | `memory` | `console` → **`deliverable=false`**: `GET /auth/capabilities` reports `passwordResetEmail:false`, and the UI says email is unavailable | — | **Hosted email is disabled under the $0 constraint.** No domain or provider. The FortaFlow Resend key must not be reused |
| `PAPER_STARTING_CASH` | OPT | `10000` | — | `10000` | — | Simulated capital |
| `PROVIDER_TIMEOUT_MS` | OPT | `3000` | — | `3000` | — | |
| `RECONCILE_INTERVAL_MS`, `ORDER_AUTHORIZED_TTL_MS`, `ORDER_UNKNOWN_TTL_MS` | OPT | defaults | — | defaults | defaults | Reconciler inside the API process |
| `MIGRATIONS_DIR` | OPT | auto | auto | auto | auto | |

## 2. Web (`apps/web`, web process of the single Render Free service)

| Variable | Class | Local | CI/E2E | Staging | Production | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `API_ORIGIN` | PUB (server-only) | `http://127.0.0.1:4000` (dev default) | `http://127.0.0.1:4100` | **forced by the launcher** to `http://127.0.0.1:<API_INTERNAL_PORT>`; setting another value is refused | prod | Read at request time |
| `INTERNAL_PROXY_SECRET` | **SEC** | unset | E2E literal | the service's single variable | same | Passed to the web process by the launcher allowlist |
| `TRUSTED_CLIENT_IP_HEADER` | PUB | unset | `x-forwarded-for` (emulated) | **unset** until the runbook §5 step-4 forgery test passes on Render | same | Set **only** where the platform overwrites the header at its edge. Render's behaviour is unverified (community reports conflict). Unset means no assertion (fails safe) |
| `NODE_ENV` | PUB | set by Next.js | — | — | — | |

## 3. Client-IP chain (decided in WP3; Vercel no longer in the path)

> **Zero-cost update:** the web tier is now on Render. The Vercel guarantee below no longer applies.
> `TRUSTED_CLIENT_IP_HEADER` stays unset, so all users share one bucket, until a candidate header passes the
> forgery test ([runbook](staging-operations-runbook.md) §5). The API-side rule is unchanged: the assertion
> is trusted only with the proxy secret.

```
Browser ─▶ Vercel edge (overwrites X-Forwarded-For with the TCP peer)
             └─▶ web proxy route: reads TRUSTED_CLIENT_IP_HEADER, validates a literal IP
                   └─▶ Render edge (Cloudflare + load balancer: APPENDS to X-Forwarded-For)
                         └─▶ API: trusts x-synodos-client-ip ONLY with a valid INTERNAL_PROXY_SECRET
```

- **Why not hop counting:** Render's public material says traffic crosses Cloudflare and Render load
  balancers and that a client-supplied `X-Forwarded-For` is kept and appended to. No hop count is
  documented. With `TRUST_PROXY_HOPS=0`, every user shares one rate-limit bucket. With a guessed value,
  the client IP may be spoofable.
- **Vercel:** its request-header documentation states that `x-forwarded-for` is overwritten and not
  passed through from external clients. The value is therefore trustworthy at the web tier.
- **Implemented and tested (WP3):**
  - the API trusts `x-synodos-client-ip` only on proxy-authenticated requests (`apps/api/src/http/security.ts`);
  - the rate limiter is keyed on it (`app.ts`);
  - the web proxy sets it only when `TRUSTED_CLIENT_IP_HEADER` is configured, and never forwards a
    client-supplied copy (`apps/web/src/lib/serverEnv.ts`, `route.ts`).
- **Tests:** three API tests and one end-to-end test. One API test fails if the keying change is reverted.
- **Still to verify on staging:** that Vercel delivers exactly one client IP in `x-forwarded-for` to the
  route handler (smoke test in the runbook).

Sources:

- [Vercel request headers](https://vercel.com/docs/headers/request-headers)
- [Render: How Render handles DDoS attacks](https://render.com/articles/how-render-handles-ddos-attacks)
- community demonstration: [header-test behind Render](https://github.com/johnbeynon/header-test). This is not official, so it is treated as indicative only.

## 4. Secret generation (run later, by the owner, into the platform's secret store)

```bash
openssl rand -hex 32        # INTERNAL_PROXY_SECRET (64 hex chars) — set once on the single Render service
openssl rand -base64 33     # synodos_app database password — used once with scripts/db/create-app-role.sql
```

- Paste values directly into the Render service's environment settings.
- Never put them in a shell history you don't control, in the repository, in tickets or in chat.
- The migration owner credential is Neon's `neondb_owner` connection string. Keep it **only** in the owner's
  local password manager, never on Render (the launcher refuses to start if it is present).
- Backup key: `age-keygen -o synodos-backup.key`. Keep the private key offline. Only the public `age1…`
  recipient is used when taking backups.

## 5. What must never be configured (enforced or prohibited)

- No venue credentials of any kind: API keys, OAuth tokens, wallet keys or seed phrases. The schema has
  no place for them (identity audit). The venue-authorization model is disabled and fails closed.
- No live-trading flag. `LIVE_EXECUTION_RELEASED` is a source constant (`false`), not configuration.
- No `NEXT_PUBLIC_*` secrets.
- No owner credential in `DATABASE_URL`, and no `DATABASE_MIGRATION_URL` on the host.
- No payment method on Render, Neon or GitHub during the zero-cost phase.
- No mail-provider key, including FortaFlow's Resend key.
