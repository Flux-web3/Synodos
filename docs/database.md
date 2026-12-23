# Database schema and migrations

PostgreSQL 16 (15+ supported), vendor-portable: runs locally, on Supabase (the staging target) or any managed PostgreSQL. See ADR-004.
Migrations live in `apps/api/migrations` and are applied in filename order by `apps/api/src/db/migrate.ts`.

## Migration rules

- Each file runs in its own transaction and is recorded in `schema_migrations` with its SHA-256.
- An applied migration whose content changes **aborts** the run (tested). Fix forward with a new file.
- A PostgreSQL advisory lock prevents concurrent runners.
- Local/test: the API applies migrations at startup (with `DATABASE_MIGRATION_URL` when set). Staging/production:
  run `pnpm --filter @synodos/api db:migrate:deploy` as an explicit release step with the owner credential; the
  server only **verifies** (pending/modified/unknown migrations are fatal) and `/health/ready` returns 503 on drift.
- Every run re-applies `apply_app_grants()` so new tables receive least-privilege grants.

| # | File | Purpose |
| --- | --- | --- |
| 0001 | `0001_foundation.sql` | `forbid_mutation()` helper; `audit_events` (append-only) |
| 0002 | `0002_identity.sql` | `users`, `sessions` (token hash only), `password_reset_tokens`, `user_settings` |
| 0003 | `0003_reference_data.sql` | `venues`, versioned `venue_data_rights_policies`, `capability_profiles`, `fee_schedules`; `markets`; `market_snapshots` |
| 0004 | `0004_strategy_research_risk.sql` | `strategies`, `strategy_versions`, `research_runs`, `evidence_items`, per-user versioned `risk_policies` |
| 0005 | `0005_trading.sql` | `portfolios`, `trade_decisions`, `trade_reports`, `trade_report_versions`, `trade_report_events`, `orders`, `order_events`, `fills`, `positions`, `ledger_entries`, `trade_report_exports` |
| 0006 | `0006_truncate_guards.sql` | Statement-level TRUNCATE guards on all append-only tables |
| 0009 | `0009_revoke_public_schema_usage.sql` | Revokes PostgreSQL 15+'s default USAGE on schema `public` from PUBLIC (WP3 verification finding L2). The runtime role keeps an explicit grant |
| 0008 | `0008_column_privileges_and_guards.sql` | Column-level runtime UPDATE grants; `orders_guard` (terms immutable, terminal states final, fills monotonic), `positions_guard` (identity immutable, closed final), portfolios immutable; Supabase `anon`/`authenticated`/`service_role` lockdown incl. default privileges and schema access |
| 0007 | `0007_least_privilege.sql` | `apply_app_grants()` for runtime role `synodos_app` (append-only tables: SELECT/INSERT only); revokes Supabase `anon`/`authenticated`; open-position index |

## Roles (precondition for every database-enforced guarantee below)

| Role | Used by | Privileges |
| --- | --- | --- |
| owner (e.g. `synodos`) | migrations only (`DATABASE_MIGRATION_URL`) | owns schema and tables |
| `synodos_app` | the running API (`DATABASE_URL`) | NOSUPERUSER, NOBYPASSRLS, not a member of the owner; SELECT/INSERT on append-only tables; on lifecycle tables UPDATE **only on the columns the application maintains** (0008); no DELETE, TRUNCATE, DDL or trigger control |

The triggers below protect history **only if the runtime connection is not the owner** — an owner can disable
triggers. Deployed startup refuses an over-privileged runtime role (`startupChecks.ts`, tested), and all
integration/E2E tests run as `synodos_app`. Create the role once with `scripts/db/create-app-role.sql`.

**Managed providers:**

- On **Supabase** (the target), run that script as `postgres`, a non-superuser with CREATEROLE, through the
  **session** pooler. It also sets the role-level `statement_timeout` that transaction-mode pooling needs.
  On **Neon**, never create the runtime role in the console: console roles join `neon_superuser`, which can
  read and write every table. `scripts/db/provider-emulation-test.sh` (`PROVIDER=supabase|neon`) proves
  both shapes in CI, including rejection of a BYPASSRLS or console-created runtime role.
