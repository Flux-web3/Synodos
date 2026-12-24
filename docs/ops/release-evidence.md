# Release candidate: evidence manifest

24 December 2026, with the results of the [final review](owner-review.md). **This is the only valid list of evidence;** it replaces earlier manifests. A result counts
only for the commit in its column. All data is synthetic. Release order and gates: [release candidate](release-candidate.md).

| | Commit | Tree |
| --- | --- | --- |
| **R** PR #11 | `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef` | `f1497c3369ba998080347cb817494f44d7b63cd2` |
| **P** `feat/portfolio-breakdown` | `29523c7e31ef7bdde29f94300602323e3ee7eb7d` | `cd79ca65a564e758356ad42cc1b4e48e443b6284` |
| **F** `fix/pr10-migrations` | `0adf2468f9adc7acc5733b5ec583fd9abd743a3e` | `430e47a258d88b708580627b89c9e6acc7510d6f` |
| **M** merged candidate | `ec7758daba4198ad2fda682c7be11323f6e0ab2d` | `151a149f5d82df53dfd205ae93dfaf030d8bbaea` |
| **M2** the other merge order | `8156b0200e509112fec95d5dc8dd49a721e5dd60` | the same as M |

## Evidence at a glance

Four kinds of evidence, never to be added together:

| Kind | State |
| --- | --- |
| **Product tests, local** | passed on R, P, F, M, with the exceptions named below |
| **Deliberate faults, local** (shows whether tests notice errors; says nothing about hosting) | 0 known unnoticed |
| **Hosted CI** | **none.** The jobs for R and PR #10 ended with 0 steps (billing); P, F and M are not on GitHub |
| **Hosted database, worker, deployment** | **none** |

| Check (command: section 1) | R | P | F | M |
| --- | --- | --- | --- | --- |
| Date of the runs | 22 Dec | 23 Dec, † 24 Dec | 24 Dec | 24 Dec |
| Format, lint, types, build | pass | pass | pass | pass |
| Unit | 195 | 340 | 195 | 340 |
| Scripts | 26 | 26 | 26 | 26 |
| API and worker, one suite, restricted role | 287 (again †) | 502 (again †) | 448 | 682 (again †) |
| The same, owner like Neon / like Supabase | 287 / 287 | 502 / 502 | 448 / 448 | 682 / 682 |
| The same, transaction pooler | 287 | 502 † | 448 | 682 |
| Browser | 79 | 91 | 132, with R's test files | 144 |
| Browser, API inside the web server | 66 + 1 n/a | 78 + 1 n/a † | not run | 131 + 1 n/a |
| Browser, staging configuration | 9 | 9 † | not run | 9 |
| Faults noticed by a test | 52 of 52 | 254 of 254 | 173 of 173, + 4 of 4 older | 173 of 173, + 4 of 4 older, + 4 of 4 of the job queue |
| Migration paths **today**, exact commits, no data | — | 19 of 19 over P, F and M, 24 Dec | | |
| Migration paths **with old data** | — | 80 of 80, **23 Dec only**, on the commits of that day; not repeated | | |
| Dependency audit, all / production | pass / pass | pass / pass | **fails** (1 critical, 2 high; development only) / pass | pass / pass |
| Secret scan, history and files | no finding | no finding | no finding | no finding |
| Hosted CI | blocked, 0 steps | not run | not run | not run |

- † run again or for the first time during the final review of 24 December. "Again" gave the same number.
- API and worker tests are one suite: some of its tests start real worker processes. They are not counted separately.
- The runs as other owner and through the pooler are the **same** tests in another environment, not further tests.
- Of the 173 faults, 172 are caught by the tests of their own list and one by another list's (section 8). The six faults of 23 December on F: 5 by a test, 1 stops the migration (section 2).
- R: [handover](build6-release-handover.md) section 1.

