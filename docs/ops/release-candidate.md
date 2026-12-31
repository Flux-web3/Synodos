# Release candidate — PR #11, portfolio branch, PR #10

> **Replaced on 31 December 2026** by [approvals and release sequence](../handover/release-approvals.md) and [reconciliation](../handover/github-reconciliation.md): new commits, and hosted
> CI runs again because the repository is public. Kept as the record of 30 December.

**30 Dec 2026, after the readiness audit ([report](release-readiness.md)) and a new rule for outages. Nothing here has been pushed, merged or deployed.** Paper trading only; all data and outcomes are synthetic.

**Final review, 24 December:** [findings](owner-review.md) · [evidence](release-evidence.md) · [hosted gates](hosted-release-gates.md). All five findings are corrected or decided;
the corrections wait for the owner's review. Hosted CI has not run on any of these commits.

Results, with command, exit code and exact commit: [evidence manifest](release-evidence.md). A result counts only for the commit it was measured on:
if a commit changes, run the checks again. This page and the manifest are on the local branch `docs/release-audit`, so that the
commits below stay exactly the ones that were tested. That branch started from the old portfolio head `29523c7` and has only documents and one script of its own.

## 1. What is released

| Part | Commit | Where | State |
| --- | --- | --- | --- |
| `main` | `ffc99cf0f444cf1930bb2470ceeb27bf3f165241` | GitHub | live base |
| PR #11, contains #4, #5, #7, #8, #9 | `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef` | GitHub, open | unchanged; its base is still PR #9's branch |
| `fix/pr11-resolution` | `f7296639a4693416ac18dc88280eaf90a984192e` | **local only** | 4 commits on top of `4d73491`: R1–R3, a rule for outages that did not work, one browser test, the rule that replaces it |
| `feat/portfolio-breakdown` | `8e0cbe394af32b152b992207f3de34ab3d8a3b58` | **local only** | 38 commits on top of `4d73491`; the last two are the time limit (R5) and two tests. **Does not contain R1–R3** |
| PR #10 | `1edfd341d3ae6f6829c02281378900b2c8100a4b` | GitHub, draft | cannot be merged as it is ([review](pr10-migration-review.md)) |
| `fix/pr10-migrations` | `15c2ecab45c1ebb6d7d39e6ad8dafe55311766af` | **local only** | 21 commits on top of `1edfd34`; the last one is R4 |
| Merged candidate, `candidate/2026-12-29` | `ae4df356bf98fc68854447610dfda28ecbc11141` | **local only** | replaces `bc8a01e`, `c677e27` and older ones, which are kept; for testing; the merges on GitHub get other ids and must have the same files |

PR #6 (`195512c`, documentation) is in none of these: [merge runbook](build6-merge-runbook.md) §1.

```
main ── #4 ── #5 ── #7 ── #8 ── #9 ── … dc99ffd ── … PR #11 ─┬─ portfolio branch
                                           │                 └─ fix/pr11-resolution
                                           └── … PR #10 ── fix/pr10-migrations
```

## 2. Order