- **0011** adds `rate_limit_slots`: the shared, bounded (65,536 slots), hash-keyed rate-limit counters for
  serverless. The runtime may SELECT, INSERT and UPDATE(bucket_key, hits, window_ends_at) only.
- `apply_app_grants()` is owner-only, and since **0010** it re-revokes PUBLIC's EXECUTE on itself every
  time it runs. That makes it safe after a `pg_restore --no-privileges`.

**Backups (zero-cost staging):**

- `scripts/db/backup-encrypted.sh` takes an encrypted logical dump.
- `scripts/db/restore-encrypted.sh` restores into an empty database, then re-applies grants and runs the
  lockdown. See [ops/staging-operations-runbook.md](ops/staging-operations-runbook.md) §3.
- No managed backup or PITR is claimed for staging.

## Invariants enforced by the database (independent of application code)

| Invariant | Mechanism | Test |
| --- | --- | --- |
| Paper only | `CHECK (mode = 'PAPER')` on portfolios, reports, orders; `venues.execution_eligible = false` | `db.test.ts` "LIVE mode cannot be stored" |
| No order without a Trade Decision Report | `orders.report_id NOT NULL REFERENCES trade_reports` | `db.test.ts` |
| History is append-only | `forbid_mutation()` BEFORE UPDATE/DELETE row triggers + TRUNCATE triggers on audit, decisions, report versions/events, order events, fills, ledger, policies, snapshots, evidence, exports | `db.test.ts` |
| Report identity and frozen snapshot hash immutable; closed reports cannot reopen | `trade_reports_guard()` trigger | `db.test.ts` |
| Idempotent orders | `UNIQUE (user_id, idempotency_key)` | `trading.test.ts` |
| One position per trade lifecycle | `positions.report_id UNIQUE` | — |
| Position state consistent | `CHECK ((status = 'CLOSED') = (quantity = 0))` | exit tests |
| Fees typed | `CHECK ((entry_type = 'FEE') = (fee_type IS NOT NULL))` | — |
| Money is exact | `NUMERIC(24,10)`; `pg` returns NUMERIC as strings | accounting tests |
| Risk reservations | `orders.reserved_amount` counted for AUTHORIZED / SUBMITTING / UNKNOWN orders; released by the stale-order reconciler | concurrency + reconciler tests |
| Accounting scale | values with > 10 dp are refused before write (`assertAccountingScale`), never silently rounded by NUMERIC | audit regression tests |
| Runtime cannot rewrite history | grants from `0007`/`0008` (no DELETE/TRUNCATE/ALTER; column-level UPDATE only) | `db.test.ts` least-privilege tests |
| Order terms immutable; terminal orders final; fills monotonic | `orders_guard()` trigger (all roles) | `db.test.ts` 0008 tests |
| Position ownership immutable; closed positions final; portfolios immutable | `positions_guard()`, `portfolios_immutable` | `db.test.ts` 0008 tests |
| No Supabase Data API exposure (incl. tables created later) | `apply_app_grants()` revokes privileges, default privileges and schema access from `anon`/`authenticated`/`service_role` | `db.test.ts` (Supabase defaults emulated); real-project check in WP3 |

## Main entities

- **trade_decisions** — every evaluated candidate (ALLOW or REJECT) with reason codes, risk-policy version,
  the full evaluation and the original request. Rejected candidates never become reports or orders.
- **trade_reports** — one per trade lifecycle; status `PENDING_EXECUTION → OPEN | UNFILLED → CLOSING → CLOSED`
  (also `FAILED`, `RECONCILIATION_REQUIRED`). Holds only lifecycle pointers plus the frozen snapshot hash.
- **trade_report_versions** — v1 is the immutable pre-trade snapshot (`DecisionSnapshot`). `schema_version` is
  `tdr-snapshot-v2` for new reports; `tdr-snapshot-v1` reports stay as they are and are still read, verified and exported.
