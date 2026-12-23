# Release candidate: evidence manifest

23 December 2026, after the final audit. It replaces the manifest in the first archive. **Local checks only; hosted CI has not run** (GitHub billing).
All data is synthetic. Release order and gates: [release candidate](release-candidate.md).

| | Commit | Tree |
| --- | --- | --- |
| **P** `feat/portfolio-breakdown` | `29523c7e31ef7bdde29f94300602323e3ee7eb7d` | `cd79ca65a564e758356ad42cc1b4e48e443b6284` |
| **F** `fix/pr10-migrations` | `07ee3ab204dee3e338c4550ab036cde11715aad6` | `feffbd7481386512b67ad11dac35d5d90eb8aaa4` |
| **M** merged candidate | `1acb029864100801d23d64eb45124cc6cb762dad` | `ca94f2cbc9a279dfd77e9a8f7c5eb06df0a99ee5` |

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
```

## 1. Checks

Exit code 0 and no failed or skipped test, unless the table says otherwise. "Log" is under `evidence/local-checks/` in the complete archive. The commit
of each run was printed by the command that ran it.

| Check | Command | P | F | M | Log |
| --- | --- | --- | --- | --- | --- |
| Format, lint, types, build | `pnpm format:check`, `lint`, `typecheck`, `build` | pass | pass | pass | `{p,f,r}/` |
| Unit | `pnpm test:unit` | 325 + 15 = 340 | 181 + 14 = 195 | 325 + 15 = 340 | `{p,f,r}/unit.log` |
| Scripts | `pnpm test:scripts` | 26 | 26 | 26 | `{p,f,r}/scripts.log` |
| API, restricted role | `vitest run`, P and M in two parts (`--shard`) | 279 + 223 = 502 | 331 | 297 + 268 = 565 | `*_api*.log` |
| Neon-like and Supabase-like owner | `emurun.sh` | 502 / 502 | 331 / 331 | 565 / 565 | `emu_*/` |
| Transaction pooler | `scripts/db/pooler-transaction-test.sh` | not run | 331 | 565 | `pooler.log`, `f_pooler.log` |
| Access rights | `verify-lockdown.sql`, `verify-runtime-negative.sql` | PASS | PASS | PASS | `access_*` |
| Browser | `playwright test` | 91 | 79 (note 1) | 91 | `*_e2e.json` |
| Browser, API inside the web server | the same, `E2E_API_MODE=embedded` | not run | not run | 78, 1 not applicable | `r_emb.json` |
| Browser, staging configuration | `playwright.embedded-staging.config.ts` | not run | not run | 9 | `r_stg.txt` |
| API and two workers, 5 starting schemas | `comb5.sh` | not run | not run | 5 of 5 | `processes.txt` |
| Migration paths, both merge orders | `verify-merge-orders.ts` | 80 of 80 (P with F, files taken from Git) | | | `merge-orders.txt` |
| Simulator versions on old data | `attribution.mts` | not run | not run | 0 wrong | `attribution_*.txt` |
| Dependencies, high or critical | `pnpm audit --audit-level high` | exit 0 | **exit 1**: 1 critical, 2 high | exit 0 | `audit/audit-*` |
| Dependencies, production only | the same with `--prod` | exit 0 | exit 0 | exit 0 | `audit/audit-*` |
| Secrets, files of the commit | `gitleaks dir` 8.24.2 | exit 0 | exit 0 | exit 0 | `audit/gitleaks-tree-*` |
| Secrets, history of all of them | `gitleaks detect`, and again for merges | exit 0 for 238 commits | | | `audit/gitleaks-*` |

Notes:

1. F has older browser tests that depend on the time of day. It was run with the test files of PR #11 in place of its own, so its working tree was not
   clean in that run. All other runs had clean trees.
2. In the emulation logs, one line "OVERALL: FAIL" per provider is intended: a counter-test that has to fail.
3. The first manifest said that Gitleaks was not installed and that every run had a clean tree. The first is no longer true; the second was wrong for note 1.
4. The run of all phone widths opened 93 views on P, with manual, Probability and Scalp reports. On M no Scalp signal could be traded at that minute, so
   the Scalp report was not opened at phone width there; the files of that page are the same as on P. M also opened PR #10's new page `/fundamentals`.

## 2. Deliberate faults

| List | Commit | Result |
| --- | --- | --- |
| Build 6 | P | 52 of 52 caught by a test |
| Portfolio, reports, shared offers, stops, Scalp, integrity, repeated requests | P | 200 of 200 caught by a test |
| Page layout | P | 2 of 2 caught by a test |
| PR #10 corrections | F | 5 of 6 caught by a test; the sixth (0025 as pushed) stops the migration with `syntax error at or near ")"`, before any test starts |
| **Added by the audit** (section 3) | M | 14 faults: 11 caught by a test, **2 not noticed**; 0025 as pushed stops the migration again |

Together 254 + 6. Seven entries of the older lists are left out, because the same fault is in another list. Names and catching tests: `faults_*.txt`.

## 3. Is the merged code itself tested?

The fault lists ran on the two branches, not on M. In M, 545 of 550 files equal the file of one branch. Five equal neither: `README.md`,
`apps/api/src/app.ts`, `intel/jobs.ts`, `intel/processing.ts` and `apps/api/test/env.ts`. In the three source files the merge only adds PR #10's
lines. The faults in these files, those of PR #10 and five new ones were therefore run on M:

| Faults on M | Result |
| --- | --- |
| `jobs.ts`, `processing.ts` of Build 6 (J1, J2, J3) | 3 of 3 caught |
| PR #10's list | 5 of 5 caught; 0025 stops the migration |
| Routes for fundamental data and for event studies not registered; ingestion job without priority | 3 of 3 caught |
| Ingestion job not registered for processing (`processing.ts`) | **not noticed** by all 565 API tests |
| API gives no official sources to processing (`app.ts`) | **not noticed** by all 565 API tests |

## 4. Gaps in PR #10's tests

**The wiring of the job `INGEST_FUNDAMENTAL_EVENTS`**

- **It works on M.** The API and a real worker process know the job and all three official sources. They refuse each source because its rights are not
  enabled, as they should, and call an invented source unknown (`ingestion-wiring-probe.txt`). No request left the machine.
- **No test protects it.** If one of the two lines is lost, for instance in a later merge conflict, every test stays green and no fundamental event
  arrives. The gap is PR #10's own: `07ee3ab` alone does not notice either fault (331 tests).
- It touches no order, price, ledger or report. A test belongs in PR #10 before step C; none was added here, because that would change the audited commits.

**The page `/fundamentals`** is opened by the test of all phone widths only. No browser test uses it, and it is not in the list of the accessibility test.

The full lists were not repeated on M. For the other files the evidence is: same file as on the branch where the fault was caught, and all tests green on M.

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
