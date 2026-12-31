# Release candidate: evidence manifest

30 December 2026, after the readiness audit (section 13). Short version: [release readiness](release-readiness.md). **This is the only valid list of evidence;** it replaces earlier manifests. A result counts
only for the commit in its column. All data is synthetic. Release order and gates: [release candidate](release-candidate.md).

| | Commit | Tree |
| --- | --- | --- |
| **R** PR #11 with its corrections, `fix/pr11-resolution` | `f7296639a4693416ac18dc88280eaf90a984192e` | `e87347e14baf9d93f0d2d9a212cf913e300d46ec` |
| **P** `feat/portfolio-breakdown` | `8e0cbe394af32b152b992207f3de34ab3d8a3b58` | `adedaa630f002dd305715fba99447e01aec9badd` |
| **F** `fix/pr10-migrations` | `15c2ecab45c1ebb6d7d39e6ad8dafe55311766af` | `1e98184c77b1db2b3751b70f6804cb5bd36414fd` |
| **N** R and P merged: `main` after step B | `903cc4413a2ccde44961d6670e8e4d2209f95ad4` | `613d405d00eb850a88ded1d2a8fb6f2c976cf7fa` |
| **M** final candidate, `candidate/2026-12-29` | `ae4df356bf98fc68854447610dfda28ecbc11141` | `345a7b0e42528fc6e4182bb05ed2d54d3164df98` |
| **M2** the other merge order, `candidate/2026-12-29-pr10-first` | `f84600a5dc0551b78e33b490648b8ee92e64b80a` | the same as M: 567 files, 31 migrations |

P and F have not changed since 27 and 24 December. Since then R, N and M changed in exactly five files: `loop/resolution.ts`, `market-resolver.test.ts`, one test in `paper-loop.test.ts`, a comment in
`packages/venues/src/provider.ts` and `docs/paper-loop.md`. No migration, no web page, no dependency, no workflow.

## Evidence at a glance

| Kind | State |
| --- | --- |
| **Product tests, local** | passed on R, P, F, N and M |
| **Deliberate faults, local** (shows whether tests notice errors; says nothing about hosting) | 0 known unnoticed, 1 without effect |
| **Hosted CI** | **none, on any commit of this table.** The jobs for `4d73491` and PR #10 ended with 0 steps (billing) |
| **Hosted database, worker, deployment** | **none** |

Environment: this container, 4 cores, Node 22.24, PostgreSQL 16 on the same machine, Chromium of Playwright 1.65.1. Each cell has one of four labels; they are never to be added together.

- **FRESH**: run on exactly this commit on 29 or 30 December.
- **SAME COMMIT, date**: run on exactly this commit, but earlier. Not repeated.
- **INHERITED, date**: run on an earlier commit whose relevant files are the same byte for byte. A reason, not a repetition.
- **NEVER**: not run.

| Check | Command | R | P | F | N | M |
| --- | --- | --- | --- | --- | --- | --- |
| Format, lint, types, build | `pnpm format:check`, `lint`, `typecheck`, `build` | FRESH pass | FRESH pass | FRESH pass | FRESH pass | FRESH pass |
| Unit | `pnpm test:unit` | FRESH 195 | FRESH 340 | FRESH 195 | FRESH 340 | FRESH 340 |
| Scripts | `pnpm test:scripts` | FRESH 26 | FRESH 26 | FRESH 26 | FRESH 26 | FRESH 26 |
| API and worker, restricted role | `vitest run` in `apps/api` | FRESH 326 | FRESH 502 | FRESH 469 | FRESH 541 | FRESH 742 |
| The same, Neon-like / Supabase-like owner | `emurun.sh`, with the two checks of access rights | FRESH 326 / 326 | SAME COMMIT, 27 Dec: 502 / 502 | SAME COMMIT, 24 Dec: 469 / 469 | FRESH 541 / 541 | FRESH 742 / 742 |
| The same, transaction pooler | `scripts/db/pooler-transaction-test.sh` | FRESH 326 | SAME COMMIT, 27 Dec: 502 | SAME COMMIT, 24 Dec: 469 | FRESH 541 | FRESH 742 |
| Browser | `playwright test` | FRESH 79 | FRESH 91 | FRESH 132, with R's test files | FRESH 91 | FRESH 144 |
| Browser, API inside the web server | the same, `E2E_API_MODE=embedded` | FRESH 66, 1 n/a | FRESH 78, 1 n/a | NEVER | FRESH 78, 1 n/a | FRESH 131, 1 n/a |
| Browser, staging configuration | `playwright test -c playwright.embedded-staging.config.ts` | FRESH 9 | FRESH 9 | NEVER | FRESH 9 | FRESH 9 |
| Dependencies, high or critical | `pnpm audit --audit-level high` | FRESH pass | FRESH pass | FRESH **fails**: 1 critical, 2 high, development only | FRESH pass | FRESH pass |
| Dependencies, production | the same with `--prod` | FRESH pass | FRESH pass | FRESH pass | FRESH pass | FRESH pass |
| Secrets, files | `gitleaks dir` 8.24.2 | FRESH none | FRESH none | FRESH none | FRESH none | FRESH none |
| Secrets, history of M and M2, 258 commits each | `gitleaks detect` | FRESH none, contained | FRESH none, contained | FRESH none, contained | FRESH none, contained | FRESH none |
| Faults, resolver, 41 | `faults_r2.py` | FRESH 40 of 41 caught, 1 without effect | — | — | — | FRESH 40 of 41 caught, 1 without effect |
| Faults, older ones of the resolver and settlement, 15 | `scripts/mutation/build6.py` | FRESH 15 of 15 | — | — | — | INHERITED from R |
| Faults, three corrected tests | `faults_tests2.py` | FRESH 5 of 5 (staging) | FRESH 6 of 6 (portfolio), 6 of 6 (report) | — | — | INHERITED from R and P |
| Faults, official events (R4), 25 | sections 9 and 12 | — | — | SAME COMMIT, 24 Dec: 25 | — | INHERITED, 24 Dec: 25 |
| Faults, other older ones | sections 2, 4, 5, 8 | INHERITED: 37 of 52, 23 Dec | INHERITED: 254 of 254, 23 Dec | INHERITED: 173 + 4 | — | INHERITED: 59 of 59 on 27 Dec, rest earlier |
| Hosted CI | GitHub Actions | NEVER | NEVER | NEVER | NEVER | NEVER |

"1 n/a": the one test that needs an API listener of its own. No other test was skipped, and none was repeated to pass. In F's browser run eight test files are those of R, as in step C2 of the release.
M2 was not tested on its own; its tree is that of M. The runs as another owner and through the pooler are the **same** tests in another environment.

| Migrations | State |
| --- | --- |
| **19 paths without data**, P, F and both together | FRESH: 19 of 19 agree. The files are byte for byte those of 23 December |
| **80 paths with old data** | **NOT REPEATED.** Last on 23 December, on the commits of that day. The 19 paths do not replace them: they show the same schema at the end, not what happens to existing rows |
| API and two workers on five starting schemas; simulator versions on old data | NOT REPEATED, 23 December, on `1acb029` |
| On a hosted database; backup and restore with 31 migrations | NEVER |

