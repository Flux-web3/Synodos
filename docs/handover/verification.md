# Verification

**1 January 2027, times in UTC.** Local results on new, empty PostgreSQL 16 servers. **They are not hosted CI.** Logs: `evidence/logs/gates6` in the archive.
The results of the day before, for the commits without the redesign: [verification-2026-12-31.md](verification-2026-12-31.md).

## 1. Newest commit: candidate plus redesign

`integration/redesign-2027-01-01`, commit `5626623243bff5253fccd3f6c8cbb321cb2bbb3c`, tree `7a6036f017146e87f0081bf26d6a8fef4b0f1609`. Every line ran on exactly this commit, in a clean
worktree; the script recorded the commit.

| Gate | Command | Result | Time | Exit codes |
| --- | --- | --- | --- | --- |
| Format | `pnpm format:check` | PASS | 01:12–01:13 | 0 |
| Lint | `pnpm lint` | PASS | 01:12–01:12 | 0 |
| Types | `pnpm typecheck` | PASS | 01:12–01:13 | 0 |
| Build | `pnpm build` | PASS | 01:13–01:13 | 0 |
| Unit | `pnpm test:unit` | PASS, 370 passed, 0 failed | 01:13–01:13 | 0 |
| Scripts and theme | `pnpm test:scripts` | PASS, 28 passed, 0 failed | 01:13–01:13 | 0 |
| Dependency audit | `pnpm audit` | PASS | 01:13–01:13 | 0 |
| API and database | `vitest run --shard=i/3` in `apps/api`, on three servers: the parts of `pnpm test:integration` | PASS, 786 passed, 0 failed (294+251+241) | 01:13–01:15 | 0 |
| Neon emulation | `scripts/db/provider-emulation-test.sh` | PASS, 786 passed, 0 failed | 01:15–01:19 | 0 |
| Supabase emulation | `scripts/db/provider-emulation-test.sh` | PASS, 786 passed, 0 failed | 01:15–01:19 | 0 |
| PgBouncer | `scripts/db/pooler-transaction-test.sh` | PASS, 786 passed, 0 failed | 01:15–01:19 | 0 |
| Migrations twice, privileges, forbidden actions | `pnpm db:migrate`, `verify-lockdown.sql`, `verify-runtime-negative.sql` | PASS | 01:19–01:19 | 0 |
| Kill switch: 12 planted faults | `mut6.py` in the archive | PASS, 12 of 12 caught | 01:19–01:23 | 0 |
| Kill switch, settlement, shared books, three more times | `vitest run` on six files | PASS, 116 + 116 + 116 passed, 0 failed | 01:19–01:22 | 0 |
| Browser, separate API | `playwright test --shard=i/3`: the parts of `pnpm test:e2e` | PASS, 168 passed, 0 failed, 0 skipped, 0 flaky | 01:23–01:27 | 0 |
| Browser, API in the web process | the same with `E2E_API_MODE=embedded` | PASS, 155 passed, 0 failed, 1 skipped, 0 flaky | 01:27–01:31 | 0 |
| Browser, staging gate | `test:e2e:embedded-staging` | PASS, 9 passed, 0 failed, 0 skipped, 0 flaky | 01:31–01:31 | 0 |

Skipped browser test: "the API refuses direct calls that bypass the web proxy". With the API in the web process there is no separate address to call. The test runs and
passes with the separate API.

`handover/2027-01-01` adds documents, one comment and check in `scripts/release/build-candidate.sh`, and `scripts/handover-verify.sh`; formatting was checked on it.

The browser tests ran in three parts at the same time, each with its own server, database and private network. No repetition was allowed: a flaky test would have been a failure.

## 2. The other commits

The date changed, so the API and database tests ran again on each branch that is pushed first. Logs: `gates5`.

| Branch | Commit | Format, lint, types | API and database | Time |
| --- | --- | --- | --- | --- |
| Candidate without the redesign, `candidate/2027-01-01` | `a1add25eae40d33053efe94cf07660eac6c5439e` | PASS, code 0 | PASS, 786 passed (786), code 0 | 00:59–01:03 |
| PR #10, corrected | `6d5eb371e34333a30aed4ee4224d417e1f948c5e` | PASS, code 0 | PASS, 469 passed (469), code 0 | 00:58–01:00 |
| PR #11, corrected | `54caecea56d37ed709dd78c6ab94f3a7425ecbc4` | PASS on 31 December | PASS, 370 passed (370), code 0 | 00:58–00:59 |
| Portfolio | `b5be01fef47f97422ae8ac1a44ba0b964c93e118` | PASS on 31 December | PASS, 585 passed (585), code 0 | 00:59–01:03 |

All other gates of PR #11 and the portfolio: 31 December, on the same commits. The candidate differs from the one of 31 December (`b328fe4`, all gates passed) in one test file only.

