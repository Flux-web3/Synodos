# PR #10 — migration review

**22 Dec 2026.** Head `1edfd341d3ae6f6829c02281378900b2c8100a4b`, migrations 0017–0026. PR #10 was only read, never changed.

**Verdict: not mergeable.** Three defects block it. As committed, the migrations stop at 0025. Repaired, the application still cannot use
most of the new features, because its database role is refused.

**Method:** all files read; migrations applied with the repository's own runner to temporary local PostgreSQL 16 databases; access checked
as the application role `synodos_app`. Repairs were tried in a scratch copy only.

## 1. Defects

| # | Severity | Defect | Required fix |
| --- | --- | --- | --- |
| M1 | Blocks | **0025 is not valid SQL.** Lines 59–91 repeat the end of the file after it is complete. Error: `syntax error at or near ")"` | Delete lines 59–91. Editing in place is safe: the file can never have been applied |
| M2 | Blocks | **Eight tables lose all application access.** 0021, 0022 and 0024–0026 grant access once, but the runner then calls `apply_app_grants()`, which revokes everything and restores only the list in 0017 | Add a new migration that replaces `apply_app_grants()` with the full list (section 2). Do not edit 0017 |
| M3 | Blocks | **Two queries are refused even with correct grants.** `fundamentalEvents.ts:321` uses `FOR SHARE` on `intel_source_rights`, and `:695` uses `FOR UPDATE` on `intel_events`. PostgreSQL requires an UPDATE right for both, which the role rightly lacks | Remove both row locks and rely on the advisory locks. All callers already take them first, and adding a rights version takes the same lock. Do not grant UPDATE on these append-only tables |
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

The last seven are outside the migrations and need work by the author of PR #10:

- Four event-study tests insert text that is not a valid SHA-256 value, so the database rejects the test data.
- The surge handoff test gets 409 instead of 200.
- The unzoned-timestamp test expects a different error message.
- The paginated ingestion test counts 9 instead of 2.

The causes of the last three were not investigated. The rest of PR #10's tests were not run.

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

## 6. Steps before PR #10 can be merged

1. Merge PR #11 first, then update PR #10. GitHub reports a conflict.
2. Delete lines 59–91 of 0025 (M1).
3. Add the grants migration as **0027** (M2), or as the number after its last file if it was renumbered.
4. Replace the two row locks (M3) and test that a revoked right stops a concurrent write.
5. Add the new tables to the lockdown and runtime-role scripts.
6. Fix the seven remaining tests without weakening a check.
7. Pass all gates locally and in CI, on a new and on an upgraded database.

Local databases that already ran 0017–0024 can continue: those files do not change unless PR #10 is renumbered. No hosted database exists.