| Time | R | P | F | N | M |
| --- | ---: | ---: | ---: | ---: | ---: |
| API suite, alone on the machine | 38 s | — | — | 114 s | 154 s |
| API suite, next to others | 61 s | 164 s | 73 s | 222 s | 271 s |
| Browser, two servers | 127 s | 164 s | 179 s | 172 s | 320 s |
| Browser, API inside the web server | 125 s | 161 s | — | 183 s | 279 s |

The machine was faster than on 27 December (M alone: 216 to 258 s then). The estimate of section 10 for the first CI job, 22 to 25 of 40 minutes, therefore stays as it is; it is an estimate until the first hosted run.
Performance under load: NOT REPEATED, 23 December, `29523c7` (section 7).

First runs of this round that failed: two API tests on R, N and M, corrected before the final commits, and a set of browser runs without their database, my mistake in the setup. Section 13; logs in `failures/`.

**Still never run:** hosted CI on any of these commits; migrations, backup and restore on a hosted database; a real pooler of a provider; TLS to a provider; a deployed web server, worker and cron; client
address behind Vercel; any real feed or market source; old data on the present commits; the timing of the CI jobs on GitHub.

Patch identities (`git patch-id --stable`) of the commits after `7719560` and of the PR #10 corrections:

```
b247d2cdcf30cd3d09729573c90684d6c95835ae  c79061fd2dfc6f65a95faeba42563cbe4acf64b6  test: close the evidence gaps of the release candidate; names in the timeline stay whole
b99ee030894fbdcf27a6723ed982fa2bd3ee189c  11599b7afad5b0d663b5fb30dc9ce93cdf09a50c  test: each check for a repeated request, and each rule of the allocation guards, on its own
41433d03494068be9d716aa62ba907f403c1c2c4  d05c50bc6efb16baa091e204dc5d118291239507  test: the Build 6 fault campaign runs on today's code again
34771587dff70647c03d16359b5b0607e9f4761b  ffcf7a2edae4f7930f201d16d0128da7594cc5f5  test: a decision hides every check that quotes a price the venue may not show
fe0a412e5cfbddd23110adbc0395ada7eeaa7c91  9bc556bb2580dbeedf827a7e01739f606e7d1ba2  docs: release candidate, evidence and the way to release it
bbe9e2f4188b150b8aadd2065d1bc2cfc534a7e4  674497c564d599300a747a3d18e30a81ab46d7ff  test(e2e): the alert tests wait for the page's first look, not for 300 ms
9e9ac08fb52e30959b5e44a90a1fb3f5097b1d11  1a7793e4d0641c73ed90b151707ffc75771e9c86  test(e2e): three browser tests no longer depend on the minute or on timing
2a8352a9438c8ecce043fd133fd2c4544f4933d6  2def8bac05f1672aa09ea21d6f1dd72e9c9cf178  test: the API suite passes as a database owner without superuser rights, as in CI
29523c7e31ef7bdde29f94300602323e3ee7eb7d  2aa660bb713f74af9baa9cc2941ce2ffb89bced8  test(db): the pooler test closes idle connections, so the server does not run out of them
2e41011e1d68d7109ee3cd3b79751f253bc8707c  aead54ea371c653e4b39243f8cc2f4133d860a0e  fix(db): 0025 ended twice and was not valid SQL
32396ef43f9e6b548b6497f7e0c626547c8bb8b1  acacfa01134ea00c9a3d992a80e31ebec5ccc390  fix(db): one complete list of runtime grants in 0029
e44588b53e4ffa544e37d31ae5d894edd81d5e1b  adcffa171cf68891a8462e0c993fc47899a3972f  fix(intel): queries the runtime role may run; an identical surge retry is a retry
4f788e0e6a9be483d5697439c6dc260e58d44315  7412289e7c2fde141ad3371092a3155c0f597166  fix(db): the two release checks for access pass again, and the API suite runs them
07ee3ab204dee3e338c4550ab036cde11715aad6  459cbe94c3e8f66fd437c7f5089024947930fa53  test(db): the release check may warn about the server, only a FAIL counts
f38c17f35a4b8281349035fbb49641c341f16a7f  e8643f72c8c6a583068ad79d745f6fc03f6a5c60  fix(intel): an unreadable official feed is a failed scan, an impossible event version a bad request
25de03e2039cda40d0dc753c6c0bfdb47a50afe8  f5a4a9d32916169f590fa91ded1ab6ed57a29553  fix(web): the fundamentals page says what it shows
8ff1445a098d71c9a95501fda619608de2bff797  e855a0ce0a0f7cb6b26a8b89bc9ffac396a6e7bc  test: the wiring of the fundamental event job, the event study route and the fundamentals page
6f0eeec9da1d4f87835e1891bf71a31b653b09f3  9747f717245171ccf7157cd48bc5461de95d08bd  fix(web): a failed discovery request is not an empty result
379d218e83ae1225453ce1d4478901c157e47f08  d16449dc55899019f7b15cfa83dd06ca0c2d863b  fix(intel): calculate event studies with decimals
579a1465e506c512c1fb38bec2a5a51c94faaa32  f88d90e7017004c6ec3e2cf41c2f87dc19bc77f1  fix(intel): official sources recover from outages and report unreadable entries
ea1d2e5ce947c29ff85f11f30d857874790adecc  bed0ab1036ac54a242883365152822d1d11c021e  fix(web): a new filter does not start with the failure or the items of the last one
e3add5cc0449b62e2cd64d169e36b2bdc91993bf  40bdcfb59b18e3091c25c30edaf71dfa2f4a588c  test(intel): restarts of failed scans under waiting, repeated and simultaneous schedulers
4e20f8069f180ae0778c316e716c17eb96e7322e  788b4267c56cfd8ffcf217447f971b76d5bd511f  refactor(intel): the checkpoint row already orders two scans that end together
de691f28c25be1e61fec3309ba82ef60f427d322  338850a527dda02a1531bb2d992cca7be3e8a4f7  test(web): a retry of the next page does not load the first one again
3a630d39331e6ccc47464ca9241bd540146fab76  67ab0e25648aef58daa7bf893f095f76d5f53f38  test(intel): the scheduler test needs no superuser
f8ae91dd50ad21c7c8dba0387cf71a24837a0ee3  5f86dfc891d8325991b911dbdcba9c9e92c8dde6  fix(web): signals, watchlist, alerts and fundamentals tell a failed list from an empty one
2e2ecf374b4963476a22dcdd1a61b24a7c152669  aa047db0e2f400b740564de41a68aefbbc7fe257  fix(intel): forecast research is scored with decimals
e49d11991bba96cb76517815a123fc9acb255d5e  b90d8aaebcfb61cc2d3164a74967937920c93cfc  fix(intel): an entry that the database refuses costs only itself
0adf2468f9adc7acc5733b5ec583fd9abd743a3e  678c03c703b8c81174701788d1e555733162c400  test: a failure of an earlier filter, and a label cut through a character
3bc9ea837878cb40b8f59633d7eadb3f75acacc3  fef8bb09b10489e62b90644ae1818045d6c6b7f8  fix(loop): closing time of settled trades; one market or a full batch no longer blocks resolution
e9217ca1a1c23f3d460d0d429db189df40ecf4de  d758bb3fad5a9b390f3626dcd228864730a0fdf9  ci: 40 minutes for the first job (approved)
15c2ecab45c1ebb6d7d39e6ad8dafe55311766af  68409b09d0c8539c5ffe4a946bce712dfa123d04  fix(intel): a correction by an official source is a new version of the same event
2e71f04b1fd5f52ff61d2b69c2c165e217518868  eb82f54ca847bfc6b0805c63e8311d45556e7074  fix(loop): one silent market is told apart from an outage by asking the source, not by counting
490b73ae48d564d543887c7393ad7b78e3db9924  98d8dc4efa1307e3fcdff20020af1751913fa0f5  test(e2e): the staging gate test looks for the alert with the message, not for the only alert
8e0cbe394af32b152b992207f3de34ab3d8a3b58  fe0d4a5f1f9325add4e54fd862eb3440ecd52a87  test: two tests no longer depend on chance
```

