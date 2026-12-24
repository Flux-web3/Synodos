# PR #10 — migration review

**22 Dec 2026.** Head `1edfd341d3ae6f6829c02281378900b2c8100a4b`, migrations 0017–0026. PR #10 was only read, never changed.

**Update, 23 Dec 2026.** Every fix below now exists on the local branch `fix/pr10-migrations`, on top of the same head. PR #10 itself is
unchanged and still broken. See section 7.

**Verdict on the pushed head: not mergeable.** Three defects block it. As committed, the migrations stop at 0025. Repaired, the application still cannot use
most of the new features, because its database role is refused.

**Method:** all files read; migrations applied with the repository's own runner to temporary local PostgreSQL 16 databases; access checked
as the application role `synodos_app`. Repairs were tried in a scratch copy only.

## 1. Defects

| # | Severity | Defect | Required fix |
| --- | --- | --- | --- |
| M1 | Blocks | **0025 is not valid SQL.** Lines 59–91 repeat the end of the file after it is complete. Error: `syntax error at or near ")"` | Delete lines 59–91. Editing in place is safe: the file can never have been applied |
| M2 | Blocks | **Eight tables lose all application access.** 0021, 0022 and 0024–0026 grant access once, but the runner then calls `apply_app_grants()`, which revokes everything and restores only the list in 0017 | Add a new migration that replaces `apply_app_grants()` with the full list (section 2). Do not edit 0017 |
| M3 | Blocks | **Two queries are refused even with correct grants.** `fundamentalEvents.ts:321` uses `FOR SHARE` on `intel_source_rights`, and `:695` uses `FOR UPDATE` on `intel_events`. PostgreSQL requires an UPDATE right for both, which the role rightly lacks | Remove both row locks and rely on the advisory locks. All callers already take them first, and adding a rights version takes the same lock. Do not grant UPDATE on these append-only tables |
| M6 | High | **A repeated surge request is refused with 409** although nothing changed, as soon as one event matches (section 3) | Compare the fields, not the JSON text |
| M4 | Process | **The database tests cannot have passed on this head.** Set-up fails at 0025 before the first test. The recorded CI jobs also failed, within two seconds | Run all gates after the fixes |
| M5 | Maintenance | 0017 drops the comments in `apply_app_grants()` that explain its security rules | Restore them in the new migration |

## 2. Access after the migrations

Measured with M1 repaired. Need is taken from the SQL in the application code.

| Table | From | Needs | Has |
| --- | --- | --- | --- |
| `intel_asset_alias_retirements` | 0021 | SELECT | **none** |
| `intel_asset_instrument_crosswalk` | 0022 | SELECT | **none** |
| `intel_event_study_runs`, `intel_event_study_results` | 0022 | SELECT, INSERT | **none** |
| `intel_asset_instrument_crosswalk_retirements` | 0024 | SELECT | **none** |
| `intel_vie_surge_attributions` | 0025 | SELECT, INSERT | **none** |
| `intel_forecast_research_runs`, `intel_forecast_research_target_metrics` | 0026 | SELECT, INSERT | **none** |
| The ten tables of 0017 | 0017 | SELECT; INSERT on six | correct |

With a trial grants migration, every table had exactly the access it needs, no table had UPDATE or DELETE, and a second run changed nothing.
The existing lockdown and runtime-role scripts reported no failure. They do not yet cover the new tables; the fix should add them.

## 3. Test results in the scratch copy

PR #10's own six test files for these features, 60 tests:

| Repairs applied | Passed | Failed |
| --- | --- | --- |
| None | 0 | set-up fails, nothing runs |
| M1 | 33 | 27 |
| M1, M2 | 41 | 19 |
| M1, M2, M3 | 53 | **7** |
| M1, M2, M3 and the test and code fixes below | 60 | 0 |

With every fix in section 6, the **whole API test suite passes: 323 of 323**. Format, lint and typecheck pass too. Build, browser tests and
CI were not run.

Causes of the seven failures, and one more that only the full suite shows:

| Tests | Cause | Kind |
| --- | --- | --- |
| Four in `event-study.integration.test.ts` | `hash()` repeats a letter 64 times. For `g` to `m` this is not a SHA-256 value, so the database rejects it | Test |
| Surge handoff: 409 on retry | `vieSurgeAttribution.ts:370` compares `JSON.stringify` texts. `jsonb` does not keep key order, so an identical retry with at least one event looks changed | **Product defect (M6)** |
| Unzoned timestamp | The input schema rejects the value first, with its own message | Test |
| Paginated ingestion: 9 instead of 2 | It counts every event in a database shared with other tests | Test |
| `no-live-path.test.ts` | The new route `POST /fundamental/event-studies` is not in the reviewed route list | Test, after review |

## 4. Other checks

| Area | Finding |
| --- | --- |
| Order | 0017–0026 follow 0016 without gaps. 0001–0016 are identical to PR #11's. Each file depends only on earlier ones |
| Upgrade | With the repairs, a database at 0016 with 6,238 reports and 20,076 ledger rows upgraded; row counts, ledger sums and jobs were unchanged |
| Trade data | No migration changes trade, ledger or settlement tables. 0018 replaces the allowed job kinds and keeps all existing ones |
| Failure | Each file is one transaction. With M1, the database stays at 0024, the readiness check reports pending migrations, and every retry fails the same way |
| Row-level security | **None on any of the 82 tables, old or new.** This is the known project-wide state (ADR-004, DEC-011), not a new gap. The new tables have no user column and hold shared research data. If user-specific data is added, it needs a `user_id` filter and a cross-tenant test |
| Supabase roles | `anon`, `authenticated` and `service_role` have no access after the final grants run |
| Owner-only writes | Sources, rights, assets, aliases and crosswalks can be written only by the owner. Correct |

