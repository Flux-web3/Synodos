# Staging operations runbook — Vercel (one project) + Supabase

**Status:** prepared; **nothing is provisioned**.

- Hosted staging is **blocked** (B1 Vercel Hobby terms, B2 Supabase free-project slots) until the founder
  decides.
- Until then the working environment is **local-only staging** (§8).

Topology: [ADR-014](../adr/014-zero-cost-staging-topology.md). Variables:
[staging-environment-matrix.md](staging-environment-matrix.md).

## 1. Monitoring ($0)

| Signal | Source | Action |
| --- | --- | --- |
| Readiness | `GET /api/health/ready` → `{"status":"ready"}`; `{"status":"unavailable"}` 503 when the API is unfit or the gate is misconfigured. Reveals nothing else | Investigate the same day |
| Fail-closed startup | Vercel runtime logs: `[serverless] FATAL: …` (migration drift, over-privileged role, memory rate-limit store, missing CRON_SECRET or role timeout) | Every request is 503 until fixed; retried after 30 s |
| Gate enforcement | `.github/workflows/staging-health.yml`, daily, inert until `STAGING_BASE_URL` is set: readiness, API closed without access, pages redirect to `/staging-access` | Failure email from GitHub |
| Gate lockout | Warn log `staging_gate.global_limit_reached` (once per 15-minute window). New entries are refused; testers with an access cookie are unaffected | See §6 "Gate lockout" |
| Reconciliation | Logs `reconciled stale orders` / `stale-order reconciliation failed`; daily cron result in Vercel | Manual review if `leftForManualReview > 0` |
| Supabase pausing | Warning email from Supabase before a pause (after 7 low-activity days) | Visit the dashboard or use the app. If paused, restore promptly: plan on a **90-day** restore window (conservative; Supabase docs, unconfirmed in writing, enquiry Q6) |
| Quotas | Supabase usage page (DB size, egress); Vercel usage | Free plans stop rather than bill; keep **no card** on file |

## 2. One-time setup (only after the founder resolves B1 and B2; everything free, no card)

1. **Supabase (only after the account-wide Free-project quota is available):**
   - The two active Free-project slots are already occupied. Supabase counts the two-project allowance across every organisation where you are an Owner or Administrator; creating a new organisation alone does **not** create another slot.
   - The founder must explicitly select one current Free project to pause before creating SYNODOS (paused projects do not count towards the quota). Do not pause or delete either existing project without that explicit selection. Deletion is not the default remedy.
   - Once a slot is available, create a **new SYNODOS organisation** (not FortaFlow Org) and create the SYNODOS project there for resource separation. This organisation is for isolation, not quota circumvention.
   - Turn **Data API off** and **SSL enforcement on**.
   - Download the server root certificate.
2. **Runtime role** (SQL, as `postgres`, through the **session pooler :5432** from the workstation):
   `psql "<session-pooler owner url>?sslmode=verify-full" -v app_password='<generated>' -f scripts/db/create-app-role.sql`.
   This also sets the role-level `statement_timeout`.
3. **Migrate:**
   - `pnpm install --frozen-lockfile && pnpm build`.
   - `DATABASE_MIGRATION_URL='<session-pooler owner url>' DATABASE_URL='<runtime url>' APP_ENV=staging DATABASE_SSL=verify-full DATABASE_SSL_CA_FILE=<ca> WEB_ORIGIN=https://x PUBLIC_WEB_URL=https://x pnpm --filter @synodos/api db:migrate:deploy`.
4. **Verify the real database.** Complete the checklist in
   [supabase-security-verification.md](supabase-security-verification.md) §4. It must pass in full before
   any tester is admitted.
5. **Vercel:**
   - New project from this repository, root directory `apps/web`. `vercel.json` supplies install, build,
     cron and duration.
   - Set the §1 variables of the matrix for **Production only**.
   - Do **not** set `DATABASE_MIGRATION_URL`.
6. **Deploy** a recorded, CI-green `main` SHA, then run the smoke test (§5).
7. **Daily check:** set the repository variable `STAGING_BASE_URL` (not a secret).

## 2a. The first Vercel deployment failed (22 Dec 2026)

- **What happened:** project `synodos` deployed `main` (`ffc99cf`) to production. The code compiled; then Vercel stopped with
  `STATIC_BUILD_NO_OUT_DIR: No Output Directory named "public" found`.
