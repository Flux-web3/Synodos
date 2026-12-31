# Verification

**31 December 2026, times in UTC.** Local results on new, empty PostgreSQL 16 servers. **They are not hosted CI.** Logs: `evidence/logs/gates3` in the archive.

## 1. Final commits

| Name below | Branch | Commit |
| --- | --- | --- |
| Candidate | `candidate/2026-12-31e` | `b328fe427f634c643a7e2672e2f51eac8b36a950` |
| PR #11 | `fix/settlement-and-test-safety` | `54caecea56d37ed709dd78c6ab94f3a7425ecbc4` |
| Portfolio | `integration/portfolio-2026-12-31` | `b5be01fef47f97422ae8ac1a44ba0b964c93e118` |

Each script recorded the commit it ran on. The handover branch adds only documents and one comment and check in `scripts/release/build-candidate.sh`; the format check ran on it.

| Gate | Command | Candidate | PR #11 | Portfolio |
| --- | --- | --- | --- | --- |
| Format | `pnpm format:check` | PASS<br>18:44–18:44, code 0 | PASS<br>18:51–18:51, code 0 | PASS<br>18:51–18:51, code 0 |
| Lint | `pnpm lint` | PASS<br>18:44–18:44, code 0 | PASS<br>18:51–18:52, code 0 | PASS<br>18:51–18:52, code 0 |
| Types | `pnpm typecheck` | PASS<br>18:44–18:44, code 0 | PASS<br>18:52–18:52, code 0 | PASS<br>18:52–18:52, code 0 |
| Build | `pnpm build` | PASS<br>18:44–18:45, code 0 | PASS<br>18:52–18:52, code 0 | PASS<br>18:52–18:52, code 0 |
| Unit | `pnpm test:unit` | PASS, 359 passed, 0 failed<br>18:45–18:45, code 0 | PASS, 214 passed, 0 failed<br>18:52–18:52, code 0 | PASS, 359 passed, 0 failed<br>18:52–18:52, code 0 |
| Scripts | `pnpm test:scripts` | PASS, 26 passed, 0 failed<br>18:45–18:45, code 0 | PASS, 26 passed, 0 failed<br>18:52–18:52, code 0 | PASS, 26 passed, 0 failed<br>18:52–18:52, code 0 |
| Dependency audit | `pnpm audit` | PASS<br>18:45–18:45, code 0 | PASS<br>18:52–18:52, code 0 | PASS<br>18:52–18:52, code 0 |
| API and database | `pnpm test:integration` | PASS, 786 passed, 0 failed (three parts: 294+251+241)<br>18:45–18:47, code 0 | PASS, 370 passed, 0 failed<br>18:52–18:53, code 0 | PASS, 585 passed, 0 failed<br>18:52–18:55, code 0 |
| Neon emulation | `provider-emulation-test.sh` | PASS, 786 passed, 0 failed<br>18:47–18:51, code 0 | PASS, 370 passed, 0 failed<br>18:55–18:56, code 0 | PASS, 585 passed, 0 failed<br>18:56–19:00, code 0 |
| Supabase emulation | `provider-emulation-test.sh` | PASS, 786 passed, 0 failed<br>18:47–18:51, code 0 | PASS, 370 passed, 0 failed<br>18:55–18:56, code 0 | PASS, 585 passed, 0 failed<br>18:56–19:00, code 0 |
| PgBouncer | `pooler-transaction-test.sh` | PASS, 786 passed, 0 failed<br>18:47–18:51, code 0 | PASS, 370 passed, 0 failed<br>18:55–18:56, code 0 | PASS, 585 passed, 0 failed<br>18:56–19:00, code 0 |
| Browser, separate API | `pnpm test:e2e` | PASS, 144 passed, 0 failed, 0 skipped, 0 flaky<br>19:03–19:08, code 0 | PASS, 79 passed, 0 failed, 0 skipped, 0 flaky<br>19:13–19:15, code 0 | PASS, 91 passed, 0 failed, 0 skipped, 0 flaky<br>19:17–19:20, code 0 |
| Browser, API in the web process | `E2E_API_MODE=embedded pnpm test:e2e` | PASS, 131 passed, 0 failed, 1 skipped, 0 flaky<br>19:08–19:13, code 0 | PASS, 66 passed, 0 failed, 1 skipped, 0 flaky<br>19:15–19:17, code 0 | first run **FAIL**: 77 passed, 1 failed, 1 skipped<br>19:20–19:26, code 1<br>second run PASS: 78 passed, 0 failed, 1 skipped, 0 flaky<br>19:38–19:41, code 0; see section 3 |
| Browser, staging gate | `test:e2e:embedded-staging` | PASS, 9 passed, 0 failed, 0 skipped, 0 flaky<br>19:13–19:13, code 0 | PASS, 9 passed, 0 failed, 0 skipped, 0 flaky<br>19:17–19:17, code 0 | PASS, 9 passed, 0 failed, 0 skipped, 0 flaky<br>19:26–19:26, code 0 |
| Migrations twice, privileges, forbidden actions | `pnpm db:migrate`, `verify-lockdown.sql`, `verify-runtime-negative.sql` | PASS<br>18:51–18:51, code 0 | NOT RUN | NOT RUN |
| Kill switch: 12 planted faults | `mut.py` in the archive | PASS, 12 of 12 caught<br>19:00–19:03 | NOT RUN | NOT RUN |
| Kill switch, settlement, shared books, three more times | `vitest run` on six files | PASS, 3 × 116 passed<br>19:00–19:03, code 0 | NOT RUN | NOT RUN |