**PR #11, then the portfolio branch, then PR #10 with its corrections.** The portfolio branch follows PR #11, also with its correction, without a conflict, so the only
conflicts are solved once, in the draft. The other order (PR #10 second) gives exactly the same files and database, and is tested too.

| Step | PR #10 last | PR #10 second |
| --- | --- | --- |
| Merge PR #11 into `main` | `d586202fe1b1f0f19450c458acc9daf9a81ebe07` | the same |
| Second | portfolio: `903cc4413a2ccde44961d6670e8e4d2209f95ad4` | PR #10: `bb16bc3ead766df24ff8ef956d423caecd873ff0` |
| Third | PR #10: `ae4df356bf98fc68854447610dfda28ecbc11141` | portfolio: `f84600a5dc0551b78e33b490648b8ee92e64b80a` |
| Files (tree) | `345a7b0e42528fc6e4182bb05ed2d54d3164df98` | the same |

Rebuild the candidate, in either order. The files (tree) are always the same. The commit ids above contain the signature of the container they were made in: a machine
without it gets other ids, so compare the tree. An earlier version of this page said that the ids are always the same; that was wrong.

```bash
scripts/release/build-candidate.sh <new directory> main fix/pr11-resolution feat/portfolio-breakdown fix/pr10-migrations [pr10-first]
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
| PR #10: recovery of official sources, visible unreadable entries, decimal event studies, states of `/discover` and of all other lists, decimal forecast scores, refused entries | local check | written and tested, see the manifest, sections 5 and 8. Needs the owner's review with PR #10; that branch also changes `/discover`, `/signals`, `/watchlist` and `/alerts`, which are not PR #10's own pages |
| CI time limit of the first job | local estimate | 40 minutes since `e9217ca`; 22 to 25 expected for the merged code: [manifest](release-evidence.md) section 10. To be confirmed by the first hosted run |
| Findings R1–R4 of the final review | local check | corrected and tested: [manifest](release-evidence.md) section 9. The commits need the owner's review |
| Three tests that failed now and then through the test itself; rule for outages of the market source | local check | the tests: corrected with approval, [manifest](release-evidence.md) section 12. The rule for outages of 27 December **did not work** with the application's own source and was replaced: section 13. The commits need the owner's review |
| GitHub CI on PR #11, the portfolio branch and PR #10 | hosted CI | **blocked by billing.** No step has ever run on these heads. Local checks do not replace it |
| Pushing the three local branches | owner | open |
| Review of PR #11; review of the portfolio pages and of one Probability and one Scalp report; ADR-007 v2, v3 and 0031 | owner | open |
| Taking PR #10 out of draft after its review, including the new route `POST /fundamental/event-studies` | owner | open |
| Merge approval, one per step | owner | open |
| Vercel: a push to `main` starts a **production** deployment unless the Ignored Build Step is "Don't build anything" | deployment | **not in effect**: six pushes were built from 23 to 29 December, see [hosted gates](hosted-release-gates.md) |
| Hosted database, worker, secrets, access gate | deployment | not there: [hosting configuration](hosting-configuration.md) |
| Backup before each migration; API and workers stopped while migrating | deployment | applies from the first hosted database on |

## 5. Steps

One at a time. After each merge: wait until CI on `main` has passed, then continue.

**A. PR #11**
1. Fix GitHub billing. Save the Vercel setting and prove it ([hosted gates](hosted-release-gates.md) sections 1 and 2).
2. Change the base of PR #11 to `main` (starts no CI). Then push `fix/pr11-resolution` to PR #11's branch (four commits, an ordinary push). Wait for three green jobs with more than 0 steps and 0 flaky tests on `f729663`: [conditions](release-readiness.md) section 5.
3. Owner approves. **Merge commit, no squash**, otherwise the portfolio branch no longer follows from `main`.
4. `git diff --stat origin/main f729663` prints nothing. Details: [merge runbook](build6-merge-runbook.md), route A.

**B. Portfolio branch**
1. Push `feat/portfolio-breakdown`, open a pull request to `main`. No conflict is expected.
2. CI green on its exact head; the owner reviews and approves. Merge commit.
3. `main` must have the files of `903cc44`: `git rev-parse origin/main^{tree}` gives `613d405d00eb850a88ded1d2a8fb6f2c976cf7fa`. (A comparison with the branch itself shows R1–R3 and the rule for outages, which it does not contain.)

**C. PR #10**
1. Push the 21 commits of `fix/pr10-migrations` to PR #10's branch: an ordinary push, not forced, as they follow its head.
2. Change its base to `main`. Merge `main` into it and solve the two conflicts of section 2. Before this step no CI runs, because
   GitHub starts none for a pull request with conflicts. If it ran, the browser job and the dependency audit would be red: the branch still has older tests that depend on the time of day, and an old `cross-spawn` ([review](pr10-migration-review.md) section 7).
3. The files must equal the candidate: `git diff --stat <head> <candidate>` prints nothing.
4. CI green on that head; owner review; out of draft; merge commit.

**If a database already exists**, for every step that brings migrations: backup, stop API and workers, migrate, start all of them in the new
version. Then `/health/ready` must answer 200.

**If something is wrong:** stop at that step; `main` stays usable after each one. Undo with a revert through a new pull request. There are no down
migrations: a migrated database needs a correction in a new migration, or the backup.

## 6. Archives

All checksums were compared again on 29 December; none of these files has been changed, replaced or deleted.

| File | Bytes | SHA-256 | State and content |
| --- | ---: | --- | --- |
| **`synodos-release-readiness.tar.gz`** | in its `.sha256` file | in its `.sha256` file | **present state:** all branches, both merge orders, documentation, patches, results, faults, every log of a failure. Needs no other file |
| `synodos-test-corrections.tar.gz` | 11,422,368 | `d5fb9c929a5bd3150e78d1cada758d7ccde62b8b5373665d0d8ec0d1fe3140d9` | 27 December, three tests and the second rule for outages, `490b73a`, `bc8a01e` |
| `synodos-rc-correction.tar.gz` | 11,341,718 | `41458c7d5cd2e4b5a6ca6cca1436c9937fb18b105ba365e41d57d58421dd9ce5` | 24 December, correction of R1–R5, `c677e27` |
| `synodos-cross-page.tar.gz` | 11,091,757 | `daa9af5287719b00742bb56fc17e68fcf0a611ab4d50160be7735079609af49b` | earlier on 24 December, `0adf246`, `ec7758d` |
| `synodos-owner-review.tar.gz` | 48,758 | `560943b7381b3daaa4a01f8d05e17848f758f17abdcd2e226995c5564f2cc0b6` | the final review: documentation commit, scripts and results. Needs the package above |
| `synodos-reliability.tar.gz` | 11,055,553 | `fca104d7ed1c667a02c6922f1526eb8f698c189421538e5f6304e1c3f9f108b6` | earlier on 24 December, `3a630d3`, `409a286` |
| `synodos-pr10-coverage.tar.gz` | 10,970,202 | `5e0e531b75532da0e40589c0d290e278446fbdf5f3277f8f2692a9840e67cd36` | earlier on 24 December, `8ff1445`, `f7c733e` |
| `synodos-release-candidate-complete.tar.gz` | 13,104,128 | `ec0b29755d78f7e198ee8121c9424c44b63c5476e030ebdf8faacc12e19577a6` | 23 December: complete history, raw results of P, audit, first archive |
| `synodos-test-history.tar.gz` | 31,354,954 | `1f7bb57877246e3ef10d7f951cea84eb7df24ddc7cb05ec14f842b0e7e955124` | 23 December: exports of the 35 test databases |
| `synodos-release-candidate.tar.gz` | 2,083,501 | `89eabdef5be662b64d11a619aa393f3e39954167d9036f39b245ee8b2facb195` | 23 December, first archive. **Not enough on its own:** needs `main` from GitHub |
| `synodos-release-audit-docs.bundle` | 12,801 | `ea0c0477997d9c493bed8e8e16a1c7f7ef86c4c2f7ad05e48be08f9eed96ead7` | 23 December: documentation of that audit |

**Keep at least** `synodos-release-readiness`, `synodos-test-corrections`, `synodos-rc-correction`, `synodos-cross-page`, `synodos-owner-review`, `synodos-release-candidate-complete` and `synodos-test-history`, each with its checksum.

**Recovery, without GitHub:**

```bash
sha256sum -c synodos-release-readiness.sha256                # must say OK
tar xzf synodos-release-readiness.tar.gz && cd synodos-release-readiness && sha256sum -c SHA256SUMS
git clone -b main synodos-branches.bundle ../synodos && cd ../synodos && git fsck
git checkout fix/pr11-resolution                           # f729663, four commits after 4d73491, PR #11 as on GitHub
git checkout feat/portfolio-breakdown                      # 8e0cbe3
git checkout fix/pr10-migrations                           # 15c2eca
git checkout candidate/2026-12-29                          # ae4df35; the other order: candidate/2026-12-29-pr10-first
git checkout docs/release-audit                            # this page
```

- Tried on 30 December in an empty directory without network and without the original signing key: exact commits, clean trees, `git fsck` without errors, the patches give the same files, both
  merge orders rebuilt to tree `345a7b0e…`. Migration files: PR #11 16, portfolio 20, PR #10 27, candidates 31.
- **A durable second copy is not confirmed.** The files are in the working container, which is temporary, and were handed over in the session. Until the owner has stored them, the three
  local branches exist nowhere else.

Files on 23 December:

| In the archive | Files | Migrations | API test files | Unit test files | Browser test files | `docs/` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `feat/portfolio-breakdown` | 508 | 20 | 28 | 22 | 13 | 154 |
| `fix/pr10-migrations` | 464 | 27 | 26 | 16 | 9 | 130 |
| `candidate` | 550 | 31 | 34 | 22 | 13 | 163 |

## 7. Security

- **Secrets:** no finding in the history of all branches and both candidates (238 commits, merges included), in the files of the three commits, or in the
  complete archive. The complete histories of the two present candidates and the files of all present commits: no finding either. `.gitleaksignore` lists reviewed fingerprints of test identifiers in old commits; it was not changed. A made-up token in a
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
