# Staging operations runbook — zero-cost internal staging

**Status:** procedures prepared. **Staging is not provisioned**, so nothing here is active.

- **Topology** ([ADR-014](../adr/014-zero-cost-staging-topology.md)): one Render Free web service runs Next.js
  (public) and the API (loopback only), via `scripts/staging/start-single-service.mjs`. The database is
  Neon Free (PostgreSQL 16).
- **Cost:** $0. No card on any account.

Each capability is tagged:

- **[built]:** in the code and tested.
- **[free-vendor]:** a free dashboard feature, available once accounts exist.
- **[owner]:** a manual owner step.

General runbooks (local setup, migrations, troubleshooting) remain in [../runbooks.md](../runbooks.md).

## 1. Free monitoring

| Signal | Source | Status | Action |
| --- | --- | --- | --- |
| Readiness (web + API + DB + migrations) | `GET https://<service>/api/health/ready` → `{"status":"ready"}`. Proxied, so it proves the web tier, loopback API, Neon connection and migration sync together. 503 `database_unavailable` / `migrations_out_of_sync` otherwise | [built] | Render uses it as the health check path |
| Daily external check | `.github/workflows/staging-health.yml`: once a day plus on demand. It checks readiness, asserts that `passwordResetEmail` is `false` (honesty) and that `/auth/session` without a session is 401 through the proxy. Inert until the repository variable `STAGING_BASE_URL` is set. A failed run triggers GitHub's free failure email | [built] | Investigate the same day |
| Startup refusal | Render logs: `[startup] FATAL …` or `[launcher] refusing to start` | [built] | The previous deploy keeps serving if Render's health-gated deploy applies to free services (**verify**). Otherwise the service is down until fixed |
| Process crash | `[launcher] api exited` / `web exited`. The unit stops and Render restarts it | [built] | Repeated restarts → check memory (§1 limits) |
| Free-quota exhaustion | Render dashboard (instance-hours, bandwidth, build minutes); Neon console (CU-hours, storage) | [free-vendor] | Check **weekly**. At quota the service or compute is **suspended, not billed**: accept the outage or pause testing |
| Auth abuse | `audit_events.action = 'auth.login_failed'`; HTTP 429 | [built] | > 50 per 10 min → investigate |
| Proxy-secret failures | HTTP 403 `FORBIDDEN` in API logs | [built] | The API is loopback-only, so any 403 means a misconfiguration inside the unit |
| Paper execution / integrity | `REPORT_PERSISTENCE_FAILED`, `EXECUTION_RECORDING_FAILED`, `RECONCILIATION_REQUIRED`, integrity `MISMATCH` | [built] | Integrity → **incident (§6)** |
| Logs | Render free log view (short retention, unverified length) | [free-vendor] | Copy relevant logs out during an investigation. No paid log drain |

**Do not run keep-alive pingers** (UptimeRobot and similar at short intervals). Keeping the service awake
all month uses the whole 750-hour allowance and about 186 of Neon's 100 CU-hours, which suspends the
database part-way through the month. The daily check costs about 15 awake minutes a day.

## 2. One-time setup (owner, after DEC-011; all free, no card)

Run from the owner's workstation. Secrets go straight into the dashboards, never into the repository,
chat, tickets or shared shell history.

1. **Neon:**
   - Create a card-free account and a project: **PostgreSQL 16**, region near the Render region (for
     example AWS `eu-central-1` with Render Frankfurt).
   - Note the owner connection string (`neondb_owner`). It is the **migration credential**; keep it only
     in a local password manager.
2. **Runtime role, created with SQL (never through the Neon console):**
   - Run `openssl rand -base64 33` to generate the password.
   - Run `psql "<owner url>?sslmode=verify-full" -v app_password='<generated>' -f scripts/db/create-app-role.sql`.
   - Console-created roles join `neon_superuser`, which can read and write every table. The startup check
     would refuse such a role; this is proven in `scripts/db/neon-emulation-test.sh` step 5.
3. **Migrate:**
   - `pnpm install --frozen-lockfile && pnpm build`.
   - `DATABASE_MIGRATION_URL='<owner url>' DATABASE_URL='<runtime url>' DATABASE_SSL=verify-full APP_ENV=staging WEB_ORIGIN=https://x PUBLIC_WEB_URL=https://x pnpm --filter @synodos/api db:migrate:deploy`.
