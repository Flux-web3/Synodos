# Hosted release gates

> **Replaced on 31 December 2026** by [approvals and release sequence](../handover/release-approvals.md) and [reconciliation](../handover/github-reconciliation.md): new commits, and hosted
> CI runs again because the repository is public. Kept as the record of 30 December.

**30 December 2026.** What has to be true before hosted CI, a merge and a deployment. Accounts were only read; **no setting, secret, service or database was changed or opened.**
Background: [hosting configuration](hosting-configuration.md), [operations runbook](staging-operations-runbook.md), [variables](staging-environment-matrix.md).

| Gate | State | Who |
| --- | --- | --- |
| 1. GitHub billing | **closed**: no job starts | owner |
| 2. Vercel does not build | **closed**: the setting is not in effect | owner |
| 3. CI time limit | corrected locally: 40 minutes, `e9217ca` on the portfolio branch. Takes effect with its push | owner: push |
| 4. `main` protected | not protected, no rules | owner |
| 5. Database, worker, secrets | nothing exists | owner, later |

Gates 1 and 2 are enough for CI on PR #11; its corrections (`f729663`, four commits) have to be pushed first, and CI then has to run on that commit. **The exact sequence, with the conditions for a valid run: [release readiness](release-readiness.md) section 5.**

## 1. GitHub billing

Message on both failed jobs of `4d73491` (run 51174045903): *"The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check
the 'Billing & plans' section in your settings"*. The jobs ended after 2 to 3 seconds with **0 steps**; the browser job was skipped. This is no statement about the code. **Still so on 29 December:** runs 52504189423, 52544520597 and 52545088921, of two other branches, ended with 0 steps and the same message.

1. Sign in as the owner of the account `Flux-web3` → Settings → Billing. Settle the failed payment, or raise the budget for Actions. The repository is private, so its runs use paid or included minutes.
2. Change the base of PR #11 to `main`, then push `f729663` to its branch: an ordinary push of four commits, which starts CI itself. Do not re-run the old commit `4d73491`: it does not contain the corrections.
3. It counts only if all three jobs are `success`, on exactly the head of PR #11 (`f729663`), with **more than 0 steps** and with **0 flaky** browser tests. In CI a failed browser test is repeated once, and one that
   then passes leaves the job green; it is still a failure to examine.
   ```bash
   gh api "repos/Flux-web3/Synodos/actions/runs?head_sha=f7296639a4693416ac18dc88280eaf90a984192e" --jq '.workflow_runs[]|[.id,.run_attempt,.conclusion]|@tsv'
   gh api repos/Flux-web3/Synodos/actions/runs/<run id>/jobs --jq '.jobs[]|[.name,.conclusion,(.steps|length)]|@tsv'
   ```

A pull request that conflicts with its base starts **no** CI. PR #10 does today, also after its corrections are pushed, until the conflicts are solved (step C2 of the
[release candidate](release-candidate.md)).

**Time limit (R5).** The first job had 20 minutes; the portfolio branch raises it to 40. PR #11 keeps 20 and needs about 8. Estimate for the merged code: 22 to 25 of 40
minutes, [evidence](release-evidence.md) section 10. The browser job keeps 25 minutes and is estimated at 18 for the merged code: little room, watch the first hosted run.

**The present head of PR #11 on GitHub, `4d73491`, has a test that can turn the browser job red** without a defect in the product. `f729663` contains the correction: [evidence](release-evidence.md) section 12.

## 2. Vercel: Ignored Build Step

**It is not in effect.** Vercel has built six more pushes since 23 December, of the branches `claude/keen-cerf-d2a1lv`, `chore/strict-coderabbit-baseline` and `chore/husky-staged-checks`:

| Time (UTC) | Commit | Result |
| --- | --- | --- |
| 23 Dec 23:33 | `4aa203a` | `ERROR` |
| 24 Dec 03:13 | `38ebf0f` | `ERROR` |
| 24 Dec 04:15 | `fe23f3d` | `ERROR` |
| 29 Dec 10:47 | `b8d4b52` | `ERROR` |
| 29 Dec 14:45 | `45b2367` | `ERROR` |
| 29 Dec 14:48 | `08e84b4` | `ERROR` |

The logs of `fe23f3d` and `08e84b4` show a complete build: clone, install, `pnpm run build`, then "No Output Directory named "public" found". A stopped build would be `CANCELED` and have no such log. The project's
last change is still the time of its creation, 22 December 20:50, so the setting was probably never saved. The interface used here does not show the setting itself.

Nothing is public, only because every build fails. **As long as this is so, a push to `main` starts a production build.**

1. Vercel → project `synodos` → Settings → Build and Deployment → Ignored Build Step → "Don't build anything" → **Save**.
2. Reload the page: the choice must still be there.
3. Proof: the next push of any branch must show `CANCELED`, without an install step in its log. **Check this on a branch before anything is merged into `main`.**
4. Do not correct the root directory before that. A manual "Redeploy" can go past the setting.

