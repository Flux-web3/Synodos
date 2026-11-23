# Staging operations runbook: monitoring, backups, recovery, incidents

**Status:** procedures prepared. **Staging is not provisioned**, so nothing here is active.

Each capability is tagged:

- **[built]:** exists in the code and is tested.
- **[vendor]:** requires a vendor setting once accounts exist.
- **[todo]:** needs implementation.

The general runbooks (local setup, migrations, rollback, troubleshooting) remain in
[../runbooks.md](../runbooks.md).

## 1. Signals to watch

| Signal | Source | Status | Alert rule (staging) |
| --- | --- | --- | --- |
| Liveness | `GET /health` → `{status:ok, mode:PAPER, liveTrading:false}` | [built] | Render health check fails 3× → page |
| Readiness | `GET /health/ready` → 503 `database_unavailable` / `migrations_out_of_sync` | [built] | Any 503 for more than 2 min → page |
| Startup refusal | `[startup] FATAL …` (migrations, over-privileged role, config) | [built] | Deploy fails and the previous version stays live (pre-deploy and health-gated deploy; verify on Render) |
| Migration drift | Readiness 503 with `pending`/`modified` | [built] | Page |
| Auth failures | `audit_events.action = 'auth.login_failed'` | [built] (data) / [todo] (dashboard) | > 50 per 10 min → investigate (credential stuffing) |
| Rate-limit events | HTTP 429 on `/auth/*`; `x-ratelimit-*` headers | [built] | 429 rate > 5 % of auth requests → investigate |
| Unexpected authorization failures | HTTP 403 `FORBIDDEN` (proxy secret) or `CSRF_REJECTED` | [built] | Any 403 FORBIDDEN in staging → secret mismatch or direct probing |
| Paper execution errors | `REPORT_PERSISTENCE_FAILED` 503, `EXECUTION_RECORDING_FAILED` 500; reports in `RECONCILIATION_REQUIRED` | [built] | Any → investigate the same day |
| Reconciler | Logs `reconciled stale orders` (warn) and `stale-order reconciliation failed` (error) | [built] | Any error → investigate; `leftForManualReview` > 0 → manual review |
| Integrity | `REPORT_INTEGRITY_FAILURE`; report integrity `MISMATCH` | [built] | **Incident (§5)** |
| Resources | CPU, memory, restarts (Render); DB connections and disk (provider) | [vendor] | Memory > 80 % for 10 min; DB connections > 80 % of the limit |
| Error tracking | Structured JSON logs with request ids | [built] / [vendor] log drain | Log retention below 7 days → configure a drain [todo] |
| Synthetic E2E probe | Run the Playwright smoke against staging on a schedule | [todo] | Failure → page |

**Log retention:** Vercel runtime logs are kept 1 day on Pro, per the plan comparison. Render retention
depends on the workspace plan (unverified). Staging needs at least 7 days of searchable logs, which means
a log drain [vendor] or an explicit acceptance of the vendor default.

## 2. Backups and restore

| Option | Mechanism | Frequency / retention | Cost |
| --- | --- | --- | --- |
| B: Render PG paid | Point-in-time recovery | Continuous; 3 days (Hobby workspace), 7 (Pro) | Included |
| A: Supabase Pro | Daily backups; PITR add-on | Daily; PITR window per add-on | PITR $100 per 7 days |
| Both | Logical `pg_dump -Fc` (owner) | Before every migration in staging, plus weekly | Free |

**Restore drill [built locally, vendor pending]:**

1. Take a logical dump.
2. Restore it into a **new** database.
3. Run `select apply_app_grants()`.
4. Run `scripts/db/verify-lockdown.sql` and `verify-runtime-negative.sql`.
5. Compare row counts for users, reports, fills and ledger.
6. Start the API against the restored DB and check readiness.

The local version of this drill passed in WP1 (see the runbooks). On staging it must be repeated
**monthly**, and the provider-native PITR restore once before external users.

**Acceptance:** measured RTO ≤ 60 min and RPO ≤ 24 h (S1). Record both in the drill log.

## 3. Deploy and rollback