- **trade_report_events** — append-only timeline, sequenced per report, tagged `PRE_TRADE | EXECUTION | POST_TRADE`.
- **orders / order_events** — lifecycle per Notion 03 state machine; every transition recorded with actor and correlation id.
- **fills** — immutable, `simulated = true`, with fill-model version and the book snapshot used.
- **ledger_entries** — signed cash deltas; one row per trade notional and one per fee component; realized P&L on sells.
  Balances are `SUM()` projections, never stored.

## Signal intelligence (migration 0012)

- **Reference (upsert):** `underlying_assets`, `instruments`.
- **Append-only (UPDATE/DELETE/TRUNCATE rejected):**
  - observations and rights: `data_source_policies`, `market_observations`;
  - catalogue: `propositions`, `venue_listings`, `contract_matches`;
  - registry: `signal_versions`, `signal_state_events`, `signal_venue_actions`, `signal_paper_links`;
  - outcomes: `forecasts`, `proposition_resolutions`, `paper_settlements`.
- **`signals`:** the state/version may change only through `signals_guard`, a copy of the domain
  transition table. Identity is immutable and rows cannot be deleted.
- **Database-enforced invariants:**
  - `contract_matches`: not actionable unless EXACT/EQUIVALENT;
  - `signal_venue_actions`: ACTIONABLE only for EXACT/EQUIVALENT;
  - `signal_paper_links`: UNIQUE (user, action);
  - `alerts`: UNIQUE (user, dedupe_key);
  - one resolution per proposition and one settlement per report (PKs);
  - `forecasts`: unique per signal version and per replay run/proposition/as-of.
- **User-owned (all scoped by `user_id`):** `watchlist_items` (by proposition), `alert_preferences`
  (opt-in, default off), `alerts`.
- **Operations:**
  - `jobs` is the PostgreSQL outbox (claims via `FOR UPDATE SKIP LOCKED`);
  - `system_controls` holds `KILL_SWITCH`, seeded false; a missing row reads as engaged. Its
    history, affected positions and outcomes are `audit_events` rows (runbooks §9a).
- **Grants:** `apply_app_grants()` (0012 body) adds append-only and column-level update lists;
  `scripts/db/verify-lockdown.sql` R5 allowlist updated.

See `docs/signal-to-paper-mvp.md` and ADR-015.

## Multi-market platform (migration 0013)

**Propositions**
- `kind` adds `BINARY_EVENT`.
- Generated `asset_id` and `search_tsv` columns, with discovery, category and asset indexes. There is no GIN
  index: search is a filtered keyset scan (see `docs/perf/README.md`).

**Append-only tables**
- `venue_listing_versions`: wording, terms hash and ACTIVE/DELISTED per version (backfilled from
  `venue_listings`).
- `feature_snapshots`: one per instrument per 5-minute bucket.
- `alert_suppressions`.
- `signal_evaluations`: methodology `signal-eval-v1`, keyed (signal, version, methodology), with an FK to
  the version.

**State tables** (runtime-updatable columns are allowlisted in lockdown R5)
- `catalog_entity_state`;
- `pipeline_checkpoints`;
- `market_processing_state`;
- `worker_heartbeats`;
- `job_kind_stats`;
- `scoring_runs`.

**`jobs`**
- Lease protocol columns: `lease_token`, `heartbeat_at`, `started_at`, `priority`, `queue`,
  `correlation_id`, durations, defer/requeue counts, `error_class`.
- Claim, queue and completion indexes.
- `jobs_delete_guard` and `jobs_no_truncate` triggers.

**`signals.expires_at`**
- Derived by `signals_guard` from the current version on every update, so the application cannot set it.
- Feed and live indexes.

**`alerts`**
- Delivery `status` (DELIVERED/QUIET), `browser_status`, a `link_path` CHECK (`/signals/<uuid>?v=<n>`).
- Quiet-hour minutes on `alert_preferences`.

**`forecasts`**: category, asset, feature-set version, data class.

Index justification (EXPLAIN ANALYZE with and without each index): `docs/perf/README.md`.
Retention: `docs/multi-market-platform.md` §3.

## Closed paper loop (migrations 0015–0016, Build 6)