## 5. Rollback

**Forward-only.** There are no down migrations. After 0017 is applied, an older version of the application reports unknown migrations
and is not ready, and its migration run refuses to start. Tested.

- To undo: restore a backup from before the upgrade, or correct with a new migration.
- Take a backup before 0017 on any database with data to keep.
- 0018 briefly locks the `jobs` table, checks every row and builds an index. Apply it with workers stopped.
- After 0018, queued `INGEST_FUNDAMENTAL_EVENTS` jobs would block a return to the old list of job kinds.

## 6. Remediation plan

All changes are listed here. Changes 1–8 were tried in the scratch copy. PR #10 itself is unchanged.

| # | File | Change |
| --- | --- | --- |
| 1 | `migrations/0025_…attribution.sql` | Delete lines 59–91 |
| 2 | `migrations/0029_grants.sql` (new; planned as 0027 before that number was taken) | Replace `apply_app_grants()` with the full list of section 2. Also restore 0016's comments (not in the trial) |
| 3 | `src/intel/fundamentalEvents.ts:321`, `:695` | Remove `FOR SHARE` and `FOR UPDATE`; the advisory locks stay |
| 4 | `src/intel/vieSurgeAttribution.ts:370` | Compare length, `sourceId` and `version` of each entry instead of the text |
| 5 | `test/event-study.integration.test.ts:13` | Make `hash()` return a real SHA-256 value |
| 6 | `test/fundamental-events.test.ts:142` | Expect the schema error for `firstSeenAt` |
| 7 | `test/fundamental-events.test.ts:1210`–`1216` | Count only this test's source |
| 8 | `test/no-live-path.test.ts` | Add the new route **after reviewing it**: it needs a session and creates research rows, no order or money |
| 9 | Lockdown and runtime-role scripts | Add the new tables. Not tried yet |
| 10 | New test | A right revoked during a write stops that write, now that the row locks are gone. Not tried yet |

Order: merge PR #11 first, then update PR #10. The only text conflict with PR #11 is
`docs/perf/results/small.json`. Then apply 1–10 and pass all gates
locally and in CI, on a new and on an upgraded database. The number of the grants fix is now 0029, and it must
also contain the tables of `feat/portfolio-breakdown` if that is merged first: [next-build-plan](../next-build-plan.md) section 7.

Local databases that already ran 0017–0024 can continue. No hosted database exists.

## 7. The fixes, 23 Dec 2026

Branch `fix/pr10-migrations`, **five** commits on top of `1edfd34`, local only. (This page first said three; the fourth
was missing from the table.)

| Commit | Fixes |
| --- | --- |
| `2e41011` 0025 ended twice | M1 (change 1) |
| `32396ef` `0029_runtime_grants_crypto_fundamentals.sql` | M2, M5 and change 2: the complete list of both branches, with a test that compares every table with its intended access |
| `e44588b` queries and retries | M3, M6 and changes 3–8, 10 |
| `4f788e0` release checks | change 9, second part: the lockdown and runtime-role scripts also check the new tables |
| `07ee3ab` test only | the test of the lockdown script failed on a server without TLS, as in CI; only a FAIL counts now |

**Result:** format, lint, type check, 195 unit and 331 API tests pass on that branch alone. Merged with `feat/portfolio-breakdown`, in both orders:
[next-build-plan](../next-build-plan.md) section 7. The build passes too.

**Browser tests on this branch alone:** the branch starts from an older state of PR #11, whose tests look for one fixed signal and fail at times of
day when it is not active. PR #10's untouched base fails in the same way. PR #11 corrected its tests later (`5463fe9` and four more). With those
tests, all 79 pass on this branch; on the merged code all 91 pass. So expect a red browser job until `main` is merged into PR #10.

**Dependency audit on this branch alone:** fails with 1 critical and 2 high advisories in `cross-spawn` 7.0.6, which only ESLint uses. `main` has them
too. PR #11 updated it (`8866f31`), so they also go away with that merge; the merged code has 1 low advisory.

Hosted CI has not run.

**New tests:** a right withdrawn while an observation or an event is being written stops that write; six sources that report one event at once make one
event and one new version. Six deliberate faults were caught: the old 0025, a missing grant, either lock removed, a row lock put back, and the text
comparison put back.

**24 December 2026:** three more commits on that branch, now `8ff1445`: `f38c17f` and `25de03e` correct six defects that new tests found, `8ff1445` holds the
tests. Eight more commits, up to `3a630d3`, let official sources recover from outages, name unreadable entries, calculate event studies with decimals and correct
`/discover`. Four more, now `0adf246`, do the same for the other lists, calculate forecast scores with decimals and isolate refused entries.
No migration changed. The numbers above are those of 23 December; the present ones are in the [evidence manifest](release-evidence.md).
