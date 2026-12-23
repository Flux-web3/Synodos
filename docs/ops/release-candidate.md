# Release candidate — PR #11, portfolio branch, PR #10

**23 Dec 2026. Nothing here has been pushed, merged or deployed.** Paper trading only; all data and outcomes are synthetic.

Results and the exact commit of each result are in the evidence manifest delivered with the patches. A result counts only for the commit it was
measured on: if a commit changes, run the checks again.

## 1. What is released

| Part | Commit | Where | State |
| --- | --- | --- | --- |
| `main` | `ffc99cf` | GitHub | live base |
| PR #11, contains #4, #5, #7, #8, #9 | `4d73491` | GitHub, open | frozen; its base is still PR #9's branch |
| `feat/portfolio-breakdown` | head of the branch | **local only** | built directly on `4d73491` |
| PR #10 | `1edfd34` | GitHub, draft | cannot be merged as it is ([review](pr10-migration-review.md)) |
| `fix/pr10-migrations` | `07ee3ab` | **local only** | five commits on top of `1edfd34` |

PR #6 (`195512c`, documentation) is in none of these: [merge runbook](build6-merge-runbook.md) §1.

```
main ── #4 ── #5 ── #7 ── #8 ── #9 ── … dc99ffd ── … PR #11 ── portfolio branch
                                           └── … PR #10 ── fix/pr10-migrations
```

## 2. Order

**PR #11, then the portfolio branch, then PR #10 with its corrections.** The portfolio branch follows PR #11 without a conflict, so the only
conflicts are solved once, in the draft. The other order (PR #10 second) gives exactly the same files and database, and is tested too.

Rebuild the candidate, in either order (the same commits always give the same ids):

```bash
scripts/release/build-candidate.sh <new directory> <main> <PR #11> <portfolio> <fix/pr10-migrations> [pr10-first]
```

| Conflict | Solution | Why |
| --- | --- | --- |
| `apps/api/test/env.ts` | keep the test databases of both branches | each test file needs its own |
| `docs/perf/results/small.json` | keep PR #11's file | it is the later measurement, the one `docs/perf/README.md` describes. PR #10 only reformatted the old one: same numbers as the common ancestor |

Any other conflict means that a commit has changed: the script stops.

## 3. Migrations

31 files, each number once. A branch adds only its own; the runner adds missing files in the order of their numbers, also late ones.

| Files | Come with |
| --- | --- |
| 0001–0011 | `main` |
| 0012–0016 | PR #11 |
| 0027, 0028, 0030, 0031 | portfolio branch |
| 0017–0026 (0025 corrected), 0029 | PR #10 with its corrections |

`apps/api/scripts/verify-merge-orders.ts` compares every way to the final schema, with the files of the commits themselves and with data written by
older versions. Rules for files and versions: [database](../database.md), "Migration numbers".

## 4. Gates

| Gate | Kind | State |
| --- | --- | --- |
| Format, lint, types, build, unit, API, script and browser tests on each branch and on the merged code | local check | passed, see the manifest. `fix/pr10-migrations` needs PR #11's browser tests (step C2) |
| Migrations: new databases, upgrades, both orders, access rights, historical data | local check | passed, see the manifest |
| API and two workers on every upgraded schema | local check | passed, see the manifest |
| API suite as an owner without superuser rights (Neon- and Supabase-like, as in CI) and through a transaction pooler | local check | passed, see the manifest |
| GitHub CI on PR #11, the portfolio branch and PR #10 | hosted CI | **blocked by billing.** No step has ever run on these heads. Local checks do not replace it |
| Pushing the two local branches | owner | open |
| Review of PR #11; review of the portfolio pages and of one Probability and one Scalp report; ADR-007 v2, v3 and 0031 | owner | open |
| Taking PR #10 out of draft after its review, including the new route `POST /fundamental/event-studies` | owner | open |
| Merge approval, one per step | owner | open |
| Vercel: a push to `main` starts a **production** deployment unless the Ignored Build Step is "Don't build anything" | deployment | to be confirmed on the first push |
| Hosted database, worker, secrets, access gate | deployment | not there: [hosting configuration](hosting-configuration.md) |
| Backup before each migration; API and workers stopped while migrating | deployment | applies from the first hosted database on |

## 5. Steps

One at a time. After each merge: wait until CI on `main` has passed, then continue.

**A. PR #11**
1. Fix GitHub billing. Confirm the Vercel setting.
2. Change the base of PR #11 to `main`, start CI on `4d73491`, wait for three green jobs with more than 0 steps.
3. Owner approves. **Merge commit, no squash**, otherwise the portfolio branch no longer follows from `main`.
4. `git diff --stat origin/main 4d73491` prints nothing. Details: [merge runbook](build6-merge-runbook.md), route A.

**B. Portfolio branch**
1. Push `feat/portfolio-breakdown`, open a pull request to `main`. No conflict is expected.
2. CI green on its exact head; the owner reviews and approves. Merge commit.
3. `git diff --stat origin/main <head>` prints nothing.

**C. PR #10**
1. Push the five commits of `fix/pr10-migrations` to PR #10's branch: an ordinary push, not forced, as they follow its head.
2. Change its base to `main`. Merge `main` into it and solve the two conflicts of section 2. Before this step a red browser job and a
   red dependency audit are expected: the branch still has older tests that depend on the time of day, and an old `cross-spawn` ([review](pr10-migration-review.md) section 7).
3. The files must equal the candidate: `git diff --stat <head> <candidate>` prints nothing.
4. CI green on that head; owner review; out of draft; merge commit.

**If a database already exists**, for every step that brings migrations: backup, stop API and workers, migrate, start all of them in the new
version. Then `/health/ready` must answer 200.

**If something is wrong:** stop at that step; `main` stays usable after each one. Undo with a revert through a new pull request. There are no down
migrations: a migrated database needs a correction in a new migration, or the backup.