Design and accounting equations: [paper-loop.md](paper-loop.md).

**`user_forecasts`**
- User-owned, append-only (row trigger + TRUNCATE guard + no UPDATE/DELETE grant).
- `UNIQUE (user_id, idempotency_key)` with a `request_hash`.
- CHECKs: probabilities in [0, 1] (NaN and Infinity cannot pass); `probability_yes + probability_no = 1`
  exactly; an ordered uncertainty interval; `expires_at > created_at`; `SIGNAL_ENTRY` ⇔ signal reference.
- `trade_reports.forecast_id` (nullable, immutable via `trade_reports_guard`) links the forecast that
  authorized an entry.

**`market_resolution_events`**
- Append-only chain per market. `data_class` is pinned to `SYNTHETIC`; `source` is
  `SYNTHETIC_FIXTURE|SYNTHETIC_PROVIDER`.
- Linear chain: `market_resolution_chain_guard` (BEFORE INSERT: must supersede the current head),
  `UNIQUE (supersedes_event_id)`, one first event per market (partial unique index).
- `RESOLVED` ⇔ `outcome_id`.

**`market_settlements`**
- Append-only. `UNIQUE (report_id, resolution_event_id)`, one `SETTLEMENT` per report.
- CHECKs tie realized P&L to cash: a first settlement realizes payout − cost basis; corrections are
  one-for-one; a `REVIEW` moves nothing.
- Path guards (`market_settlements_path_guard`, `paper_settlements_path_guard`) make the proposition path and
  the market path mutually exclusive per report.

**Other changes:**
- `trade_reports.status` adds `RESOLUTION_REVIEW`.
- `trade_report_events` adds `TradeReportResolutionReview` and `TradeReportSettlementCorrected`.
- `jobs.kind` adds `EXECUTE_PAPER_ORDER`, `SETTLE_MARKET` and `RESOLVE_MARKETS`.
- Indexes: `positions_market_open_idx`, `market_settlements_market_idx` and, in 0016,
  `jobs_queue_claim_idx (queue, priority, run_after, id) WHERE status IN ('QUEUED','RUNNING')` (measured:
  `docs/perf/README.md`, Build 6).
- Positions stay final once CLOSED (`positions_guard`): a settlement correction never edits a position; it
  posts a compensating ledger entry and a `CORRECTION` record.

## Shared liquidity of simulated trades (migrations 0027, 0028 and 0031)

Rule and algorithm: [ADR-007](adr/007-paper-fill-model.md), fill models v2 and v3. All users and portfolios share it.

| | Entries (0028) | Exits (0027) |
| --- | --- | --- |
| Allocations | `entry_ask_allocations` | `exit_bid_allocations` |
| Taken | view `taken_asks` | view `taken_bids` |
| Guard on allocations (replaced by 0031) | `entry_ask_allocations_guard` | `exit_bid_allocations_guard` |
| Guard on fills | `fills_ask_allocation_guard` | `fills_allocation_guard` |
| Lock | `asks:<snapshotId>` | `bids:<snapshotId>` |

The exit side in detail; the entry side is its mirror image:

**`exit_bid_allocations`**
- Which bids an exit was given: one row per order, snapshot and price. Append-only (row trigger, TRUNCATE guard, no
  UPDATE/DELETE grant).
- `exit_bid_allocations_guard` takes the lock of the snapshot and refuses a row that goes beyond the displayed bid less what
  is taken, or whose order is not an AUTHORIZED sell on the same market outcome. Since 0031 it also refuses a price beyond the order's limit,
  more than the order's quantity in total, and a second snapshot for one order. Both guards check the same.

**`taken_bids`** (view): sell fills, plus the allocations of orders in AUTHORIZED, SUBMITTING or UNKNOWN. An order that ends
leaves the view with its status; nothing has to be released.

**`fills_allocation_guard`**: a sell fill must be covered by the order's allocation. Fills from before 0027 are not
touched. An application version from before 0027 can therefore no longer record exits, and one from before 0028 no entries: replace all API and worker
processes together with the migration.