- **Cause:** the project was created with the repository root as its root directory and no framework. Vercel therefore
  ignored `apps/web/vercel.json` and looked for a static site. Nothing in the code is wrong.
- **Fix (project settings, not code):**
  1. **Settings → Build and Deployment → Root Directory:** `apps/web`. Keep "Include files outside the root directory" on:
     the API and the shared packages are outside it.
  2. **Framework Preset:** Next.js. Leave the build, install and output fields without overrides.
  3. **Node.js Version:** 22.x (it is 26.x; everything here is tested on 22).
- **Checked locally:** in clean copies of `main` and of Build 6 (`456bbef`), the commands of `apps/web/vercel.json` run from
  `apps/web` both succeed. Not yet confirmed on Vercel.
- **A green build is not a working site.** The project has no variables. Tried locally on `main` without any: the sign-in
  and registration pages load, every API call answers 502, and the **staging access gate is off**. Before anyone uses it:
  1. decide B1 and B2 (§2);
  2. create the database and the runtime role, and migrate (§2, steps 1–4);
  3. set **all** variables of the matrix, `APP_ENV=staging` included: that one turns the access gate on;
  4. put the function region next to the database: it is `iad1` (US East) now. Latency decides queue throughput
     ([hosted-queue-validation.md](hosted-queue-validation.md) §1).

## 3. Backups and restore ($0; no managed backups or PITR on Supabase Free)

- **Key:** `age-keygen -o synodos-backup.key`. Keep it offline; only the `age1…` public key is used for
  backups.
- **Backup:** weekly, and **always before a migration**, through the session pooler:

  ```bash
  BACKUP_DATABASE_URL='<session-pooler owner url>?sslmode=verify-full' BACKUP_AGE_RECIPIENT='age1…' \
    scripts/db/backup-encrypted.sh ~/synodos-backups
  ```

- **Restore** into an empty database:

  ```bash
  RESTORE_DATABASE_URL='<owner url of empty db>' AGE_IDENTITY_FILE=/secure/synodos-backup.key \
    scripts/db/restore-encrypted.sh ~/synodos-backups/<file>.dump.age
  ```

  The script:

  - requires the `.sha256` and refuses a non-empty target;
  - restores in one transaction;
  - re-applies grants (0010/0011);
  - runs the lockdown. **If the lockdown fails it revokes the runtime role's CONNECT on that database and
    exits 1.**

  Then run `verify-runtime-negative.sql` as `synodos_app`.
- **Drill (local, 23 Nov):** PASS on a Supabase-shaped source (11 migrations). The forced-failure drill
  revoked CONNECT, and a missing checksum was refused.

## 4. Release and rollback

1. Merge to `main` only through a PR whose **three required checks are green** (procedural control,
   [branch-protection.md](branch-protection.md) §5). Record the SHA.
2. Take an encrypted backup.
3. **Migrate from the workstation** (session pooler) using the build of that SHA. Migrations are
   forward-only and backward-compatible with the running build.
4. Promote that SHA to Vercel production. Git integration or `vercel deploy --prod` is a **manual,
   founder-authorised** step.
5. Run the smoke test (§5). Record the SHA, migration count and result in `docs/implementation-log.md`.

**Rollback:**

- Re-promote the previous deployment in Vercel.
- A build older than the database **refuses to serve** (503: unknown migrations), by design.
- Fix forward with a new migration, or restore the pre-migration backup into a new database.

## 5. Smoke test (hosted)

```bash
B=https://<project>.vercel.app
curl -s $B/api/health/ready                                         # {"status":"ready"}
curl -s $B/api/auth/session                                         # {"error":{"code":"ACCESS_REQUIRED",...}} (gate on)
curl -s -o /dev/null -w '%{redirect_url}\n' $B/login                # …/staging-access
curl -s -H "authorization: Bearer $CRON_SECRET" $B/api/internal/reconcile   # {"expired":0,"failed":0,"leftForManualReview":0}
```

Then in a browser:

1. Enter the access key.
2. Register a synthetic account.
3. Place one paper probability trade; the report must show **Snapshot integrity: VERIFIED**.
4. Open "Forgot password": it must say that email reset is unavailable.

## 6. Tester operations

