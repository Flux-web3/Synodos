# Operational runbooks

Commands marked **[verified]** were run successfully in the build environment on 22 Nov 2026, against
local PostgreSQL 16 or the built artifact. Commands marked **[provider]** depend on an environment that does
not exist yet (DEC-011) and have **not** been run. Never paste real credentials into a shell history you do
not control; prefer the platform's secret env.

Conventions: `$OWNER_URL` is the owner/migration connection string; `$APP_URL` is the `synodos_app` runtime
connection string.

## 1. Local setup [verified]

```bash
pnpm install --frozen-lockfile
# PostgreSQL 16, either:
docker compose up -d postgres     # first boot runs scripts/init-local-db.sql (test DBs + synodos_app role)
# …or a native cluster with role synodos/synodos_local_dev, databases synodos_dev, synodos_test, synodos_e2e, then:
psql "postgres://synodos:synodos_local_dev@localhost:5432/postgres" -v app_password=synodos_app_local \
  -f scripts/db/create-app-role.sql
cp .env.example .env              # local placeholders only
pnpm db:migrate                   # owner URL from DATABASE_MIGRATION_URL; idempotent
pnpm dev:api                      # http://127.0.0.1:4000
API_ORIGIN=http://127.0.0.1:4000 pnpm dev:web   # http://localhost:3000
```

`docker compose` itself was not exercised in the build environment (no Docker daemon). Its init SQL was
validated statement by statement against PostgreSQL 16.

## 2. Migrations

- Add a new numbered file in `apps/api/migrations`. **Never edit an applied file**: the checksum guard aborts.
- Local: `pnpm db:migrate` (tsx) **[verified]**. Deployed: `pnpm --filter @synodos/api db:migrate:deploy`
  (built `dist/db/migrateCli.js`, no dev dependencies) **[verified]**.
- Each run re-applies `apply_app_grants()`, so new tables always get least-privilege grants.
- Exit code 1 on any failure: unreachable database, SQL error or checksum mismatch. Treat it as a failed
  deploy. **[verified]**
- Check state (as the runtime role, which may read `schema_migrations`): **[verified]**
  ```bash
  psql "$APP_URL" -Atc "select name, applied_at from schema_migrations order by name"
  ```

## 3. Deployment (staging) [provider]

Prerequisites: B-1 and B-2 in [staging-readiness.md](staging-readiness.md) §7 are approved.

**Staging target** (one Vercel project with an in-process API + Supabase, [ADR-014](adr/014-zero-cost-staging-topology.md)).
**Hosted staging is blocked** (Vercel Hobby terms, Supabase free-project slots) until the founder decides.
The exact procedure is [ops/staging-operations-runbook.md](ops/staging-operations-runbook.md) §2–§5. In
short:

1. Once, as the Supabase owner `postgres`, with SQL, through the session pooler:
   `psql "$OWNER_URL" -v app_password="$SYNODOS_APP_DB_PASSWORD" -f scripts/db/create-app-role.sql`.
2. Per release, from the owner's workstation (never from Vercel or GitHub):
   1. encrypted backup;
   2. `pnpm --filter @synodos/api db:migrate:deploy` with the owner URL;
   3. both verification scripts.
3. Vercel project:
   - root `apps/web` (`vercel.json`: install, build, daily cron);
   - variables per the matrix;
   - **no** `DATABASE_MIGRATION_URL`.
4. Local-only staging (the working mode): runbook §8.

Rehearsal of the fail-loud behaviour against the built artifact **[verified]**:

```bash
pnpm --filter @synodos/api build
cd apps/api
export APP_ENV=staging DATABASE_SSL=require WEB_ORIGIN=https://staging.example PUBLIC_WEB_URL=https://staging.example \
       INTERNAL_PROXY_SECRET=$(openssl rand -hex 24) TRUST_PROXY_HOPS=1 PORT=4300
DATABASE_URL=$APP_URL node dist/server.js                          # unmigrated → FATAL, exit 1
DATABASE_URL=$APP_URL DATABASE_MIGRATION_URL=$OWNER_URL node dist/db/migrateCli.js   # applies, exit 0
DATABASE_URL=$OWNER_URL node dist/server.js                        # owner as runtime → FATAL, exit 1
DATABASE_URL=$APP_URL node dist/server.js                          # ready
```

## 4. Smoke test after deploy

The first two commands were verified against the staging-mode drill server. The proxied call through
the web app is exercised by every E2E journey, not by this exact command.

```bash
curl -s  https://<api>/health/ready                       # {"status":"ready"}
curl -s -o /dev/null -w '%{http_code}\n' https://<api>/auth/session   # 403: direct access refused
curl -s  https://<web>/api/health                         # proxied liveness through the web app
```

