# Release candidate — PR #11, portfolio branch, PR #10

**24 Dec 2026, after the corrections for the states of all paged lists, forecast scores and refused entries. Nothing here has been pushed, merged or deployed.** Paper trading only; all data and outcomes are synthetic.

Results, with command, exit code and exact commit: [evidence manifest](release-evidence.md). A result counts only for the commit it was measured on:
if a commit changes, run the checks again. This page and the manifest are on the local branch `docs/release-audit`, one documentation commit after
the portfolio branch, so that the commits below stay exactly the ones that were tested.

## 1. What is released

| Part | Commit | Where | State |
| --- | --- | --- | --- |
| `main` | `ffc99cf0f444cf1930bb2470ceeb27bf3f165241` | GitHub | live base |
| PR #11, contains #4, #5, #7, #8, #9 | `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef` | GitHub, open | frozen; its base is still PR #9's branch |
| `feat/portfolio-breakdown` | `29523c7e31ef7bdde29f94300602323e3ee7eb7d` | **local only** | 36 commits on top of `4d73491` |
| PR #10 | `1edfd341d3ae6f6829c02281378900b2c8100a4b` | GitHub, draft | cannot be merged as it is ([review](pr10-migration-review.md)) |
| `fix/pr10-migrations` | `0adf2468f9adc7acc5733b5ec583fd9abd743a3e` | **local only** | 20 commits on top of `1edfd34`; the last 15 are of 24 December |
| Merged candidate | `ec7758daba4198ad2fda682c7be11323f6e0ab2d` | **local only** | replaces `409a286`, `f7c733e` and `1acb029`, which are kept; for testing; the merges on GitHub get other ids and must have the same files |

PR #6 (`195512c`, documentation) is in none of these: [merge runbook](build6-merge-runbook.md) §1.

```
main ── #4 ── #5 ── #7 ── #8 ── #9 ── … dc99ffd ── … PR #11 ── portfolio branch
                                           └── … PR #10 ── fix/pr10-migrations
```

## 2. Order