## 1. Checks

**State of 27 December, on the commits of that day** (R `490b73a`, N `213c83d`, M `bc8a01e`). The present results are in the matrix above.

Exit code 0 and no failed or skipped test ("n/a": the one test that needs an API listener, in the mode without one). R, P, N and M: fresh, 27 December, logs in `results/` of
`synodos-test-corrections.tar.gz`, named by the letter of the commit and a running number; no log was overwritten. F: 24 December, logs in `synodos-rc-correction.tar.gz`, except the
build and the browser run. The commit of each run was printed by the command that ran it (`A.txt` to `I.txt`).

| Check | Command | R | P | F | N | M | Log |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Format, lint, types, build | `pnpm format:check`, `lint`, `typecheck`, `build` | pass | pass | pass | pass | pass | `*_lint.1.log` … |
| Unit | `pnpm test:unit` | 181 + 14 | 325 + 15 | 181 + 14 | 325 + 15 | 325 + 15 | `*_test_unit.1.log` |
| Scripts | `pnpm test:scripts` | 26 | 26 | 26 | 26 | 26 | `*_test_scripts.1.log` |
| API, restricted role | `vitest run`, in one piece | 309 | 502 | 469 | 524 | 725 | `*_api.1.log`, `timing_*` |
| Neon-like and Supabase-like owner | `emurun.sh` | 309 / 309 | 502 / 502 | 469 / 469 | 524 / 524 | 725 / 725 | `emu_*/` |
| Transaction pooler | `scripts/db/pooler-transaction-test.sh` | 309 | 502 | 469 | 524 | 725 | `pooler_*.log` |
| Access rights | `verify-lockdown.sql`, `verify-runtime-negative.sql`, inside the two emulations | PASS | PASS | PASS | PASS | PASS | `emu_*/` |
| Browser | `playwright test` | 79 | 91 | 132 (note 1) | 91 | 144 | `*_http.1.json` |
| Browser, API inside the web server | the same, `E2E_API_MODE=embedded` | 66, 1 n/a | 78, 1 n/a | never run | 78, 1 n/a | 131, 1 n/a | `*_embedded.1.json` |
| Browser, staging configuration | `playwright.embedded-staging.config.ts` | 9 | 9 | never run | 9 | 9 | `*_staging.1.json` |
| Migration paths, both merge orders, no data | `verify-merge-orders.ts` | 19 of 19 over P, F and both together | | | | | `merge-orders.txt` |
| Dependencies, high or critical | `pnpm audit --audit-level high` | exit 0 | exit 0 | **exit 1**: 1 critical, 2 high | exit 0 | exit 0 | `audit_*` |
| Dependencies, production only | the same with `--prod` | exit 0 | exit 0 | exit 0 | exit 0 | exit 0 | `audit--prod_*` |
| Secrets, files of the commit | `gitleaks dir` 8.24.2 | exit 0 | exit 0 | exit 0 | exit 0 | exit 0 | `gl_tree_*` |
| Secrets, complete history of M and M2 (284 commits) | `gitleaks detect` | exit 0 | | | | | `gl_history_*` |

Not repeated, only from 23 December on `1acb029`: API and two workers on five starting schemas (5 of 5), simulator versions on old data (0 wrong), migration paths with data (80 of 80).

Notes:

1. F has older browser tests that depend on the time of day. It was run with the test files of PR #11 in place of its own and
   its new `fundamentals.spec.ts`, `discover.spec.ts` and `list-states.spec.ts` (79 + 11 + 13 + 29), so its working tree was not
   clean in that run. All other runs had clean trees.
2. In the emulation logs, one line "OVERALL: FAIL" per provider is intended: a counter-test that has to fail.
3. The first manifest said that Gitleaks was not installed and that every run had a clean tree. The first is no longer true; the second was wrong for note 1.
4. On 23 and 24 December, before the correction: the run of all phone widths opened 93 views on P, with manual, Probability and Scalp reports. On M no Scalp signal could be traded at that minute, so
   the Scalp report was not opened at phone width there; the files of that page are the same as on P. M also opened PR #10's new page `/fundamentals`.
5. The 31 migration files are byte for byte those of `1acb029`. Old data was not migrated again. The commits since then do change market resolution and official events (section 9), in
   code only: rows written before keep their content, see the limits there.

## 2. Deliberate faults of the earlier commits

**Inherited**, on the commits before the correction (F `0adf246`, M `ec7758d`, P `29523c7`). The faults in files changed since then ran again: section 9.

| List | Commit | Result |
| --- | --- | --- |
| Build 6 | P | 52 of 52 caught by a test |
| Portfolio, reports, shared offers, stops, Scalp, integrity, repeated requests | P | 200 of 200 caught by a test |
| Page layout | P | 2 of 2 caught by a test |
| PR #10 corrections | F | 5 of 6 caught by a test; the sixth (0025 as pushed) stops the migration with `syntax error at or near ")"`, before any test starts |
| Added by the audit (section 3) | `1acb029` | 14 faults: 11 caught by a test, 2 not noticed **then**; 0025 as pushed stops the migration again |
| Lists of 24 December, first state (sections 4 and 5) | `3a630d3`, `409a286` | 122 of 122 caught by a test on each |
| **The same 122 again** | F | 121 caught by the tests of their own list; the other by the new list tests (section 8) |
| **The same 122 again** | M | the same |
| **51 new ones** (section 8) | F | 51 of 51 caught by a test |
| **The same 51** | M | 51 of 51 caught by a test |