Then, in the browser: create/register and sign in to a **SYNODOS application account** (not a prediction-market venue account), open the Probability workspace, submit a paper trade, and confirm the report shows **Snapshot integrity: VERIFIED**. The Playwright suite automates this journey (`pnpm test:e2e`).

## 5. Rollback

- **Application:** re-promote the previous Vercel deployment **[provider]**.
  A build is only valid against the migrations it ships. If a rollback target lacks a migration that the
  database already has, startup reports `unknown=<name>` and refuses to start. That is intended.
- **Schema:** migrations are forward-only. Roll back by shipping a new corrective migration, never by
  editing or deleting an applied one. Data-destructive corrections need owner approval and a backup taken
  first (§6).
- **Append-only data** (ledger, fills, report versions/events, audit) is never rolled back. Corrections are
  new rows or events.

## 6. Backup and restore

On the $0 plans there is **no** provider backup or PITR (Supabase Free). Use the encrypted scripts
(`scripts/db/backup-encrypted.sh`, `restore-encrypted.sh`; [ops runbook](ops/staging-operations-runbook.md)
§3). The manual steps below show what they automate. Logical backup and restore drill **[verified]**, with
row counts and trigger counts identical after restore:

```bash
pg_dump "$OWNER_URL" -Fc --no-owner --no-privileges -f synodos-$(date +%F).dump
createdb -h <host> -U <owner> synodos_restore_drill
pg_restore -d "<owner-url>/synodos_restore_drill" --no-owner --no-privileges --exit-on-error synodos-YYYY-MM-DD.dump
psql "<owner-url>/synodos_restore_drill" -c "select apply_app_grants()"   # grants are not in the dump
# verify: counts match source; the runtime role can read but cannot DELETE from fills
```

Restore drills target a **new** database. Never restore over a live one without approval. Dumps contain
personal data (emails, password hashes), so store them encrypted and delete them after the drill.

## 7. Monitoring (minimum for staging)

Structured JSON logs (pino) carry request ids and redact secrets. Wire these alerts on the provider:

| Signal | Source | Action |
| --- | --- | --- |
| `/health/ready` ≠ 200 | platform health / daily check | See §10. A deploy with failed migrations never becomes healthy |
| `[startup] FATAL` | logs | Configuration, migration or privilege problem; see §10 |
| `reconciled stale orders` (warn) with `leftForManualReview` | logs | §9 |
| `stale-order reconciliation failed` (error) | logs | Database connectivity; check pool and statement timeout |
| `REPORT_INTEGRITY_FAILURE` / integrity `MISMATCH` | logs and API | **Incident** (§8): stored TDR data changed |
| 5xx rate, p95 latency | provider metrics | Investigate before the next deploy |

## 8. Incident handling

1. **Classify**: integrity (TDR mismatch, ledger inconsistency), security (suspected credential leak,
   unexpected privileged access), or availability.
2. **Contain**: for integrity or security, stop writes. Scale the API to 0 or rotate `INTERNAL_PROXY_SECRET`
   so the web proxy is cut off. Do not delete data; take a backup (§6) for forensics.
3. **Investigate**: `audit_events`, `order_events` and `trade_report_events` are append-only. Correlate
   by request id.
4. **Recover**: corrective migration or new correction events, never in-place edits.
5. **Record**: add an entry to `docs/implementation-log.md` and the Notion log, with timeline, root cause
   and regression test.

## 9. Worker operations (stale-order reconciler)

The reconciler runs inside the API process: once at startup, then every `RECONCILE_INTERVAL_MS`
(0 disables it). It is idempotent and safe to run from several instances: row locks with SKIP LOCKED.

- `AUTHORIZED` older than `ORDER_AUTHORIZED_TTL_MS` → `EXPIRED`, reservation released, report reverted.
- `UNKNOWN` with no fills older than `ORDER_UNKNOWN_TTL_MS` → `FAILED`, reservation released.
- `UNKNOWN` **with** fills → left for manual review, and logged. Inspect with **[verified query]**:

```sql
SELECT o.id, o.report_id, o.status, o.updated_at, count(f.id) AS fills
  FROM orders o JOIN fills f ON f.order_id = o.id
 WHERE o.status = 'UNKNOWN' GROUP BY o.id ORDER BY o.updated_at;
```

Resolution of manual-review orders is an engineering task with owner sign-off. No tool for it exists yet
(next milestone).

## 9a. Signal pipeline and kill switch