Skipped browser test: 1 on the candidate, "the API refuses direct calls that bypass the web proxy". With the API in the web process there is no separate address to call.

**NOT RUN:** `fix/pr10-migrations` alone on this day (it is in the candidate; last run earlier, see [release evidence](../ops/release-evidence.md)); load tests; migrations with old data; Safari, Firefox, screen readers; any real provider.

## 2. Hosted CI

| Job, run 51174045903, attempt 3, 31 December, commit `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef` | Result |
| --- | --- |
| Secret scan | PASS |
| Main job | **FAIL**: 15 steps passed (among them 287 API tests, both emulations); PgBouncer could not be installed; build and audit did not run |
| Browser | NOT RUN: it needs the main job |

On the final commits hosted CI is **BLOCKED**: they are not on GitHub, and a push needs the owner's approval. That the correction works on a GitHub runner is
therefore not proven. The gate stays open.

## 3. Failures of this day and what was done

| Failure | Cause | Result |
| --- | --- | --- |
| 11 kill-switch tests on the first merge with the portfolio | set-ups did not fit shared order books | set-ups corrected, expected outcomes unchanged |
| Audit on candidate `9484b48` | new advisory in `js-yaml` | updated |
| 1 of 585 tests, Supabase emulation, portfolio `e8ac805`: 4 attempts allowed, 5 expected | random address met a counter of an earlier test; its slot held 13 hits for 12 attempts | `54caece`; all gates repeated on the new commits |
| 12 planted faults: script ended with code 0, but **every case was an error** | its test databases did not exist on the new server | not counted; repeated properly, see the table |
| 1 browser test on the portfolio, `phone-widths.spec.ts:77`: the browser did not answer a change of window size for more than 2 minutes | **not found.** Did not happen again in 15 repetitions (12 alone, 3 in the full suite; 21 to 25 s each), nor on the candidate or PR #11. No page code that could loop on a change of size was found. The page of the hang is not known | **open**, D12 in [outstanding work](outstanding-work.md). Logs and the diagnosis patch: `evidence/logs/viewport` |
| First start of the second run | container had restarted and the servers were off | not counted; repeated |

The candidate before, `59e55d0956ce92f06e08f6328689d78f7b39fbfe`, passed all its gates too. It differs in three test files only.

## 4. Merge orders

Both orders were built again from `main`, PR #11, portfolio and PR #10 by `scripts/release/build-candidate.sh`:

| Order | Commit | Tree |
| --- | --- | --- |
| PR #11, portfolio, PR #10 | `b328fe427f634c643a7e2672e2f51eac8b36a950` | `70a7511aca80a6bb85f58170003de97d240afdcd` |
| PR #11, PR #10, portfolio | `5c8afd338f79afde554a2069e1aaf683c9c0e4a1` | `70a7511aca80a6bb85f58170003de97d240afdcd` |

**Same files: PASS.**

## 5. Original databases

| Check | Result |
| --- | --- |
| Cluster is off, never started today | PASS: `shut down`, last change 30 December 01:08 |
| Checksums of 53,394 files, before and after all tests, and against 30 December | PASS: identical |
| Size, owner, rights and times of all files, before and after | PASS: identical |
| 44 databases present | PASS. Besides them: 35 exported earlier and 3 of the system |
| Cold copy `synodos-evidence-databases-cold.tar` unpacked, checked, read | PASS: 28,787 files as recorded, 44 of 44 databases read with the same result |

Limits: the password file `global/1260` was not read. The cold copy was read without a server; that a PostgreSQL server can run from it was not shown.

## 6. Archives

- 14 of 16 earlier archives match their recorded checksum. `synodos-kill-switch-db-verification.tar.gz` and `synodos-unpushed-commits.patch`
  had no checksum file beside them, so there was nothing to compare with. The 147 checksums inside the first all match; the commits of the second are on local branches. Their
  checksums are recorded from today.
- The archive of this handover was restored without network in an empty directory. The record is beside the archive: `synodos-owner-handover-2026-12-31.restore.txt`.
- **A copy outside the container is not confirmed.**

## 7. Older evidence, not repeated

| Evidence | Date |
| --- | --- |
| Migrations with existing data, in both orders | 23 December ([release evidence](../ops/release-evidence.md)) |
| Load tests; local only, no supported capacity | [docs/perf](../perf/README.md) |
| Green hosted CI for the heads of #4 to #9 | November |