| Outcome, each fault counted once per commit it ran on | Caught by a test | Stopped by the migration | Not noticed |
| --- | ---: | ---: | ---: |
| Lists of 22 and 23 December (254 + 6) | 259 | 1 | 0 |
| Audit, 23 December | 11 | 1 | 2, both caught since 24 December |
| 122 on `3a630d3` and on `409a286` | 244 | 0 | 0 |
| 122 + 51 on the present F and M | 346 | 0 | 0 |
| **Today** | | | **0 known** |

"Stopped by the migration" is not a catch by a test. The older lists were not repeated on the new commits; three of their files
have changed since (`intel/jobs.ts`, `intel/processing.ts`, `intel/ops.ts`). The four faults in these ran again on the present M: 4 of 4 caught.

The first two lines: 254 + 6. Seven entries of the older lists are left out, because the same fault is in another list. Names and catching tests: `faults_*.txt`.

## 3. Is the merged code itself tested?

Measured on 23 December, on `1acb029`. The fault lists ran on the two branches, not on M. In M, 545 of 550 files equal the file of one branch. Five equal neither: `README.md`,
`apps/api/src/app.ts`, `intel/jobs.ts`, `intel/processing.ts` and `apps/api/test/env.ts`. In the three source files the merge only adds PR #10's
lines. The faults in these files, those of PR #10 and five new ones were therefore run on M:

| Faults on M | Result |
| --- | --- |
| `jobs.ts`, `processing.ts` of Build 6 (J1, J2, J3) | 3 of 3 caught |
| PR #10's list | 5 of 5 caught; 0025 stops the migration |
| Routes for fundamental data and for event studies not registered; ingestion job without priority | 3 of 3 caught |
| Ingestion job not registered for processing (`processing.ts`) | not noticed by the 565 API tests of that day; **caught now** on F and M (14 tests fail) |
| API gives no official sources to processing (`app.ts`) | not noticed by the 565 API tests of that day; **caught now** on F and M (13 tests fail) |

## 4. The gaps in PR #10's tests, closed on 24 December

| New tests | Number | What they show |
| --- | ---: | --- |
| `apps/api/test/fundamental-wiring.test.ts` | 14 | the API and a real worker process run the job of all three official sources up to what a user reads (offline feeds, no request leaves the machine); repeats and three workers at once store once; failures are retried, end as dead jobs with their reason and can be started again; work that cannot succeed ends at once; no table outside events and queue changes |
| `apps/api/test/event-study-route.test.ts` | 10 | session, request header, origin; every field malformed; each reason with its status; exact numbers and rows; ten requests at once make one study; a database error or a lost connection leaves nothing half stored; users see nothing of each other; withdrawn rights close a study; limit of 12 a minute |
| `apps/web/e2e/fundamentals.spec.ts` | 11 | menu, title, loading, empty, filled and failed states; paging; filters; past-move check with refused input; failure and retry; ended session; keyboard alone with visible focus; names, headings; axe-core on each state at 1280 and 390 px, width also at 320 px |

**Defects they found in PR #10, corrected there** (each test failed before its correction):

| Defect | Commit |
| --- | --- |
| An empty, cut-off or unreadable answer of the Federal Reserve or BLS ended as a successful scan without news | `f38c17f` |
| `eventVersion` above the integer range of the database gave 500, not 400 | `f38c17f` |
| A failed event list also said that there are no events | `25de03e` |
| After another search the coin field said "All verified coins", while the list was still filtered by one coin | `25de03e` |
| A failed coin search could not be repeated with the button | `25de03e` |
| The page had no title of its own; two fields had another name than their label | `25de03e` |

**Faults, 58 on each commit:** 7 wiring, 11 job, 14 route, 26 page. Control runs without a fault pass. Three remarks on how they ran:

- First run: "simultaneous requests not ordered" was not noticed, because ten fast requests do not reliably meet. The test now holds the first one for
  0.3 s; the whole route list was repeated.
- Five page faults had no valid first run on either commit: one ran into the time limit and its servers blocked the next four. One of them and that first one were
  then misread by the script. All were repeated with a corrected script; only those runs count.
- "Coin filter not sent" was at first caught by a side effect. A direct check was added and the fault repeated.

They ran on copies of `a35f630` and `5376d62`. The final commits differ from these only in the two test files changed as described; no product file differs.

**Specification.** The route matches `docs/fundamental-intelligence-build8-9.md` and the Notion proposal for it: signed-in users only, evidenced link, crosswalk
valid at the anchor, current rights, complete windows only, repeatable without a second study. A study is public research data without an owner, so
users share it on purpose; there is no route to list or read studies.

The four points this section left open (dead sources, silent entries, JavaScript numbers, `/discover`) are the subject of section 5.
No real feed was contacted, then or since.

## 5. Reliability, visible errors and exact numbers, 24 December

State of `3a630d3` and `409a286`. The counts here are those of that day's state; the present ones are in sections 1 and 2.

Eight commits on `fix/pr10-migrations`, `6f0eeec` to `3a630d3`. How it works: `docs/fundamental-intelligence-build3.md`, `-build7.md`, `-build8-9.md` there.

| Subject | Before | Now |
| --- | --- | --- |
| Outage of an official source | after five attempts (about 75 seconds) the source was not scanned again until an operator acted | the scheduler of the API and of the worker starts the failed scan again after 5, 10, 20, 40, then every 60 minutes, in the same job. Permanent failures and sources that are switched off stay dead and visible |
| Two scans of one source | a scan by hand or a retried job began a second endless chain | one chain is left |
| Unreadable entry | left out without a message (Federal Reserve, BLS), or the whole scan ended for good (USGS, an entry too long to store) | named in one structured warning with source, entry and reason; the others are stored |
| Dates that do not exist (30 February) | stored as another day | unreadable entry |
| End of a scan | succeeded or failed | processed, partial, empty, unavailable, invalid, failed: in the log and in the operations status |
| Event studies and matched controls | JavaScript numbers | decimals; `quality` in the answer is unchanged in form, `exact` with decimal strings is new. Methodology `event-study-v3`: stored studies stay, the same request makes a new one |
| `/discover` | an error stood next to "No propositions match these filters" | separate states for loading, empty, partly loaded, failed and filled, with a retry |

| Tests | Number |
| --- | ---: |
| `fundamental-recovery.test.ts` | 18 |
| `feed-reading.test.ts` | 24 |
| `event-study-decimal.test.ts` | 11 |
| `apps/web/e2e/discover.spec.ts` | 13 |

**Changes to earlier tests**, none weaker: candles in the unit tests are strings; the error category is more precise (`FeedUnavailableError`); the list of tables
an ingestion may change has one more, `pipeline_checkpoints`, and only its rows `fundamental:*`; the study route also checks `exact`.

**Faults, 122 on each commit:** the 58 of section 4 again, and 64 new ones: 16 recovery, 18 visible errors, 15 decimals, 15 `/discover`. All are caught by a test on F and on M.