- **Pipeline:** runs in the API process (startup + `INTEL_PIPELINE_INTERVAL_MS`, default 60 s). On
  serverless it runs throttled on requests, with `GET|POST /internal/pipeline` (CRON_SECRET bearer)
  for idle periods.
- **State:** `admin:jobs status` or `/internal/ops/status` show job counts (§9b); `GET /intel/status` shows users
  only whether the kill switch is engaged.
  - Failed jobs retry with backoff.
  - A job is dead-lettered after 5 attempts, or after a crashed final attempt (`LEASE_EXPIRED`).
- **Kill switch:** `pnpm --filter @synodos/api admin:kill-switch on|off "<reason>"` (after build).
  - No new paper entry is accepted, manual or signal. Entries already queued are expired, not filled.
  - Live signals are CANCELLED on the next pass.
  - Open signal positions are closed with RISK_CONTROL by the exit monitor (every minute, so the worker
    must be running), whatever state their signal is in. A position needs a bid: without one it stays open,
    the worker logs `NO_BID` or `PROVIDER_UNAVAILABLE`, and the next minute tries again.
  - Releasing the switch does not cancel this: positions open at the activation are still closed.
  - Manual positions are **not** closed. The command prints how many are open; their owners can exit them.
  - Engaging twice is safe: the repeat is recorded and changes nothing.
  - Record the printed correlation id with your name.
- **What an activation did:** in `audit_events`, with `<id>` the printed correlation id of the first `on`:
  - `ops.kill_switch_engaged` (correlation id `<id>`): reason, `activatedAt`, `affectedReportIds`;
  - `ops.kill_switch_position_affected` (`kill-switch:<id>`): one per position, as it was at activation;
  - `ops.kill_switch_position_outcome` (`kill-switch:<id>`): one per position once it ended (exit or
    settlement, realized P&L at that time; later corrections are in `market_settlements`);
  - `ops.kill_switch_completed` (`<id>`): written when every affected position has an outcome. If it is
    missing, some are still open.
- **Replay:** `pnpm --filter @synodos/api intel:replay <fromDay> <days> [runId]`. It is synthetic,
  refuses production and writes REPLAY rows only.
- **Details:** `docs/signal-to-paper-mvp.md` §13.

## 9b. Background worker and job queue (Build 3, ADR-016)

**Run modes**
- `INTEL_PIPELINE_MODE=inline`: the API process drains jobs (single service or serverless).
- `worker`:
  - the API only schedules, and `pnpm --filter @synodos/api worker` runs `dist/worker.js`;
  - several workers are safe;
  - health is served on loopback at `WORKER_HEALTH_PORT` (`/live`, `/ready`).

**Status**
- `pnpm --filter @synodos/api admin:jobs status` shows queue depth, kinds, error categories, workers,
  checkpoints and freshness.
- `/internal/ops/status` gives the same with a `CRON_SECRET` bearer token.

**Dead letters**
1. Inspect: `admin:jobs dead [--kind K]` (error category and a redacted message; no payloads).
2. Fix the cause.
3. Retry: `admin:jobs retry <id…>` or `admin:jobs retry-dead --kind K`.
- Retries are idempotent and audited (`ops.jobs_requeued`). Record the printed correlation id with your
  name.

**Shutdown:** SIGTERM drains:
1. stop claiming;
2. wait up to `WORKER_SHUTDOWN_GRACE_MS`;
3. release held jobs without consuming the attempt.

**Crash:** a killed worker's jobs are reclaimed when their lease expires (`WORKER_LEASE_MS`). Its writes
after expiry are fenced out. A **paper order** it held expires unfilled with the default lease, because the lease is as long
as the order deadline ([paper-loop.md](paper-loop.md) §2). This needs no manual action.

**Backpressure:** `eval-plan` checkpoint `details.backpressure=true` means `INTEL_MAX_QUEUED_EVALUATIONS`
was reached. It clears as evaluations finish; raise the ceiling only with capacity.

**Retention:** `PURGE_JOBS` deletes SUCCEEDED jobs older than `JOB_RETENTION_HOURS`. Nothing else is
deleted.

**Load test:** see docs/perf/README.md (local only, disposable `*_load_test` database).

**One-shot drain (Build 6):** `node dist/worker.js --once [KIND,KIND]` runs due jobs through the normal claim
path (leases, fences, queue limits) until none are due, prints counts as JSON, and exits. Use it for an
operational backstop, not as a scheduler.

## 9c. Paper execution, synthetic resolution and settlement (Build 6)

Design: [paper-loop.md](paper-loop.md).

**Queued paper orders (`paper:exec`)**
- A 202 from `/paper/entries` or an exit means the order is AUTHORIZED and its `EXECUTE_PAPER_ORDER` job
  is queued.