- **Admission:**
  - Share the staging access key **out of band**, one cohort at a time.
  - Testers then create their own SYNODOS accounts.
  - Tell them that the data is synthetic, paper only, and may be reset.
- **Revocation:** rotate `STAGING_ACCESS_SECRET` (all access cookies become invalid on the next request)
  and redeploy.
- **Password recovery (no email at $0):**
  1. Verify the tester's identity out of band.
  2. Run `DATABASE_URL='<runtime url>' APP_ENV=staging … pnpm --filter @synodos/api admin:reset-link tester@example.com`
     on the workstation.
  3. Deliver the printed link privately.

  The link is single-use, valid for 30 minutes and audited (`auth.password_reset_issued_by_operator`).
  Earlier links are invalidated. The link is never logged.
- **Gate lockout** (testers report "Too many attempts", or the alert log appears):
  1. If it looks like an attack, add a platform-level block or challenge first, where the platform
     offers one (unverified on Hobby). Otherwise the counter refills.
  2. From the workstation, with the **runtime** credential and the full staging configuration
     (`APP_ENV=staging`, TLS, proxy secret …), run
     `pnpm --filter @synodos/api admin:staging-gate-reset [ip …]`.
     - It is **staging-only**. Any other `APP_ENV` (production, local, test, unset or unrecognised) is
       refused with exit code 3 before any database connection, and nothing changes.
     - It ends the live global and shared windows (plus any IPs given). The reset and its audit event
       `staging_gate.attempts_reset_by_operator` commit in **one transaction**: both or neither.
     - The audit event is **system-recorded and operator-initiated, not individually authenticated**:
       actor SYSTEM, no actor id; metadata records the CLI and the shared database role. Copy the
       printed **audit correlation id** into the operations log **with your name, the time and the
       reason**. That log entry is the human attribution.
  3. If the key may have leaked, rotate `STAGING_ACCESS_SECRET` instead (revokes every cookie).
  4. Cohort onboarding: more than 20 new entries within 15 minutes hits the global cap. Stagger
     invitations.
- **Account deletion:** not implemented (SYN-72). On request, the operator records the request. Staging
  data is synthetic; a full reset is the deletion path.

## 7. Incidents and secret rotation

| Secret | Rotation | Impact |
| --- | --- | --- |
| `STAGING_ACCESS_SECRET` | New value in Vercel, redeploy | Every tester must re-enter the new key |
| `INTERNAL_PROXY_SECRET`, `CRON_SECRET` | New value, redeploy | None for users |
| `synodos_app` password | `ALTER ROLE` as owner; update `DATABASE_URL`; redeploy | Brief 503 while instances re-initialise |
| Owner (`postgres`) | Reset in Supabase | None at runtime (not on Vercel) |
| All sessions | `UPDATE sessions SET revoked_at = now(), revoked_reason = 'ROTATION' WHERE revoked_at IS NULL;` | Everyone is signed out |

**Containment:** pause the Vercel project or the Supabase project (both reversible). Do not delete data.
Take an encrypted backup for forensics.

## 8. Local-only staging (the working mode until B1 and B2 are resolved)

You have two ways to run it:

- **Embedded mode, as on Vercel:**

  ```bash
  pnpm build
  APP_ENV=test API_EMBEDDED_MODULE=$PWD/apps/api/dist/serverless.js … pnpm --filter @synodos/web start
  ```

  The exact command is in `apps/web/playwright.config.ts` (`embeddedWeb`).
- **Single host:** `node scripts/staging/start-single-service.mjs`. It runs the web app and a loopback API,
  and refuses to start with the owner credential present or with a missing gate secret in staging mode.

Both run against a local PostgreSQL 16 with `create-app-role.sql` and the migrations applied. There are
no external testers.

## 9. Acceptance before admitting external testers

1. The founder has resolved B1 and B2 (decision recorded in DEC-011).
2. The checklist in [supabase-security-verification.md](supabase-security-verification.md) §4 passes on
   the real project.
3. Hosted CI is green on the deployed SHA, which was merged under the procedural control.
4. The smoke test (§5) passes, including gate enforcement and the cron trigger.
5. One encrypted backup has been taken and a restore drill has passed.
6. Testers have been told: synthetic data, paper only, no email (operator recovery), data may be reset.
