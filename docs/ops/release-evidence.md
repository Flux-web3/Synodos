# Release candidate: evidence manifest

24 December 2026, after the [correction of the review's findings](owner-review.md). **This is the only valid list of evidence;** it replaces earlier manifests. A result counts
only for the commit in its column. All data is synthetic. Release order and gates: [release candidate](release-candidate.md).

| | Commit | Tree |
| --- | --- | --- |
| **R** PR #11 with its correction, `fix/pr11-resolution` | `3bc9ea837878cb40b8f59633d7eadb3f75acacc3` | `b009b79b3722ac77e32d0277cd3d71394d03c574` |
| **P** `feat/portfolio-breakdown` | `e9217ca1a1c23f3d460d0d429db189df40ecf4de` | `e25a4c6e82071c61d8e2303c29168e4dc875e873` |
| **F** `fix/pr10-migrations` | `15c2ecab45c1ebb6d7d39e6ad8dafe55311766af` | `1e98184c77b1db2b3751b70f6804cb5bd36414fd` |
| **N** R and P merged: `main` after step B | `a54ce1d897b061860f14fe4026cf9a9a15a347ec` | `3c4a2ee8ca6c6ed9e6eb74acb96e5d268c8ab800` |
| **M** merged candidate, `candidate/2026-12-24d` | `c677e27c0c8208b8c34046d1d066977b8b5a795a` | `58f1e74301f9a47ffa85ef524841d796bb504de5` |
| **M2** the other merge order | `a6eaec488f1a0ff3fa221c0cb2206076ea0d26b6` | the same as M |

Before the correction: R `4d73491` (still the head of PR #11 on GitHub), P `29523c7`, F `0adf246`, M `ec7758d`. What changed since: in R three source files of
market resolution, in P one line of the CI workflow, in F four source files of official events, in M exactly these together. No migration, no web page, no dependency.

## Evidence at a glance

Four kinds of evidence, never to be added together:

| Kind | State |
| --- | --- |
| **Product tests, local** | passed on R, P, F, N and M, but **three tests failed now and then**, all three through the test itself: section 11 |
| **Deliberate faults, local** (shows whether tests notice errors; says nothing about hosting) | 0 known unnoticed, 1 without effect (section 9) |
| **Hosted CI** | **none.** The jobs for `4d73491` and PR #10 ended with 0 steps (billing); no commit of the table above is on GitHub |
| **Hosted database, worker, deployment** | **none** |

**Fresh** = run on exactly these commits after the correction, 24 December. **Inherited** = from an earlier commit; the reason it still says something is given.

| Check (command: section 1) | R | P | F | N | M |
| --- | --- | --- | --- | --- | --- |
| Format, lint, types, build | pass | pass | pass | pass | pass |
| Unit | 195 | 340 | 195 | 340 | 340 |
| Scripts | 26 | 26 | 26 | 26 | 26 |
| API and worker, one suite, restricted role | 300 | 502 | 469 | 515 | 716 |
| The same, owner like Neon / like Supabase | 300 / 300 | 502 / 502 | 469 / 469 | 515 / 515 | 716 / 716 |
| The same, transaction pooler | 300 | 502 | 469 | 515 | 716 |
| Browser | 79 at the second run; first: 1 failed (section 11) | 91 | 132, with R's test files | 91 | 144 |
| Browser, API inside the web server | 66 + 1 n/a | 78 + 1 n/a | not run | 78 + 1 n/a at the second run; first: 1 failed | 131 + 1 n/a |
| Browser, staging configuration | 9 | 9 | not run | 9 | 9 |
| Migration paths, no data | — | 19 of 19 over P, F and M | | | |
| Dependency audit, all / production | pass / pass | pass / pass | **fails** (1 critical, 2 high; development only) / pass | as R and P | pass / pass |
| Secret scan, files; history of both candidates | no finding | no finding | no finding | in the history | no finding |
| Faults for R1–R4 (section 9) | 21 caught, 1 without effect | — | 25 caught | — | 46 caught, 1 without effect |
| Older faults in the changed files (section 9) | 15 caught | — | — | — | 59 caught |
| *All of the above: fresh. Below: inherited* | | | | | |
| Other older faults (section 2) | 37 of 52 | 254 of 254 | 173 + 4 of 4 older | — | the rest of 173 + 4 + 4 |
| Migration paths **with old data** | — | 80 of 80, **23 December only**, on the commits of that day; not repeated | | | |
| API and two workers on 5 starting schemas; simulator versions on old data | — | 23 December only, on `1acb029` | | | |
| Performance (section 7) | — | 23 December, `29523c7` | — | — | not measured |
| Hosted CI | not run | not run | not run | not run | not run |

- API and worker tests are one suite: some of its tests start real worker processes. They are not counted separately.
- The runs as other owner and through the pooler are the **same** tests in another environment, not further tests.
- M2 was not tested on its own: it has the same files as M (same tree).
- Inherited faults: the code they change is byte for byte the same as then. Inherited migration results: the 31 files are byte for byte the same. That is a reason, not a repetition.
- P on its own does **not** contain R1–R3; `main` gets them with PR #11, before P. N is that state.

**Still never run:** hosted CI on R, P, F, M; migrations, backup and restore on a hosted database; a real pooler of a provider; TLS to a provider; a deployed web server, worker and cron; client
address behind Vercel; any real feed; old data on the present commits; the timing of the CI jobs on GitHub (section 10 is an estimate).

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
```

## 1. Checks

All fresh. Exit code 0 and no failed or skipped test, unless the table or section 11 says otherwise. Logs: `results/` in `synodos-rc-correction.tar.gz`, named by the letter of the commit. The logs of
earlier commits stay in the earlier archives. The commit of each run was printed by the command that ran it (`stage*.txt`).

| Check | Command | R | P | F | N | M | Log |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Format, lint, types, build | `pnpm format:check`, `lint`, `typecheck`, `build` | pass | pass | pass | pass | pass | `*_lint.log` … |
| Unit | `pnpm test:unit` | 181 + 14 | 325 + 15 | 181 + 14 | 325 + 15 | 325 + 15 | `*_test_unit.log` |
| Scripts | `pnpm test:scripts` | 26 | 26 | 26 | 26 | 26 | `*_test_scripts.log` |
| API, restricted role | `vitest run`, in one piece | 300 | 502 | 469 | 515 | 716 | `*_api.log`, `api-M-timed.log` |
| Neon-like and Supabase-like owner | `emurun.sh` | 300 / 300 | 502 / 502 | 469 / 469 | 515 / 515 | 716 / 716 | `emu_*/` |
| Transaction pooler | `scripts/db/pooler-transaction-test.sh` | 300 | 502 | 469 | 515 | 716 | `pooler_*.log` |
| Access rights | `verify-lockdown.sql`, `verify-runtime-negative.sql`, inside the two emulations | PASS | PASS | PASS | PASS | PASS | `emu_*/` |
| Browser | `playwright test` | 78, 1 failed; again: 79 | 91 | 132 (note 1) | 91 | 144 | `*_e2e.json` |
| Browser, API inside the web server | the same, `E2E_API_MODE=embedded` | 66, 1 n/a | 78, 1 n/a | not run | 77, 1 failed, 1 n/a; again: 78, 1 n/a | 131, 1 n/a | `*_emb.json` |
| Browser, staging configuration | `playwright.embedded-staging.config.ts` | 9 | 9 | not run | 9 | 9 | `*_stg.txt` |
| Migration paths, both merge orders, no data | `verify-merge-orders.ts` | 19 of 19 over P, F and both together | | | | | `merge-orders.txt` |
| Dependencies, high or critical | `pnpm audit --audit-level high` | exit 0 | exit 0 | **exit 1**: 1 critical, 2 high | lock file of P | exit 0 | `audit_*` |
| Dependencies, production only | the same with `--prod` | exit 0 | exit 0 | exit 0 | lock file of P | exit 0 | `audit--prod_*` |
| Secrets, files of the commit | `gitleaks dir` 8.24.2 | exit 0 | exit 0 | exit 0 | in the history | exit 0 | `gl_tree_*` |
| Secrets, complete history of M and M2, and the merges | `gitleaks detect` | exit 0 | | | | | `gl_history_*`, `gl_merges.txt` |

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
- R2: five markets in a row without an answer count as an outage and fail the run, which then starts again behind them. The number five is a choice of this correction, not a requirement.
- R4: a source that gives the corrected entry a new ID starts a new event. Events already split are not merged. A study of a corrected version needs its own evidenced link to the coin. The
  attribution of a surge looks at the newest version and is therefore cautious after a correction.
- Everything was tested with synthetic markets and stored examples of the feeds. No real source was contacted.

## 10. Time of the first CI job

An estimate, not a hosted result. The job runs the API suite four times; GitHub needed 1.353 times as long as this machine for PR #9, and 121 s for everything else. Each suite was
timed three times on this machine with no other test running:

| Commit | API tests | One suite, here | Job, estimated | Limit in its workflow |
| --- | ---: | ---: | ---: | ---: |
| R | 300 | about 60 s, as before the correction (not timed again) | about 7 min | 20 min |
| N, `main` after step B | 515 | 189, 227, 248 s | 19 to 24 min | 40 min |
| **M** | 716 | 256, 266, 266 s | **25 to 26 min** | **40 min** |

- **40 minutes are enough by this estimate**, with about a third of the time to spare. The old 20 minutes were not enough for M and mostly not for N.
- The same suite varies by up to 30 % here, and the scale comes from one hosted run. The first hosted run decides.
- The browser job keeps 25 minutes. No page and no browser test changed; its estimate for M stays at about 18 minutes.

## 11. Failures in these runs

None is hidden by a repetition: each is listed, also where the second run passed. No test was changed for them.

| Failure | Cause | Consequence |
| --- | --- | --- |
| **Browser test "a valid access session lets normal SYNODOS registration…"** (`staging-gate.spec.ts`), once on R | **A race in the test, already in PR #11 on GitHub.** The page shows the right message; the test looks for "the" alert and finds a second, empty one that Next.js adds to every page. Repeated 40 times each: 38 failures on `4d73491`, 38 on R (37 of them this one, 1 the limit of sign-in attempts). In a complete run it mostly passes, because the first call is slower | **It can turn hosted CI of PR #11 red**; the one retry of CI is likely to fail too. The portfolio branch corrected the test in `9e9ac08` (it now looks for the alert with this text), so P, N and M are not affected. Decision needed: take this one test correction into PR #11 as well |
| **Browser test "results of an older simulator version…"** (`portfolio.spec.ts`), once on N with the API inside the web server | A race in the test, which is the same file on P, N and M: it rewrites an answer of the API while the page already asks for the next one ("Response has been disposed"). Not seen again in 40 repetitions; one of these failed for another reason, at the registration that comes first | can fail in CI now and then; its retry then passes. Not corrected |
| **API test "v1 and v2 reports together reconcile…"** (`report-details.test.ts`), twice on N in complete runs | **Chance in the test, the same file on P, N and M.** It takes two stored signals in the order of their random IDs and trades them. If one is on the market that an earlier test of the file has resolved, the API refuses the trade with `MARKET_RESOLVED`, as it must | 2 of 73 runs that contain it (43 complete suites on P, N and M, 30 of the file alone). The CI job runs it four times without retry, so **roughly one job in ten may be red by chance** on P, N and M. PR #11 does not have this file |

- The name of the test in the first of the two failures is an inference: the script for the timing overwrote that log. The time lost pointed to three files; further complete suites then
  gave the second failure, with its log, in one of the three. `history.test.ts` alone passed 7 of 7, `probability-stops.test.ts` 48 of 48.
- **Proposed, not done:** three small corrections of tests, none of which checks less: take `9e9ac08`'s change of `staging-gate.spec.ts` into PR #11; let `report-details.test.ts` choose signals on
  markets that are not resolved; let `portfolio.spec.ts` ignore a request that the page has dropped. They change the release commits, so they need approval and the affected runs again.