**Numbers.** 0027 was created as 0017 and renamed on 23 December 2026, before it was ever pushed, because PR #10 uses 0017–0026. The content of
both files was left byte for byte as it was, so their comments still say 0017 for what is now 0027. See
[next-build-plan](next-build-plan.md) section 7. Both files replace `apply_app_grants()` with the full list of 0015 plus their tables and views. A comment in
0027 names `trading/sharedBids.ts`; that file is now `trading/sharedBook.ts`.

**`orders.fill_model_version`** (0031): the simulator version an order was authorized under. Required for new orders, immutable, and every fill
must match it (`orders_fill_model_guard`, `fills_model_guard`). NULL only on orders from before 0031.

## Migration numbers

| Numbers | Branch | Content |
| --- | --- | --- |
| 0001–0016 | PR #11 | base of both others |
| 0017–0026 | PR #10 | crypto fundamentals |
| 0027, 0028 | `feat/portfolio-breakdown` | shared bids, shared offers |
| **0029** | `fix/pr10-migrations`, for PR #10 | runtime grants of the merged schema |
| **0030** | `feat/portfolio-breakdown` | the same function as 0029 |
| 0031 | `feat/portfolio-breakdown` | execution integrity |

- **Why two grants files.** `apply_app_grants()` revokes everything and grants one complete list, so the last file that replaces it wins. Each
  branch therefore ends with the same function, holding the list of both; tables that do not exist yet are skipped. Either order of merging
  gives the same schema and access, without a manual step.
- **New table?** Add it to the function in a **new** migration, and to the list in `apps/api/test/runtime-grants.test.ts`. That test compares every
  table, view and column with its intended access, and fails if 0029 and 0030 differ.
- **Files may arrive late.** The runner applies every missing file in the order of numbers, also below the highest one applied.
- **Stop the API and workers while migrating**, and start all of them in the new version. Between 0017 (or 0027) and the last grants file, some
  tables are briefly not accessible.
- **Versions do not mix.** Tested with processes of the older versions (PR #11, and this branch at 0028):

  | Situation | What happens |
  | --- | --- |
  | Older API or worker starts on a newer database | staging and production: it refuses to start (unknown migrations). Local and test: the API refuses, the worker only warns |
  | Newer API or worker starts on an older database | staging and production: it refuses to start (pending migrations). Local and test: the API migrates first |
  | Older API and worker left running during the migration | `/health/ready` answers 503. Entries and exits are refused with 503 (`REPORT_PERSISTENCE_FAILED`): no order, fill or ledger row is written. **The process does not stop by itself** |
  | Order authorized by an older version, executed by a newer one | it expires unfilled and frees its cash |

- **Check a merge** before it happens:
  `cd apps/api && npx tsx scripts/verify-merge-orders.ts <base> <branch A> <branch B> [--data <database>]… [--data-a <database>]…` with a local
  `DATABASE_MIGRATION_URL`. It reads the files from the commits and compares new databases, upgrades and both orders. `--data` names a database at
  the state of the base, `--data-a` one at any state of branch A; only copies are upgraded. For each it compares every earlier row of every table,
  checks that accounts add up, and verifies every report hash. API tests alter two reports and one position on purpose: they are explained only if
  the original verifies once exactly that change is undone. Anything else fails.

## Not yet implemented (deliberately)

- PostgreSQL RLS policies / a Supabase-specific tenancy layer (pending DEC-011, ADR-004 and a deployed
  Supabase project). Current `user_id` scoping, application authorization, grants and cross-tenant
  negative tests are implemented; do not describe these as RLS.
- Research-provider output and the privacy processing inventory (SYN-71).
- Raw high-frequency market data, intentionally excluded from the transactional database.

Forecasts, proposition resolutions and paper settlements are in migration 0012. User forecasts, market
resolution events and market settlements are in 0015. None of these is outstanding schema work.

## Account deletion

Financial and audit tables reference `users` with `ON DELETE RESTRICT`. Account deletion therefore needs a
designed retention / pseudonymisation workflow (SYN-72) rather than a cascade that would destroy audit history.