4. **Verify the real database:**
   - `psql "<owner url>" -v runtime_role=synodos_app -f scripts/db/verify-lockdown.sql` → **OVERALL: PASS**.
   - `psql "<runtime url>" -f scripts/db/verify-runtime-negative.sql` → **OVERALL: PASS** (15/15).
   - Also confirm `SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user` as the owner
     returns `f | t`. Record the actual Neon attributes in the implementation log; the emulation assumed
     them.
5. **Render:**
   - Create a card-free workspace containing **no other free service**.
   - New → Blueprint, or a web service matching [render.staging.draft.yaml](render.staging.draft.yaml).
   - Plan **Free**, auto-deploy **off**.
   - Set the env vars from [staging-environment-matrix.md](staging-environment-matrix.md) §1.
     **Do not set `DATABASE_MIGRATION_URL`.** The launcher refuses to start if it is present.
6. **First deploy:** trigger a manual deploy of the recorded `main` commit, then run the smoke test (§5).
7. **Client-IP verification (§5, step 4).** Leave `TRUSTED_CLIENT_IP_HEADER` unset until it passes.
8. **Daily check:** set the repository variable `STAGING_BASE_URL=https://<service>.onrender.com`
   (Settings → Secrets and variables → Actions → Variables). It is not a secret.

## 3. Backups and restore (zero-cost; no managed backup or PITR is relied on)

**Key (once):** `age-keygen -o synodos-backup.key`.

- Keep the file **offline**: an encrypted USB key plus the password manager.
- The printed `age1…` public key is the only thing the backup machine needs.

**Backup:** run weekly, and **always immediately before a migration**:

```bash
BACKUP_DATABASE_URL='<owner url>?sslmode=verify-full' BACKUP_AGE_RECIPIENT='age1…' \
  scripts/db/backup-encrypted.sh ~/synodos-backups
```

- Output is `synodos-<db>-<UTC>.dump.age` plus `.sha256`. Plaintext never touches disk.
- **Retention:** the last 4 weekly backups, plus pre-migration backups for 30 days, on the owner's encrypted
  disk, with one copy offline.
- Nothing is uploaded to any service.

**Restore**, into an **empty** database:

1. Create the target. Either:
   - a new Neon branch or database; or
   - a local PostgreSQL 16 database.
2. Run `create-app-role.sql` there.
3. Restore:

   ```bash
   RESTORE_DATABASE_URL='<empty target owner url>' AGE_IDENTITY_FILE=/secure/synodos-backup.key \
     scripts/db/restore-encrypted.sh ~/synodos-backups/synodos-neondb-<UTC>.dump.age
   ```

   The script:

   - checks the `.sha256`;
   - refuses a non-empty target;
   - restores in one transaction;
   - re-applies grants (migration 0010 makes this also re-lock `apply_app_grants()`);
   - runs `verify-lockdown.sql`.
4. Run `verify-runtime-negative.sql` with the runtime credential: 15/15.
5. Compare row counts (users, orders, fills, ledger entries, reports) with the source.
6. To promote the restore, point `DATABASE_URL` at it and redeploy. Readiness must return 200.

**Drill:** monthly, and after any change to the scripts. **Local drill result (23 Nov 2026):**

- restore and lockdown PASS, including R7;
- 15/15 runtime refusals;
- row counts equal on 7 core tables;
- overwrite refused.

The drill found and fixed the `apply_app_grants()` EXECUTE gap (migration 0010).

**Accepted limits:**

- No point-in-time recovery. RPO = time since the last manual backup (≤ 7 days, or 0 just after a
  pre-migration backup).
- RTO is about 30 minutes, manual.
- Neon's short instant-restore window may help but is **not** part of this plan.

## 4. Release procedure (replaces Render's paid pre-deploy command)

1. The change is merged to `main` through a pull request whose **three required checks are green**
   (procedural control, [branch-protection.md](branch-protection.md) §5). Record the commit SHA.
2. Run the backup (§3).
3. **Migrate from the workstation** with the owner URL (§2 step 3), using the build of that exact SHA.
   Migrations are forward-only and must be backward-compatible with the running build.
4. In Render, run **Manual Deploy → Deploy a specific commit** with the recorded SHA.
   - `autoDeploy` stays **off**.
   - The new build starts only if the database matches its migrations. An unknown or modified migration
     makes it refuse to start.