1. **Pre-deploy (Render):** `pnpm --filter @synodos/api db:migrate:deploy`. Owner credential only. A
   non-zero exit aborts the deploy (verified locally on the built artifact).
   - Whether pre-deploy commands are available on the chosen instance type is **unverified**. If they are
     not, run migrations as a manual release step before deploy.
2. **Start:** `pnpm --filter @synodos/api start`. The health check path is `/health/ready`.
3. **Web:** a Vercel production deployment of `apps/web`, with `API_ORIGIN`, `INTERNAL_PROXY_SECRET` and
   `TRUSTED_CLIENT_IP_HEADER=x-forwarded-for`.
4. **Rollback:** redeploy the previous build. Migrations are forward-only; a build older than the
   database refuses to start (`unknown=`), which is intended. Correct the database with a new migration.

## 4. Smoke test after every staging deploy

```bash
curl -s https://<api>/health/ready                                    # {"status":"ready"}
curl -s -o /dev/null -w '%{http_code}\n' https://<api>/auth/session   # 403 (direct access refused)
curl -s https://<web>/api/health                                      # proxied liveness
# Client-IP chain: two failed logins from your browser decrement x-ratelimit-remaining by 1 each;
# a different network (e.g. phone hotspot) starts from the full limit.
```

Then complete one paper probability trade through the UI. The report must show
**Snapshot integrity: VERIFIED**.

## 5. Incident response

1. **Classify:** integrity (MISMATCH, ledger inconsistency), security (Data API rows returned, secret
   exposure, unexpected 403 bursts), or availability.
2. **Contain:**
   - Integrity or security: rotate `INTERNAL_PROXY_SECRET` on both tiers (this cuts off all traffic) or
     suspend the Render service.
   - Supabase exposure: disable the Data API and rotate the anon and service keys.
   - Do **not** delete data. Take a logical dump for forensics.
3. **Investigate:** `audit_events`, `order_events` and `trade_report_events` are append-only. Correlate
   by `x-request-id`.
4. **Recover:** use a corrective migration or new events, never in-place edits.
5. **Record:** timeline, root cause and regression test in `docs/implementation-log.md` and the Notion
   implementation log, within 2 business days.

## 6. Secret rotation

| Secret | Procedure | Impact |
| --- | --- | --- |
| `INTERNAL_PROXY_SECRET` | `openssl rand -hex 32`; set on Render and Vercel; redeploy both | Requests return 403 during the window. Dual-key rotation is [todo] (owner paper-loop direction) |
| `synodos_app` password | As owner: `ALTER ROLE synodos_app PASSWORD …`; update `DATABASE_URL`; restart | Pooled connections recycle |
| Owner / migration credential | Rotate at the provider; update `DATABASE_MIGRATION_URL` | Used only in deploys |
| All user sessions | `UPDATE sessions SET revoked_at = now(), revoked_reason = 'ROTATION' WHERE revoked_at IS NULL;` | Everyone is signed out |

## 7. Measurable staging acceptance criteria

These all apply before staging may be called "ready for internal use":

1. Hosted CI is green on the deployed commit; branch protection is **verified active** (API check).
2. `verify-lockdown.sql` reports OVERALL PASS **on the staging database**, and NEG passes 15 of 15. On
   Supabase, the full Supabase package also passes.
3. The API starts with `APP_ENV=staging` and `DATABASE_SSL=verify-full` with the provider CA. Readiness
   returns 200, and a direct `/auth/session` returns 403.
4. The smoke test (§4) passes, including the client-IP check.
5. A restore drill completes within RTO ≤ 60 min and RPO ≤ 24 h, with verification scripts passing on
   the restored DB.
6. Alerts for readiness, FATAL startup, 5xx and integrity failures fire in a test.
7. Logs are retained for at least 7 days and are searchable by request id.
8. Data remains SYNTHETIC; the trust bar and PAPER labels are visible; there are no venue connections and
   no live path (identity audit tests green).

**External users (private beta) additionally need:**

- email verification and a mailer (DPA reviewed);
- a shared rate-limit store, if there is more than one instance;
- MFA evaluation;
- an independent security assessment (SYN-36);
- legal and data-rights gates.