- First runs: seven new faults were **not** noticed. Six showed weak tests, among them a clock that stood still and so hid a second chain of scans; the tests are
  sharper now. One showed that a lock was not needed; it is removed and the fault now attacks the one that is.
- The API faults ran on `4e20f80` and `ab3f666`, the page faults on the same commits, the last page fault again on `de691f2` and `69fdfbf`. The final commits differ from
  these only in two test files (`discover.spec.ts`, `fundamental-recovery.test.ts`); no product file differs.
- The emulation of Neon and Supabase then found that one new test needed a superuser. Corrected; the numbers in section 1 are those of the final commits.

**Not touched:** between `f7c733e` and M no file of paper execution, shared liquidity, settlement, ledger, reports or migrations differs. `intel/jobs.ts`, the queue all of them use,
has one new function for official sources and an extra column when a job is claimed.

**Left open then, corrected in section 8:**

- `/signals`, `/watchlist` and the alerts inbox still showed an empty text next to an error, as `/discover` did. They were not part of this request.
- `forecastResearch.ts` (Brier score, calibration) still calculated with JavaScript numbers. It is no part of event studies.
- An event that the database refuses, for a reason the reader does not know, still failed the whole scan.

## 6. Migrations and old data

80 of 80 paths agree, 25 of them the required ones. 11,594 fills and 11,521 reports in 35 databases: 11,507 hashes verify, 14 were altered by a test on
purpose, 0 are unexplained. **Five databases with earlier evidence were deleted and are lost; 12 of the 35 are recreated test data:**
[release candidate](release-candidate.md) section 8, also for the difference to 11,593 fills and 11,513 reports. Simulator versions: 1,493 users, 0 wrong,
805 portfolios mix versions after a new trade and say so.

Migration files on the merged code (31):

```
28c658663cf7  0001_foundation.sql
e3ac31c3946f  0002_identity.sql
73531f29ab3e  0003_reference_data.sql
8c28f12f29e6  0004_strategy_research_risk.sql
9e31da44fa50  0005_trading.sql
e383fdebfc76  0006_truncate_guards.sql
430d83506e2f  0007_least_privilege.sql
7d254120f706  0008_column_privileges_and_guards.sql
a2807ec84d1f  0009_revoke_public_schema_usage.sql
9a932ee1b6ec  0010_protect_apply_app_grants.sql
ffb5907d8469  0011_shared_rate_limit_slots.sql
56160a724b07  0012_signal_intelligence_paper_loop.sql
a8722416df2e  0013_multi_market_platform.sql
2911d89b4db6  0014_queue_limits_and_alert_delivery.sql
f0264b4ccbbd  0015_close_the_paper_loop.sql
a63fa25aab02  0016_scheduler_queue_claim_index.sql
7a271523bafd  0017_crypto_fundamental_event_foundation.sql
bc04b71854d2  0018_fundamental_event_ingestion_jobs.sql
c66e07d5c4ac  0019_public_official_fundamental_sources.sql
73b6432ce868  0020_fundamental_derived_display_rights.sql
83324887b649  0021_asset_alias_retirements.sql
78a2891097a4  0022_fundamental_event_studies.sql
3b95ae9196bc  0023_event_study_execution.sql
d2b5aefcbbc9  0024_crosswalk_retirement_and_event_snapshot.sql
0164bd1a6fb3  0025_vie_surge_fundamental_attribution.sql
ab9e9c6e6bdf  0026_forecast_research_evaluation.sql
100ab0c75e3c  0027_shared_exit_bids.sql
efc0e45345a8  0028_shared_entry_asks.sql
be7fc79834e1  0029_runtime_grants_crypto_fundamentals.sql
22d34d1bf9d4  0030_runtime_grants_shared_liquidity.sql
5a5c24cf9d77  0031_execution_integrity.sql
```

## 7. Performance

`history-bench.ts`, medians in ms, two alternating runs of 15 samples, `e766969` (old) against P (new). Not measured on M:

```
old1 e766969 15191 {'1000': [('/portfolio', 99.2, 124.8), ('/reports', 31.7, 40.9), ('/reports/export.csv', 145.7, 194.9)], '2500': [('/portfolio', 244.3, 295.1), ('/reports', 53.1, 63.1), ('/reports/export.csv', 352.8, 487.3)]}
new1 29523c7 15239 {'1000': [('/portfolio', 121.4, 138.1), ('/reports', 37.1, 46.1), ('/reports/export.csv', 162.2, 216.7)], '2500': [('/portfolio', 261.3, 323.3), ('/reports', 80.3, 91.4), ('/reports/export.csv', 389.3, 555.2)]}
old2 e766969 15191 {'1000': [('/portfolio', 84.7, 117.6), ('/reports', 28.4, 40.2), ('/reports/export.csv', 147, 179.3)], '2500': [('/portfolio', 220.6, 274.7), ('/reports', 51.3, 62.2), ('/reports/export.csv', 337.8, 474.4)]}
new2 29523c7 15239 {'1000': [('/portfolio', 108.7, 140.4), ('/reports', 39.6, 51.1), ('/reports/export.csv', 179.8, 223.6)], '2500': [('/portfolio', 263.7, 316), ('/reports', 76.8, 93.7), ('/reports/export.csv', 403.4, 542.5)]}
```

## 8. States of all lists, forecast scores, refused entries, 24 December

Four commits on `fix/pr10-migrations`, `f8ae91d` to `0adf246`. How it works: `docs/design/list-states.md`, `docs/fundamental-intelligence-build11.md` and `-build3.md` there.

| Subject | Before | Now |
| --- | --- | --- |
| `/signals`, `/watchlist`, alerts inbox | a failed request stood next to "nothing there" | loading, not available, empty, filled, partial, not refreshed: one at a time, from one component that `/discover` and `/fundamentals` use too |
| Shown entries when a request fails | no rule | written down: another filter clears them at once; a refresh that fails keeps and marks them; a further page that fails keeps them |
| Alerts | a failed "Mark read" said nothing; preferences that could not be loaded stayed at "Loading" | both say so; preferences have a retry |
| Forecast scores (Brier, log loss, calibration, skill, ROC AUC) | JavaScript numbers | decimals; the same method and the same version label; exact strings in addition |
| Entry that the database refuses | failed the whole scan at every retry; an observation could stay without its event | one transaction for each entry; the others are stored; the refused one is named and tried again by the next scan |
| Entry with links to coins | could never be stored, because of a field the next step does not know. No present source sends links | stored with its links, or not at all |

**A result that changes, and why it is a correction.** The review gate of forecast research asks for a Brier skill above 0. A model that only repeats the base rate
has exactly 0. With JavaScript numbers this came out as, for example, 2.2e-16, and such a model was marked `REVIEW_ELIGIBLE_NOT_RELEASED`; in a trial with ten base rates
seven were. It is now `CALIBRATION_NOT_ACCEPTABLE`. In 60 random data sets the status of the old and the new code was the same each time and no
metric differed by more than the rounding to 12 places. Stored runs are neither recalculated nor changed, and a repeated request answers with what was stored. No forecast
is released, and all outcomes are synthetic.