**Still never run:** hosted CI on R, P, F, M; migrations, backup and restore on a hosted database; a real pooler of a provider; TLS to a provider; a deployed web server, worker and cron; client
address behind Vercel; any real feed; old data on the present commits; the timing of the CI jobs on GitHub ([R5](owner-review.md): the first job probably exceeds its limit on M, and is
at the limit on P).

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
```

## 1. Checks

Exit code 0 and no failed or skipped test, unless the table says otherwise. "Log" is under `evidence/local-checks/` in the complete archive for P, and
under `results/` in `synodos-cross-page.tar.gz` for F and M (`F_*`, `M_*`, `*_F`, `*_M`). The runs of P on 24 December are in `synodos-owner-review.tar.gz`. The commit
of each run was printed by the command that ran it.

| Check | Command | P | F | M | Log |
| --- | --- | --- | --- | --- | --- |
| Format, lint, types, build | `pnpm format:check`, `lint`, `typecheck`, `build` | pass | pass | pass | `{p,f,r}/` |
| Unit | `pnpm test:unit` | 325 + 15 = 340 | 181 + 14 = 195 | 325 + 15 = 340 | `{p,f,r}/unit.log` |
| Scripts | `pnpm test:scripts` | 26 | 26 | 26 | `{p,f,r}/scripts.log` |
| API, restricted role | `vitest run`, P and M in two parts (`--shard`) | 279 + 223 = 502 | 448 | 357 + 325 = 682 | `*_api*.log` |
| Neon-like and Supabase-like owner | `emurun.sh` | 502 / 502 | 448 / 448 | 682 / 682 | `emu_*/` |
| Transaction pooler | `scripts/db/pooler-transaction-test.sh` | 502 (24 Dec) | 448 | 682 | `pooler_*.log` |
| Access rights | `verify-lockdown.sql`, `verify-runtime-negative.sql` | PASS | PASS | PASS | `access_*` |
| Browser | `playwright test` | 91 | 132 (note 1) | 144 | `*_e2e.json` |
| Browser, API inside the web server | the same, `E2E_API_MODE=embedded` | 78, 1 not applicable (24 Dec) | not run | 131, 1 not applicable | `r_emb.json` |
| Browser, staging configuration | `playwright.embedded-staging.config.ts` | 9 (24 Dec) | not run | 9 | `r_stg.txt` |
| API and two workers, 5 starting schemas | `comb5.sh` | not run | not run | 5 of 5, on `1acb029` (note 5) | `processes.txt` |
| Migration paths, both merge orders | `verify-merge-orders.ts` | 19 of 19 **without data**, repeated for these commits; 80 of 80 with data on 23 December only, **not repeated** (note 5) | | | `merge-orders.txt` |
| Simulator versions on old data | `attribution.mts` | not run | not run | 0 wrong, on `1acb029` (note 5) | `attribution_*.txt` |
| Dependencies, high or critical | `pnpm audit --audit-level high` | exit 0 | **exit 1**: 1 critical, 2 high | exit 0 | `audit/audit-*` |
| Dependencies, production only | the same with `--prod` | exit 0 | exit 0 | exit 0 | `audit/audit-*` |
| Secrets, files of the commit | `gitleaks dir` 8.24.2 | exit 0 | exit 0 | exit 0 | `audit/gitleaks-tree-*` |
| Secrets, history of all of them | `gitleaks detect`, and again for merges | exit 0 for 238 commits on 23 December; exit 0 again for the new commits and the history of the new M | | | `audit/gitleaks-*` |

Notes:

1. F has older browser tests that depend on the time of day. It was run with the test files of PR #11 in place of its own and
   its new `fundamentals.spec.ts`, `discover.spec.ts` and `list-states.spec.ts` (79 + 11 + 13 + 29), so its working tree was not
   clean in that run. All other runs had clean trees.
2. In the emulation logs, one line "OVERALL: FAIL" per provider is intended: a counter-test that has to fail.
3. The first manifest said that Gitleaks was not installed and that every run had a clean tree. The first is no longer true; the second was wrong for note 1.
4. The run of all phone widths opened 93 views on P, with manual, Probability and Scalp reports. On M no Scalp signal could be traded at that minute, so
   the Scalp report was not opened at phone width there; the files of that page are the same as on P. M also opened PR #10's new page `/fundamentals`.
5. Not repeated on 24 December: the 31 migration files are byte for byte those of `1acb029`, and the commits since then change no trading, report or
   portfolio code. This is a reason, not a repetition: old data was not migrated again.

## 2. Deliberate faults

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