## 3. Database and worker

| Needed | Detail |
| --- | --- |
| Database | PostgreSQL 16 or newer, used only for SYNODOS. Owner without superuser rights, may create roles. Supabase: Data API off, SSL enforced, root certificate downloaded. Its two free places were in use at the last check |
| Application role | `synodos_app`, created with `scripts/db/create-app-role.sql`, never in the provider's console; it carries its own `statement_timeout` |
| Connections | web: transaction pooler, port 6543. Worker, migration, backup: session pooler or direct, port 5432 |
| Worker | one process that always runs, `node apps/api/dist/worker.js`, Node 22, 30 s to stop. **Without it orders are accepted and expire.** Vercel functions cannot do this. No free host for a whole month was found, except an own computer |
| Queue limits | `paper:exec` 8 everywhere; `paper:settlement` 2 **only with a separate worker** (`admin:jobs set-limit`) |
| Certificate | must be added to the web package and the worker once the database exists |
| Vercel plan | Hobby is for non-commercial use only |

## 4. Secrets and access

Names only. Values are made by the owner and entered directly at the provider; never in the repository, a chat or a log.

| Secret | Vercel, production only | Worker | Owner's computer | GitHub |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` (`synodos_app`) | yes | yes | for operator commands | never |
| `DATABASE_MIGRATION_URL` (owner) | **never** | **never** | yes | never |
| `INTERNAL_PROXY_SECRET` | yes | the same value | — | never |
| `CRON_SECRET` | yes | — | for the smoke test | never |
| `STAGING_ACCESS_SECRET`, different from the proxy secret | yes | — | given to testers separately | never |
| Private key of the backup | never | never | offline | never |

- CI needs no secret: its passwords are placeholders for databases that exist for one run.
- `APP_ENV=staging` turns on the access gate. `APP_ENV=production` has none, by design: not before a launch decision.
- `main`: import [the prepared rules](github-main-ruleset.json) if the plan allows it ([steps](branch-protection.md)). They require the three CI jobs, so only after billing works. Until then the
  written procedure there applies.
- Previews get no variables. Vercel's own login should cover all deployments until launch.

## 5. Backup, migration, start, rollback

**First hosted database (empty):** role → migrate → verify → worker and web → smoke test. There is nothing to back up yet; take the first backup right after the migration and try to restore it.

**Every later release with migrations:**

1. The exact commit is on `main` and its CI is green. Record commit and run. Nothing is deployed by the merge (section 2).
2. Announce the interruption. Stop the worker and the web (pause the Vercel project). **They do not stop by themselves** during a migration; they refuse orders with 503.
3. Back up: `scripts/db/backup-encrypted.sh`, after the stop so that nothing is missing. Restore it once into an empty database with `restore-encrypted.sh`, and only then continue.
4. Migrate from the owner's computer with the build of that commit: `pnpm --filter @synodos/api db:migrate:deploy`. Run it twice; the second time applies nothing. The merged code has 31 files.
5. `verify-lockdown.sql` as owner and `verify-runtime-negative.sql` as `synodos_app`: both `OVERALL: PASS`.
6. Start the worker, wait for `/ready`. Then deploy the same commit to the web.
7. Section 6. Only then let users in.

| If this fails | Do |
| --- | --- |
| Step 4, in one file | that file is undone completely, earlier files stay. Correct with a **new** migration, or restore the backup; do not start the old version on a partly migrated database |
| Step 5 | do not start anything. Correct role or grants |
| After the start, database in order | correct with a new commit. Going back to an older build is not possible after a migration: it refuses to start |
| After the start, data wrong | stop both, take a further backup as evidence, restore the backup of step 3 into a **new** database, start the previous version there. Trades since the backup are lost |

There are no down migrations. **Rehearsed locally only:** upgrades of old test data on 23 December, not since; backup and restore on 23 November with 11 migrations. The restore should be
rehearsed with 31 before the first real release.

## 6. Checks after a deployment

| Check | Expected |
| --- | --- |
| `GET /api/health/ready` | 200, `{"status":"ready"}`: database reachable, migrations match, role not too powerful |
| Worker `/live`, `/ready` (reachable only on its own machine) | 200 |
| `GET /api/auth/session` without access | 401 `ACCESS_REQUIRED` |
| `/login` without access | leads to `/staging-access` |
| Cron request with and without `CRON_SECRET` | works; refused |
| Register, one Probability paper trade | filled within seconds; report "Snapshot integrity: VERIFIED" |
| One exit | ledger, position and report agree |
| Sign in as a second user | sees nothing of the first |
| "Forgot password" | says that email is not available |
| `scripts/db/paper-queue-health.sql`, after 1 hour and after 24 | no dead job, no growing queue |
| Forged client address | the limit of sign-in attempts still counts the real one |
| Commit, number of migrations, results | in `docs/implementation-log.md` |

Nothing reports a stopped worker yet. Until something does, look at the queue every day.