**What still fails a whole scan, on purpose:** connection, disk, shutdown, time limit, deadlock, missing permission or table, a lost lease, a source that was switched off, an
error nobody has classified, and a scan of which not one entry could be stored.

| Tests | Number |
| --- | ---: |
| `apps/web/e2e/list-states.spec.ts` | 29 |
| `fundamental-isolation.test.ts`, one more in `fundamental-events.test.ts` | 26 + 1 |
| `forecast-research-decimal.test.ts`, one more in `event-study.integration.test.ts` | 12 + 1 |

No earlier test was changed or removed.

**Faults, 173 on each of the exact commits F and M** (117 API, 56 pages): the 122 of sections 4 and 5, and 51 new ones: 21 refused entries, 15 scores, 15 lists. None was stopped by a
build or a migration. For 16 of the 122 the code they change has moved, so they were adapted to the present code; the intended defect is the same.

- One of the 122, "failure of the old filter stays" on `/discover`, is **not** noticed by the Discover tests any more. They start from a failed further page, and the new
  component does not show that failure for another filter, even with this fault. The identical change is in the new list as well, and there the new list tests catch it, on F and on M.
- Trial runs before the final commits: two of the 51 were not noticed. One test cut a text one character too early; a failed filter followed by one that is still loading was not tested. Both are corrected.
- Of the older lists only two files differ from `409a286`, `intel/fundamentalEvents.ts` and `intel/ops.ts`. Their faults were run again: three locks and one text comparison on F and M,
  4 of 4 caught on each; the four of the job queue on M, 4 of 4 caught. The older lists for trading, reports and shared offers were not repeated: no file they change differs.

**Not touched:** between `409a286` and M no file of `packages/`, migrations, trading, paper loop, settlement, ledger, portfolio, reports or the lock file differs, and neither does
`intel/jobs.ts`. The 12 changed product files are five of official events and forecast research and seven of the web lists.

**Limits:** a refresh of a list starts at its first page again, so further pages of the alerts inbox have to be loaded again after it (as before). `/trades` uses the
same request code but has its own display. No real feed was contacted.

## 9. Correction of the review's findings, 24 December

As of 24 December, on R `3bc9ea8` and M `c677e27`. What was repeated on the present commits: section 12.

| | Before | Now | Commit |
| --- | --- | --- | --- |
| **R1** | a trade settled by a market resolution had no closing time | the settlement writes it, in the same transaction and with the same time as the position; report, list, API and CSV show it. Repeats and corrected resolutions keep it | `3bc9ea8` |
| **R2** | a market the provider did not know ended the run | that market is skipped and named with its reason (not found, no answer, unusable answer) in the log and in the checkpoint; the others are resolved | `3bc9ea8` |
| **R3** | always the 200 oldest | a run starts behind the last market asked and goes round; the position is stored. Every eligible market is asked once within ⌈eligible ÷ 200⌉ runs | `3bc9ea8` |
| **R4** | a corrected title or day of an official entry became a second event | a new version of the same event, recognised by the source's own ID; earlier versions, their sources and all references stay | `15c2eca` |
| **R5** | first CI job stopped after 20 minutes | 40 minutes; nothing else in the workflow changed | `e9217ca` |

How it works: `docs/paper-loop.md` (R1–R3), `docs/fundamental-intelligence-build3.md`, "Corrections by the source" (R4). No migration was needed.

| Tests | Number | What they show |
| --- | ---: | --- |
| `apps/api/test/market-resolver.test.ts` | 13 | closing time in report, list, CSV and position; mixed batches with unknown, silent, unusable, open and resolved markets; outage and database error still fail the run; batches that go round over more markets than fit, equal closing times, repeated runs, no second settlement |
| `apps/api/test/event-corrections.test.ts` | 21 | each corrected field for the three official sources and one by one; versions, lineage and sources; an event that a study and an attribution already use; no other table changes, among them forecasts, orders, reports, settlements; repeats, late older states, going back, shared and ambiguous IDs, simultaneous scans |

No earlier test was changed or removed.