5. Smoke test (§5). Record the SHA, migration count and result in `docs/implementation-log.md`.

**Rollback:** redeploy the previous SHA.

- A build older than the database refuses to start (`unknown=` migrations), by design.
- Fix forward with a new migration, or restore the pre-migration backup into a new database (§3).

## 5. Smoke test after every deploy

```bash
B=https://<service>.onrender.com
curl -s $B/api/health/ready                                   # {"status":"ready"} (the first call may take ~1 min: cold start)
curl -s -o /dev/null -w '%{http_code}\n' $B/api/auth/session  # 401 (through the proxy, no session)
curl -s $B/api/auth/capabilities                              # {"passwordResetEmail":false}
```

1. Run the three requests above.
2. In a browser: register a synthetic test account, then complete one paper probability trade. The report
   must show **Snapshot integrity: VERIFIED**. The trust bar must show PAPER and SYNTHETIC.
3. Open "Forgot password". It must say email reset is not available, and offer no "link sent" message.
4. **Client-IP check.** Only then may `TRUSTED_CLIENT_IP_HEADER` be set. It is not verified on Render
   (community reports conflict).
   1. With `TRUSTED_CLIENT_IP_HEADER` **unset**, two failed logins decrement one shared bucket. That is
      expected and fails safe.
   2. To evaluate a candidate header H (for example `cf-connecting-ip`, or `x-forwarded-for`), set
      `TRUSTED_CLIENT_IP_HEADER=H` and redeploy.
   3. Send two failed logins with a **forged** header from `curl`
      (`-H 'H: 203.0.113.1'`, then `-H 'H: 203.0.113.2'`).
   4. If the second response's `x-ratelimit-remaining` is **not** lower than the first, the platform
      passes a client-supplied value, so the header is **spoofable**. **Unset it.**
   5. Accept H only if the forged values are ignored **and** two different real networks get separate
      buckets.

## 6. Incident response

1. **Classify:** integrity (MISMATCH, ledger inconsistency), security (secret exposure, unexpected role
   privileges) or availability (quota, cold start, crash).
2. **Contain:** suspend the Render service from its dashboard. That is free and reversible. For a secret
   exposure, rotate it (§7). Do **not** delete data. Take an encrypted backup for forensics.
3. **Investigate:** `audit_events`, `order_events` and `trade_report_events` are append-only. Correlate by
   `x-request-id`.
4. **Recover:** use a corrective migration or new events, never in-place edits.
5. **Record:** timeline, root cause and regression test in `docs/implementation-log.md` and the Notion
   implementation log, within 2 business days.

## 7. Secret rotation

| Secret | Procedure | Impact |
| --- | --- | --- |
| `INTERNAL_PROXY_SECRET` | `openssl rand -hex 32`, set in Render, redeploy. One service holds both ends, so there is no cross-service mismatch window | A short restart |
| `synodos_app` password | As owner: `ALTER ROLE synodos_app PASSWORD …`; update `DATABASE_URL` in Render; redeploy | Restart |
| Owner (`neondb_owner`) | Reset in the Neon console; update the local password manager | None at runtime: it is not on the host |
| Backup key | New `age-keygen`; keep the old private key until older backups expire | None |
| All user sessions | `UPDATE sessions SET revoked_at = now(), revoked_reason = 'ROTATION' WHERE revoked_at IS NULL;` | Everyone is signed out |

## 8. Acceptance criteria for "internal staging ready"

1. Hosted CI is green on the deployed SHA, which was merged under the procedural release control.
2. On the **real Neon database**: `verify-lockdown.sql` OVERALL PASS (including R7) and
   `verify-runtime-negative.sql` 15/15.
3. The service starts with `APP_ENV=staging` and `DATABASE_SSL=verify-full`, and readiness returns 200.
   The launcher log shows no `DATABASE_MIGRATION_URL`.
4. The smoke test (§5) passes, including the forgot-password honesty check.
5. One encrypted backup is taken and a restore drill passes (§3).
6. The daily health workflow runs green at least once.
7. Data is SYNTHETIC, PAPER labels are visible, and there are no venue connections and no live path.

**Not part of internal staging** (each needs a later, separate founder decision, which may involve cost):

- external users;
- email verification and password-reset email;
- a per-client rate limit beyond one bucket;
- managed backups and PITR;
- MFA;
- an independent security assessment.