**PR #11, then the portfolio branch, then PR #10 with its corrections.** The portfolio branch follows PR #11 without a conflict, so the only
conflicts are solved once, in the draft. The other order (PR #10 second) gives exactly the same files and database, and is tested too.

| Step | PR #10 last | PR #10 second |
| --- | --- | --- |
| Merge PR #11 into `main` | `24f9f1a4f5323fa9698bdc783f578b3389f7e9a0` | the same |
| Second | portfolio: `7e713521421d09af408935bda622e437a5be8296` | PR #10: `8fc4115fd115dea3d11957871c459759928dd817` |
| Third | PR #10: `ec7758daba4198ad2fda682c7be11323f6e0ab2d` | portfolio: `8156b0200e509112fec95d5dc8dd49a721e5dd60` |
| Files (tree) | `151a149f5d82df53dfd205ae93dfaf030d8bbaea` | the same |

Rebuild the candidate, in either order. The files (tree) are always the same. The commit ids above contain the signature of the container they were made in: a machine
without it gets other ids, so compare the tree. An earlier version of this page said that the ids are always the same; that was wrong.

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
| Secret scan, Gitleaks 8.24.2 as in CI: full history, files of the three commits, archives | local check | passed, see section 7. Hosted run still open |
| Dependency audit | local check | passed on the portfolio branch and the merged code; **fails on `fix/pr10-migrations` alone**, see section 7 |
| PR #10: tests of the job `INGEST_FUNDAMENTAL_EVENTS`, of `POST /fundamental/event-studies` and of the page `/fundamentals` | local check | written; both wiring faults of the audit are now caught on both commits: [manifest](release-evidence.md) sections 3 and 4. The corrections found on the way need the owner's review with PR #10 |
| PR #10: recovery of official sources, visible unreadable entries, decimal event studies, states of `/discover` | local check | written and tested, see the manifest, section 5. Needs the owner's review with PR #10; `/discover` is a page of the product that is changed on that branch |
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
1. Push the 20 commits of `fix/pr10-migrations` to PR #10's branch: an ordinary push, not forced, as they follow its head.
2. Change its base to `main`. Merge `main` into it and solve the two conflicts of section 2. Before this step a red browser job and a
   red dependency audit are expected: the branch still has older tests that depend on the time of day, and an old `cross-spawn` ([review](pr10-migration-review.md) section 7).
3. The files must equal the candidate: `git diff --stat <head> <candidate>` prints nothing.
4. CI green on that head; owner review; out of draft; merge commit.

**If a database already exists**, for every step that brings migrations: backup, stop API and workers, migrate, start all of them in the new
version. Then `/health/ready` must answer 200.

**If something is wrong:** stop at that step; `main` stays usable after each one. Undo with a revert through a new pull request. There are no down
migrations: a migrated database needs a correction in a new migration, or the backup.

## 6. Archives

**These three hold the state of 23 December** (`07ee3ab`, `1acb029`) and are unchanged. The three commits, the new candidate and the results of
24 December are in a further package, `synodos-pr10-coverage.tar.gz`, and the next state (`3a630d3`, `409a286`) in `synodos-reliability.tar.gz`; both are unchanged
as well. The present state, with all commits and results of this page, is in `synodos-cross-page.tar.gz`. Its checksum is handed over with it, because it contains this page.

| File | Bytes | SHA-256 | Content |
| --- | ---: | --- | --- |
| `synodos-release-candidate-complete.tar.gz` | 13,104,128 | `ec0b29755d78f7e198ee8121c9424c44b63c5476e030ebdf8faacc12e19577a6` | complete Git history (needs nothing from GitHub), raw results, audit, first archive |
| `synodos-test-history.tar.gz` | 31,354,954 | `1f7bb57877246e3ef10d7f951cea84eb7df24ddc7cb05ec14f842b0e7e955124` | exports of the 35 test databases |
| `synodos-release-candidate.tar.gz` (first, kept unchanged) | 2,083,501 | `89eabdef5be662b64d11a619aa393f3e39954167d9036f39b245ee8b2facb195` | the two branches as bundle and patches, manifest, fault lists |

- **The first archive alone is not enough.** Its bundle needs `main` from GitHub, and has neither the merged candidate nor the raw results. Together
  with `main` it gives both branches of 23 December and, by rebuilding, the files of both merge orders.
- Checked in a new directory: all checksums; both branches and both candidates cloned from the complete archive without network, exact ids, clean trees,
  `git fsck` without errors.
- **Where they are:** in the working container, which is temporary, and handed over in the session. A durable second copy is **not confirmed**. Until
  the owner has one, the two local branches exist nowhere else.
- This page and the manifest were written after the archives, because they quote their checksums. They come as a separate bundle.

| In the archive | Files | Migrations | API test files | Unit test files | Browser test files | `docs/` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `feat/portfolio-breakdown` | 508 | 20 | 28 | 22 | 13 | 154 |
| `fix/pr10-migrations` | 464 | 27 | 26 | 16 | 9 | 130 |
| `candidate` | 550 | 31 | 34 | 22 | 13 | 163 |

## 7. Security

- **Secrets:** no finding in the history of all branches and both candidates (238 commits, merges included), in the files of the three commits, or in the
  complete archive. The 15 commits of 24 December, the new candidate's history and the files of both: no finding either. `.gitleaksignore` lists reviewed fingerprints of test identifiers in old commits; it was not changed. A made-up token in a
  test repository was found, also after its deletion. The database exports give 11,613 findings of one rule, all on `idempotencyKey`: random request
  numbers, not credentials.
- **`cross-spawn` 7.0.6** on `fix/pr10-migrations`: GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f (high). Path: `eslint` 9.39.5 →
  `cross-spawn`, development only; the audit of production dependencies is empty on all three commits. The branch did not bring it: `main` and
  PR #10 have the same version, and PR #11 updated it to 7.1.2 (`8866f31`). The lock file of the branch is byte for byte that of PR #10, and that of the
  candidate is PR #11's, which is why only the branch on its own fails. Nothing was suppressed. It is a real advisory on the machines of developers and CI, not in the product,
  and it ends when `main` is merged into PR #10 (step C2).
- `minimatch` 11.0.9 on all three: GHSA-3924-r96c-gp9w (low), development only.

## 8. Historical test data

**Five databases with evidence were deleted by mistake** on 23 December 2026, 13:27:35 UTC, by a clean-up that matched names. Their rows are lost: there
was no dump, backup, snapshot or archived log. From 13:33 UTC the test suites of the old commits filled new databases under the same names.
These are new data, not the old. All of it was and is synthetic.

| Database | Written by the tests of | Lost: fills / reports | Same name today |
| --- | --- | ---: | ---: |
| `synodos_se_test` | `4d73491` | 22 / 21 | 34 / 31 |
| `synodos_sc_test` | `e766969` | 11 / 11 | 36 / 31 |
| `synodos_sc_buyers_test` | `e766969` | 319 / 177 | 317 / 177 |
| `synodos_sc_sellers_test` | `e766969` | 185 / 168 | 185 / 165 |
| `synodos_sc_loop_test` | `e766969` | 42 / 52 | 42 / 52 |
| **Total** | | **579 / 429** | 614 / 456 |

The 35 databases behind the present figures:

| Group | Databases | Fills | Reports |
| --- | ---: | ---: | ---: |
| Original, written on 22 December, never deleted | 23 | 10,665 | 10,808 |
| Recreated on 23 December (the five names above and seven more) | 12 | 929 | 713 |
| **All** | **35** | **11,594** | **11,521** |

The check of simulator versions gives 11,593 fills and 11,513 reports, because it signs in as each user:

- **1 fill and 1 report:** `72b98198-bbdb-430a-a68d-2aaa626c224b` in `synodos_sc_portfolio_test`. A test raised its fees by 1, so the application refuses to show that portfolio.
- **7 reports without a fill:** one cancelled report in each of seven main test databases. Its user does not have the shared test password, so the check cannot sign in.

Scripts and output are in the complete archive under `evidence/audit/`: `reconcile-counts.sh` and `users-without-login.mts`. The exports give the same result.