**NOT RUN:** hosted CI on any of these commits (**BLOCKED**: no pull request has them; a push without one starts no CI); load tests; migrations with old data; browser tests on PR #10 alone and on the rebuilt candidate alone;
Safari, Firefox, screen readers; any real provider.

## 3. Failures of this day and what was done

| Failure | Cause | Result |
| --- | --- | --- |
| 3 of 786 API tests on the first integration commit `38d4087` (log: `gates4`) | rights of test sources ended at 2027-01-01T00:00:00Z; the product refused them, as it must | fixture dates corrected on `fix/pr10-migrations`, no assertion changed; candidate and integration built again; **all gates repeated from the start** |
| 1 of 168 browser tests on the second integration commit `f4081d8` (log: `gates5`), `phone-widths.spec.ts` with the API in the web process | the joined settings page says "Saved on this device"; the test looked for "Saved" and found two texts. **Not the hang of D12** | the test now requires the confirmation itself, which is stricter: before, it could pass too early. New commit; **all gates repeated from the start** |
| Browser tests during the joining of the redesign (`redesign-development`) | old words and menu in the tests of the candidate; first runs also without a normal network interface, which the application rightly reported as offline | tests follow the new words; what they require is unchanged |
| A server answer that cannot be read was shown as "could not be reached" | text of the redesign | fixed in the application |
| 4 kill-switch race tests with the clock moved forward (`clock`) | the clock tool switches off PostgreSQL's statement timeout, which these tests use; shown by a direct check | not a fault; they pass with the real clock |

**D12 stays open.** The browser test that hung once on 31 December (`phone-widths.spec.ts`) ran 10 more times on 1 January without a hang. Its cause is still unknown, so this proves nothing about it.

## 4. Merge orders

| Order | Commit | Tree |
| --- | --- | --- |
| PR #11, portfolio, PR #10 | `a1add25eae40d33053efe94cf07660eac6c5439e` | `8cfe588c4b3b636e886bafdd44b77e4270b0e442` |
| PR #11, PR #10, portfolio | `9329d015586c075d6f712045c31799ab67babf9e` | `8cfe588c4b3b636e886bafdd44b77e4270b0e442` |
| either order, then the redesign | `5626623243bff5253fccd3f6c8cbb321cb2bbb3c` | `7a6036f017146e87f0081bf26d6a8fef4b0f1609` |

**Same files: PASS.** Also with other merge commits, as GitHub will make them: no conflict, and the same last tree.

**Nothing lost:** every file of both sides exists; the titles of all tests of both sides exist. Outside `apps/web` the redesign adds only documents, one script entry and
`packages/domain/src/analysis`. API, migrations and workers are those of the candidate.

## 5. Original databases

Checked again after all tests of 1 January, without starting the cluster:

| Check | Result |
| --- | --- |
| Cluster is off | PASS: `shut down`, last change 30 December 01:08 |
| Checksums of 53,394 files, against 31 December | PASS: identical |
| Size, owner, rights and times of all files, against 31 December | PASS: identical |

The same check once more after the archive assessment of 1 January: identical. Limit: the password file `global/1260` was not read. That a PostgreSQL server
can run from the cold copy was shown later that day: [assessment](archive-assessment.md) section 4.

## 6. Hosted CI

Unchanged since 31 December: last run 51174045903, third attempt, **FAIL** on the old commit `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef`. On all commits above **BLOCKED**: the push to
PR #11's branch needs the owner's approval. The push of `handover/2027-01-01` started no run, as expected. That the PgBouncer correction works on a GitHub runner is not proven. The gate stays open.

## 7. Archives

- All 17 earlier archives still have the checksum recorded for them ([archives.sha256](archives.sha256)).
- The archive of this handover is restored without network by its own `VERIFY.sh`. The record lies beside it: `synodos-owner-handover-2027-01-01.restore.txt`.
- **They are not preserved outside the container.** See the [transfer checklist](transfer-checklist.md).

## 8. Rehearsal: continuing from a clone alone

1 January 2027. A local repository got exactly the 13 branches that GitHub has today, and then **one** push: `handover/2027-01-01`. A fresh clone of it was used, with nothing else.

| Check | Result |
| --- | --- |
| The commands of [NEXT-CLAUDE-SESSION](../../NEXT-CLAUDE-SESSION.md) section 1 that make the branch names, word for word | PASS, code 0 |
| Both merge orders built from the clone, then the redesign | PASS: trees `8cfe588…` and `7a6036f…`, both times |
| On `5626623…` in the clone: install, build, types, lint, format | PASS, code 0 each |
| Unit and script tests there | PASS, 370 and 28 |
| Links between the handover documents | PASS, none broken |

**With the real GitHub, after the push of 1 January 2027: PASS.** A new clone has commit `24348b0`, is complete (`git fsck`), the commands work, and both merge orders give the same two trees.
Not shown: the same by another account. API and browser tests were not repeated there: same commit as section 1.
