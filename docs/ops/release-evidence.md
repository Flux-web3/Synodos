# Release candidate: evidence manifest

24 December 2026, after the tests for PR #10 were completed. It replaces the manifests of 23 December. F and M are new commits, and the checks below were
run again on them; P is unchanged, and its results are those of 23 December. **Local checks only; hosted CI has not run** (GitHub billing).
All data is synthetic. Release order and gates: [release candidate](release-candidate.md).

| | Commit | Tree |
| --- | --- | --- |
| **P** `feat/portfolio-breakdown` | `29523c7e31ef7bdde29f94300602323e3ee7eb7d` | `cd79ca65a564e758356ad42cc1b4e48e443b6284` |
| **F** `fix/pr10-migrations` | `8ff1445a098d71c9a95501fda619608de2bff797` | `c6890c8a214bd2f5a3d9e3fda2f907fb6bae4e52` |
| **M** merged candidate | `f7c733e5bc9621cc9c9efcb432cbdd0036671223` | `0f4285b583b7d4f6cb164fe570c17a74905db905` |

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
```

## 1. Checks

Exit code 0 and no failed or skipped test, unless the table says otherwise. "Log" is under `evidence/local-checks/` in the complete archive for P, and
under `results/` in `synodos-pr10-coverage.tar.gz` for F and M (`F_*`, `M_*`). The commit
of each run was printed by the command that ran it.

| Check | Command | P | F | M | Log |
| --- | --- | --- | --- | --- | --- |
| Format, lint, types, build | `pnpm format:check`, `lint`, `typecheck`, `build` | pass | pass | pass | `{p,f,r}/` |
| Unit | `pnpm test:unit` | 325 + 15 = 340 | 181 + 14 = 195 | 325 + 15 = 340 | `{p,f,r}/unit.log` |
| Scripts | `pnpm test:scripts` | 26 | 26 | 26 | `{p,f,r}/scripts.log` |
| API, restricted role | `vitest run`, P and M in two parts (`--shard`) | 279 + 223 = 502 | 355 | 309 + 280 = 589 | `*_api*.log` |
| Neon-like and Supabase-like owner | `emurun.sh` | 502 / 502 | 355 / 355 | 589 / 589 | `emu_*/` |
| Transaction pooler | `scripts/db/pooler-transaction-test.sh` | not run | 355 | 589 | `pooler.log`, `f_pooler.log` |
| Access rights | `verify-lockdown.sql`, `verify-runtime-negative.sql` | PASS | PASS | PASS | `access_*` |
| Browser | `playwright test` | 91 | 90 (note 1) | 102 | `*_e2e.json` |
| Browser, API inside the web server | the same, `E2E_API_MODE=embedded` | not run | not run | 89, 1 not applicable | `r_emb.json` |
| Browser, staging configuration | `playwright.embedded-staging.config.ts` | not run | not run | 9 | `r_stg.txt` |
| API and two workers, 5 starting schemas | `comb5.sh` | not run | not run | 5 of 5, on `1acb029` (note 5) | `processes.txt` |
| Migration paths, both merge orders | `verify-merge-orders.ts` | 19 of 19 without data on 24 December; 80 of 80 with data on 23 December (note 5) | | | `merge-orders.txt` |
| Simulator versions on old data | `attribution.mts` | not run | not run | 0 wrong, on `1acb029` (note 5) | `attribution_*.txt` |
| Dependencies, high or critical | `pnpm audit --audit-level high` | exit 0 | **exit 1**: 1 critical, 2 high | exit 0 | `audit/audit-*` |
| Dependencies, production only | the same with `--prod` | exit 0 | exit 0 | exit 0 | `audit/audit-*` |
| Secrets, files of the commit | `gitleaks dir` 8.24.2 | exit 0 | exit 0 | exit 0 | `audit/gitleaks-tree-*` |
| Secrets, history of all of them | `gitleaks detect`, and again for merges | exit 0 for 238 commits on 23 December; exit 0 again for the new commits and the history of the new M | | | `audit/gitleaks-*` |

Notes:

1. F has older browser tests that depend on the time of day. It was run with the test files of PR #11 in place of its own and
   its new `fundamentals.spec.ts` (79 + 11), so its working tree was not
   clean in that run. All other runs had clean trees.
2. In the emulation logs, one line "OVERALL: FAIL" per provider is intended: a counter-test that has to fail.
3. The first manifest said that Gitleaks was not installed and that every run had a clean tree. The first is no longer true; the second was wrong for note 1.
4. The run of all phone widths opened 93 views on P, with manual, Probability and Scalp reports. On M no Scalp signal could be traded at that minute, so
   the Scalp report was not opened at phone width there; the files of that page are the same as on P. M also opened PR #10's new page `/fundamentals`.
5. Not repeated on 24 December: the 31 migration files are byte for byte those of `1acb029`, and the three commits change no trading, report or
   portfolio code.

## 2. Deliberate faults

| List | Commit | Result |
| --- | --- | --- |
| Build 6 | P | 52 of 52 caught by a test |
| Portfolio, reports, shared offers, stops, Scalp, integrity, repeated requests | P | 200 of 200 caught by a test |
| Page layout | P | 2 of 2 caught by a test |
| PR #10 corrections | F | 5 of 6 caught by a test; the sixth (0025 as pushed) stops the migration with `syntax error at or near ")"`, before any test starts |
| Added by the audit (section 3) | `1acb029` | 14 faults: 11 caught by a test, 2 not noticed **then**; 0025 as pushed stops the migration again |
| **New, 24 December** (section 4) | F | 58 of 58 caught by a test, both earlier misses among them |
| **The same list** | M | 58 of 58 caught by a test |

| Outcome, each fault counted once per commit it ran on | Caught by a test | Stopped by the migration | Not noticed |
| --- | ---: | ---: | ---: |
| Lists of 22 and 23 December (254 + 6) | 259 | 1 | 0 |
| Audit, 23 December | 11 | 1 | 2, both caught since 24 December |
| New list, F and M | 116 | 0 | 0 |
| **Today** | | | **0 known** |

"Stopped by the migration" is not a catch by a test. The older lists were not repeated on the new commits; none of their faults is in a file that
the three commits change.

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

**Still open, not changed here:**

- A source that is down longer than about 75 seconds uses up its five attempts. Its job is then dead, which operators see, and it is **not scanned
  again until an operator restarts it**.
- A single entry of a Federal Reserve or BLS feed that cannot be read is left out without a message, as long as others can be read.
- Event studies calculate with JavaScript numbers. They are research statistics and touch no order, price or ledger, but the repository rule asks for decimals.
- `/discover` has the same misleading "nothing available" next to an error. It is not part of PR #10.
- No real feed was contacted.

## 5. Migrations and old data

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

## 6. Performance

`history-bench.ts`, medians in ms, two alternating runs of 15 samples, `e766969` (old) against P (new). Not measured on M:

```
old1 e766969 15191 {'1000': [('/portfolio', 99.2, 124.8), ('/reports', 31.7, 40.9), ('/reports/export.csv', 145.7, 194.9)], '2500': [('/portfolio', 244.3, 295.1), ('/reports', 53.1, 63.1), ('/reports/export.csv', 352.8, 487.3)]}
new1 29523c7 15239 {'1000': [('/portfolio', 121.4, 138.1), ('/reports', 37.1, 46.1), ('/reports/export.csv', 162.2, 216.7)], '2500': [('/portfolio', 261.3, 323.3), ('/reports', 80.3, 91.4), ('/reports/export.csv', 389.3, 555.2)]}
old2 e766969 15191 {'1000': [('/portfolio', 84.7, 117.6), ('/reports', 28.4, 40.2), ('/reports/export.csv', 147, 179.3)], '2500': [('/portfolio', 220.6, 274.7), ('/reports', 51.3, 62.2), ('/reports/export.csv', 337.8, 474.4)]}
new2 29523c7 15239 {'1000': [('/portfolio', 108.7, 140.4), ('/reports', 39.6, 51.1), ('/reports/export.csv', 179.8, 223.6)], '2500': [('/portfolio', 263.7, 316), ('/reports', 76.8, 93.7), ('/reports/export.csv', 403.4, 542.5)]}
```