- With `INTEL_PIPELINE_MODE=worker`, check that a worker is running (`admin:jobs status`).
- Limits are set with `admin:jobs set-limit <queue> <n>`; 0 pauses a queue. Approved values:
  [ops/build6-release-handover.md](ops/build6-release-handover.md) §3. Measurements and how to undo: [build6-owner-brief.md](build6-owner-brief.md). What to watch, with a read-only health query:
  [ops/hosted-queue-validation.md](ops/hosted-queue-validation.md) §4.
- Past `ORDER_AUTHORIZED_TTL_MS` the job expires the order itself, never filling a stale book, and the
  reconciler does the same as a backstop. Nothing needs manual action.
- A DEAD execution job leaves the order AUTHORIZED until the reconciler expires it. Inspect it with
  `admin:jobs dead --kind EXECUTE_PAPER_ORDER`. **Do not** retry a DEAD execution job after its deadline:
  it would only expire the order.

**Recording a SYNTHETIC resolution (fixture, correction, dispute)**
```bash
pnpm --filter @synodos/api admin:resolve-market --market <marketId> --status RESOLVED --outcome yes \
  --evidence "fixture: <reference>"
# correction / dispute / determination: name the CURRENT head explicitly
pnpm --filter @synodos/api admin:resolve-market --market <marketId> --status DISPUTED \
  --evidence "<why>" --supersedes <current head eventId>
```
- Only SYNTHETIC markets are accepted; there is no external resolution provider.
- The event and its `SETTLE_MARKET` job are one transaction; the worker (or inline pipeline) settles.
- A stale `--supersedes` is refused (409); read the head with `GET /markets/:id/resolution`.
- Record the printed event id with your name in the operations log. The audit event is
  operator-initiated, not individually authenticated.

**Settlement checks**
- `market_settlements` holds one `SETTLEMENT` per report, then `CORRECTION` / `REVIEW` records.
- Ledger reconciliation per report: `Σ ledger_entries.amount = positions.realized_pnl + Σ CORRECTION
  realized_pnl_delta`.
- A `SETTLE_MARKET` job deferred with `DEFERRED:EXECUTION_IN_FLIGHT` waits for an order in the market to
  finish or expire. This is normal. After 50 deferrals (about 12 minutes) it becomes DEAD: find out why the order is stuck,
  then `admin:jobs retry <id>`.

## 10. Secret rotation

| Secret | Procedure | Impact |
| --- | --- | --- |
| `INTERNAL_PROXY_SECRET` | Generate with `openssl rand -hex 32`, set it on API and web, redeploy both | Requests fail with 403 between the two deploys (single-secret design; dual-key rotation is a follow-up) |
| `synodos_app` DB password | `ALTER ROLE synodos_app PASSWORD '<new>'` as owner, update `DATABASE_URL`, restart | Existing pooled connections stay valid until recycled |
| Owner / migration credential | Rotate at the provider, update `DATABASE_MIGRATION_URL` | Used only during deploys |
| All user sessions (suspected compromise) | Run as the runtime role or owner: `UPDATE sessions SET revoked_at = now(), revoked_reason = 'ROTATION' WHERE revoked_at IS NULL;` **[verified]** | Every user is signed out |

## 11. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `FATAL: database migrations are not in sync … pending=` | Release step skipped or failed | Run `db:migrate:deploy`; check its exit code |
| `… modified=` | An applied migration file was edited | Restore the original file; ship changes as a new migration |
| `… unknown=` | The build is older than the database (rollback) | Deploy a build containing that migration |
| `FATAL: runtime database role is over-privileged` | `DATABASE_URL` uses the owner | Use the `synodos_app` role (§1 / §3) |
| `Invalid configuration: <VAR>` | Missing or invalid variable | See [environment.md](environment.md); messages never include values |
| `permission denied for table …` at runtime | New table without grants | Re-run migrations; each run re-applies `apply_app_grants()` |
| `self-signed certificate` / `unable to verify` | `verify-full` without the provider CA | Set `DATABASE_SSL_CA_FILE` to the provider's CA PEM |
| Every API call returns 403 | Proxy secret mismatch between web and API | Set the identical value on both |
| Integration tests: `Role synodos_app is missing` | Fresh cluster | `psql … -v app_password=synodos_app_local -f scripts/db/create-app-role.sql` |
| Integration tests: `Test roles are missing` | Fresh local cluster (CI creates them automatically) | As a superuser, once: `psql -v owner=synodos -f scripts/db/create-test-roles.sql` (test clusters only) |