| Faults | On | Result |
| --- | --- | --- |
| R1–R3, 22 | R | 21 caught by a test; 1 without effect: the key of the resolution made different for each run changes nothing, because a second rule in the database code already refuses a second first result |
| The same | M | the same |
| R4, 25 | F | 25 caught. In the first run 5 were not noticed and 1 did not fit the code: two tests were made sharper, one was added, and the 6 faults repeated |
| The same | M | 25 of 25 caught |
| Older ones in `resolution.ts`, `marketSettlement.ts`, `processing.ts` (Build 6 list) | R | 15 of 15 caught |
| Older ones in the changed files of official events (lists of sections 4, 5, 8 and PR #10's) | M | 56 + 3 = 59 of 59 caught. Three were adapted to the moved code; the intended defect is the same |

**Limits**

- **Corrected outcomes need a policy.** An official source decides no market here, so a correction resolves, reopens or corrects nothing: no market, forecast score or settlement. Corrections of a
  *market resolution* keep their own chain and operator step. Whether an official correction should ever start one is the owner's decision.
- Trades settled before R1 keep their empty closing time; nothing is filled in afterwards. No hosted database exists, so this concerns only local test data.
- R2: the rule that five markets in a row without an answer are an outage is **replaced**: section 12.
- R4: a source that gives the corrected entry a new ID starts a new event. Events already split are not merged. A study of a corrected version needs its own evidenced link to the coin. The
  attribution of a surge looks at the newest version and is therefore cautious after a correction.
- Everything was tested with synthetic markets and stored examples of the feeds. No real source was contacted.

## 10. Time of the first CI job

An estimate, not a hosted result. The job runs the API suite four times; GitHub needed 1.353 times as long as this machine for PR #9, and 121 s for everything else. Each suite was timed
on 27 December with no other test running:

| Commit | API tests | One suite, here | Job, estimated | On 24 December | Limit in its workflow |
| --- | ---: | ---: | ---: | ---: | ---: |
| R | 309 | 62 s | about 8 min | about 7 min | 20 min |
| N, `main` after step B | 524 | 171, 181, 204 s | 17 to 20 min | 19 to 24 min | 40 min |
| **M** | 725 | 216, 230, 258 s | **22 to 25 min** | 25 to 26 min | **40 min** |

- **40 minutes are still enough by this estimate**, with at least a third to spare: also with the slowest suite of both days (266 s) the job takes 26 minutes. The 20 minutes of before would not be
  enough for M. No reason to change the limit.
- The new tests cost little. The differences to 24 December are within the variation of this machine, which was 14 to 30 % for the same commit.
- The scale comes from one hosted run, of PR #9. The first hosted run decides.
- The browser job keeps 25 minutes. The corrected tests take no longer; the estimate for M stays at about 18 minutes.

## 11. The failures of 24 December

Three tests failed now and then. No failure is hidden by a repetition; each log that still exists is in `failures/` of the package. **All three are corrected: section 12.** Two statements made here on
24 December were wrong:

- **`staging-gate.spec.ts`: "38 of 40 repetitions fail" was not the rate of the race.** The staging page allows 5 attempts in 15 minutes for each address, and each repetition uses up to two from
  the same address. 37 of the 38 failures on each commit show "Too many attempts": the repetition itself caused them. The one failure of the complete run, and 1 of the 40 on `4d73491`,
  are the race. Its rate, measured with a new server for every two repetitions, is in section 12.
- **`portfolio.spec.ts`: the page does not drop the request by moving on.** The cause is the end of the test (section 12).

One log is lost for good: the first of the two failures of `report-details.test.ts` (a script for the timing overwrote it). The second is kept.

## 12. Correction of the three tests and of the rule for outages, 27 December

### The three tests

| | `staging-gate.spec.ts` | `report-details.test.ts` | `portfolio.spec.ts` |
| --- | --- | --- | --- |
| Test | "a valid access session lets normal SYNODOS registration, sign-in and the app work" | "v1 and v2 reports together reconcile by portfolio, venue, market, strategy and version" | "results of an older simulator version are shown apart and said not to be comparable" |
| Corrected in | `490b73a` (R) | `8e0cbe3` (P) | `8e0cbe3` (P) |
| **Source of chance** | Next.js adds an empty element with the role `alert` to each page once the script of the page runs. The test asked for *the* alert; if both exist, that is ambiguous | Signals were taken in the order of their action IDs, which are random. 43 of the 116 actionable ones are on markets that the same file hands out and resolves; such a market refuses the trade, as it must | `/trades` asks `/api/reports` twice, for the list and for the choices of the filters. The last assertion needs only the list. If the test ends while its own handler still reads the second answer, closing the page takes that answer away |
| **Correction** | the alert **with the message** must be visible (the same lines as `9e9ac08` on P) | fixed order; markets of `nextMarket` are not used for signals (72 signals remain, 11 are needed); no signal left is an error, where before the last of the list was taken, whatever its strategy | after each test of the file: wait until the handlers are done. An error in a handler still fails the test |
| **Reproduced on the original** | 3 of 20 failed with the original message, 2 repetitions for each new server | with a resolved market first in the order: the same error, `MARKET_RESOLVED`, 1 of 1 | with the answer read when the page closes: the same error, 3 of 3, then 4 of 5 |
| **The same condition, corrected** | 0 of 20 failed, in turns with the original | 0 signals on resolved markets, 32 of 32 tests pass | 5 of 5 pass |
| Repeated alone | see above | 20 of 20 on P, 20 of 20 on M | 40 of 40 on P, 40 of 40 on N with the API inside the web server |
| In complete suites | 1 on R; the same lines on P, N and M: 1 each | P 4, N 7, M 7: all passed | P 1 + 1, N 1 + 1, M 1 + 1 (both modes): all passed |
| **Faults in the product** | 5 of 5 caught | 6 of 6 caught | 5 of 5 caught; a failing handler of the test is noticed too |

No assertion was removed, loosened or skipped; no retry and no longer time limit was added. The other two files with handlers of the same kind (`report-details.spec.ts`, `build3.spec.ts`) have
never failed that way and were left as they are.

Faults: the wrong key gives no message, a message that is no alert, or no reason; every key is accepted; the right key is refused · corrections of a settlement missing in the report or in the history;
fees not summed; a market or a version missing in the breakdown; old reports left out · no notice about old simulators at all, or not on `/trades`, or without its reason; old trades or mixed sums
not marked; a handler of the test that fails. In the first run of the last list one fault did not compile and one ran against the build of the fault before it; neither was counted, both were
repeated (`faults_pf_again.txt`).

### The rule for outages (R2)

> **Wrong, corrected on 29 December: section 13.** This rule did not recognise an outage of the application's own source. The text below is kept as it was written.

**Result: the threshold of five is not justified and was replaced.** It counted; but no number of silent markets says whether the market or the source is at fault. Shown on `3bc9ea8` with a source
that works (`r2-old-rule-false-outages.log`):

- five broken markets next to each other stopped the run, and the sixth, which had an answer, was not resolved in it;
- one broken market that was the only one left failed **every** run.

| | Old rule | New rule |
| --- | --- | --- |
| Outage if | 5 in a row silent, or nothing answered | the source does not answer a **control question** either: after each silent market it is asked for a market that no source has. "Not found" shows that it works |
| Broken markets, source works | false outage from the fifth on, or if it is the only one | never an outage, however many |
| Real outage | noticed after 5 markets, or at the end of a shorter list | noticed at the first market; the run fails and is retried as before |
| Cost | 5 time limits | 2 time limits in an outage; 1 further question for each silent market |
| Length of a run | not limited: 200 silent markets at 3 s are 10 minutes | ends after 5 minutes, when the next run is due, which goes on from there |

Unchanged: the retry starts behind the market where the run stopped; silent markets are named in the log and in the checkpoint; nothing is resolved without an answer.

`market-resolver.test.ts` now has 22 tests, 9 more: mixed batches, 12 silent markets in a row (with an error and with no answer at all), one silent market over several runs and its recovery, an outage
with several markets and with one, an outage in the middle of a batch and its recovery, a market that takes the source down each time, no market to ask, a run out of time, and the job of the queue. **One
earlier test was replaced:** "an outage is not hidden…" had fixed the number five; that an outage fails the run and that the retries go on behind it is still tested, now with a source that is really down.

Limits: a source that answers the control question but none of its own markets does not fail the run; the warning and the checkpoint then show all markets asked and none answered. A source that is down
only now and then can fail a run at one market and answer at the next. The control question relies on the source saying "not found" for an unknown market; one that is silent instead is treated as down.

### Faults and repetitions

| Faults | On | Result |
| --- | --- | --- |
| R1–R3 and the new rule, 29 | R | 28 of 29 caught, 1 without effect; the one without effect is the same as in section 9 |
| The same | M | 28 of 29 caught, 1 without effect |
| Older ones in `resolution.ts`, `marketSettlement.ts`, `processing.ts` | R | 15 of 15 caught |
| Older ones in the changed files of official events, `processing.ts` among them | M | 56 + 3 = 59 of 59 caught |

The run on M was stopped after 23 faults by the time limit of the tool that ran it; the other 6 were run afterwards on a clean copy (`*.stopped-by-time-limit.txt`, `faults_M_rest_*`).

`market-resolver.test.ts` alone: 20 of 20 on R, 20 of 20 on M.

## 13. Readiness audit, 29 and 30 December

### The rule for outages (R2) of 27 December did not work

Section 12 says that asking for a market that does not exist shows whether the source works. That was tested with a made-up source that answered as assumed. **The application's own source answers
that question itself, without asking the venue:** `CompositeMarketDataProvider` and `MockMarketDataProvider` throw "not found" for an ID they do not know before any request is made.

Shown on `490b73a` with that source and a venue that is completely down (refused, HTTP 503, silent): 3 of 3 runs ended as **success**, each after asking all markets, and the control question never reached
the venue (`r2_control_question_original.log`; its three failed tests are the demonstration). Nothing was resolved wrongly; the outage was only not noticed and not retried.

| Source | What it is | Can it say "not found" by itself? |
| --- | --- | --- |
| `mock`, `mock_alt` | in memory, synthetic | yes, always |
| `CompositeMarketDataProvider` | chooses the venue by the ID | yes, for an ID without a known venue |
| BLS, Fed, USGS | official events, another mechanism: each scan reads one complete feed. Every status except 2xx, a time limit of 15 s, a redirect, too much data or an unreadable feed is an error of the scan; an empty feed is noted as `EMPTY` | there is no question about a single market, so R2 does not concern them. All are off |

**There is no adapter for a real market source**, and the resolver refuses markets and sources that are not synthetic. So no test here can show that a real outage would be recognised.

### The rule now (`f729663`)

After a market without a usable answer, the source is asked again for **the last market of the same venue that it has already resolved**. Only the same kind of answer, final and about that same market, shows
that the source works. Everything else is an outage: the run for this venue stops, fails and is retried behind that market. Each venue has a run and a position of its own.

| Case | Behaviour | Tested |
| --- | --- | --- |
| Connection refused, time limit, 401, 403, 429, 503, maintenance as an error | outage, first silent market | simulated, through the application's own source |
| After a silent market, the source says "not found" or "open" for one it has resolved before (new ID format, wrong access, partial outage) | outage | simulated |
| Answer without content, about another market, with an unknown status, or resolved without a winner | never recorded; treated as no answer, `INVALID_ANSWER` | simulated |
| One or many broken markets, source works | skipped, named in the log and in the checkpoint, the others are resolved | simulated |
| One venue down, another works | only the first one fails | simulated |
| No market of this venue was ever resolved by the source | nothing to compare with: treated as an outage, the run fails, later runs go on behind the market | simulated |
| Market is unknown to the source (404) and the source works | skipped with a warning, no further question | simulated |

**Not proven, and possible with a real source:**

- An answer from a cache, at the provider or on the way, can look like a working source during an outage. Kalshi documents that its answer for one market "is cached for a short time".
- "Not found" can mean "not here": Kalshi defines it as not existing on the part of the exchange that was reached. If a venue answers "not found" for all its open markets, only a warning is written.
- Polymarket slows down requests above its limit instead of refusing them; that looks like a time limit, and so like an outage. The run then stops at once, which lowers the load.
- The question costs one request for each silent market; none if all answer, and one in an outage. The run does not read `Retry-After`; the next attempt follows the queue's own delays.
- If the reference market itself is broken, every run with a silent market fails. That is noise, not a wrong result; the other markets still get their turn.

A real adapter must therefore meet the contract now written at `getResolution` in `packages/venues/src/provider.ts` (never from a cache; a refusal or maintenance is an error, not "not found") and prove it with recorded
answers of that provider. It needs its own decision (ADR) anyway.

### No market is lost, starved or settled twice

| Guarantee | Through | Evidence |
| --- | --- | --- |
| Not lost | the list of markets to ask is read anew in each run: closed and without a result. The position only says where to begin | runs cut off at any point (39 tests of `market-resolver.test.ts`) |
| Not starved | the run continues behind the last market asked and goes round. With complete runs of 200 markets, each market of a venue is asked after at most ⌈eligible ÷ 200⌉ runs. Runs that stop after 5 minutes ask at least 50 (two time limits of 3 s for each) | the order of every request is compared, also with runs cut off |
| Not resolved twice | one lock for each market, one fixed key for the first result, and only markets without a result are read | 24 real worker processes, stopped with SIGKILL at random moments, 60 markets: 30 with an answer, each recorded once with one settlement job (`sigkill.log`) |

The first version of the cut-off test counted turns, with a bound that depended on the speed of the machine; it failed in the complete suites on `1c522a4`. It now checks the order itself. An older test had a made-up source
that did not name the market in its answer; the new rule refuses such an answer, so the test's source now names it. Both logs are in `failures/`.

### R1, R3 and R4 again

- **R1:** report, list, CSV and position give the same closing time for won, lost, void and disputed markets; repeats and corrections keep it.
- **R3:** above.
- **R4, existing references:** orders, forecasts, reports, settlements and the ledger do not refer to official events at all, so a correction cannot change them. Event studies and links to coins do, by event **and version**;
  they keep theirs. A test corrects an event that is already referenced and compares everything before and after. Title, date, place, category, size, withdrawal, late, older and simultaneous corrections each have a test.
- **R4, limits:** a changed ID is a new event; the old one stays as it is, nothing is rewritten. An entry that disappears from the feed is **not** noted as withdrawn: the feeds only hold recent entries, so absence has no clear meaning.

### Reliability of the browser tests

- **`report-details.spec.ts` and `build3.spec.ts`: no change needed.** The question was whether a handler can still be running when its test ends, as in the portfolio test. Four tests replace answers in a way that could run late. A copy of them counted requests and running handlers, 10 times each as it is and 10 times with each handler slowed by 1.5 s: 80 of 80 passed, exactly one request each, **no handler still running at the end**. The portfolio test failed because its page repeated the request; these pages do not, within the time of the test.
- **Staging test:** the limit is 5 attempts for each client and 20 for all, in 15 minutes. One complete run uses about 12 of the 20, and every start begins with a new database; it cannot exhaust itself.
  Repeating it many times on one server would. It was therefore repeated in 6 separate starts, twice each. 12 of 12 passed; the last start had used 2 places.
- **CI repeats a failed browser test once** (`retries: 1`). Local runs do not. A hosted run counts only with 0 "flaky".

### Faults and repetitions of this audit

| Faults | On | Result |
| --- | --- | --- |
| The resolver, 41 | R | 40 of 41 caught, 1 without effect |
| The same | M | 40 of 41 caught, 1 without effect |
| Older ones in `resolution.ts`, `marketSettlement.ts`, `processing.ts` | R | 15 of 15 |
| The three corrected tests | R (staging), P (report, portfolio) | 5 of 5; 6 of 6 and 6 of 6 |

The fault without effect is the one of section 9: a different key for each run changes nothing, because only markets without a result are read and a second first result is refused. In a first round (`faults_R_*`) a second fault was not noticed: a result entered by an operator could have served as the reference. A test was added, and the complete list was repeated on the final commits (`faults_R_final`, `faults_M_final`). The proof with SIGKILL ran before that test was added; the resolver itself did not change after it.

Repeated without a failure: `market-resolver.test.ts` 20 of 20 on R and on M, `report-details.test.ts` 10 of 10 on M, the portfolio browser test 20 of 20 on M.
