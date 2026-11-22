# Database schema and migrations

PostgreSQL 16, vendor-portable (runs locally, on Supabase or on Render PostgreSQL — see ADR-004).
Migrations live in `apps/api/migrations` and are applied in filename order by `apps/api/src/db/migrate.ts`.

## Migration rules

- Each file runs in its own transaction and is recorded in `schema_migrations` with its SHA-256.
- An applied migration whose content changes **aborts** the run (tested). Fix forward with a new file.
- A PostgreSQL advisory lock prevents concurrent runners.
- Local/test: the API applies migrations at startup. Staging/production: run `pnpm db:migrate` as an explicit
  release step; the server does not migrate itself there.

| # | File | Purpose |
| --- | --- | --- |
| 0001 | `0001_foundation.sql` | `forbid_mutation()` helper; `audit_events` (append-only) |
| 0002 | `0002_identity.sql` | `users`, `sessions` (token hash only), `password_reset_tokens`, `user_settings` |
| 0003 | `0003_reference_data.sql` | `venues`, versioned `venue_data_rights_policies`, `capability_profiles`, `fee_schedules`; `markets`; `market_snapshots` |
| 0004 | `0004_strategy_research_risk.sql` | `strategies`, `strategy_versions`, `research_runs`, `evidence_items`, per-user versioned `risk_policies` |
| 0005 | `0005_trading.sql` | `portfolios`, `trade_decisions`, `trade_reports`, `trade_report_versions`, `trade_report_events`, `orders`, `order_events`, `fills`, `positions`, `ledger_entries`, `trade_report_exports` |
| 0006 | `0006_truncate_guards.sql` | Statement-level TRUNCATE guards on all append-only tables |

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
| Risk reservations | `orders.reserved_amount` counted for AUTHORIZED / SUBMITTING / UNKNOWN orders | concurrency test |

## Main entities

- **trade_decisions** — every evaluated candidate (ALLOW or REJECT) with reason codes, risk-policy version,
  the full evaluation and the original request. Rejected candidates never become reports or orders.
- **trade_reports** — one per trade lifecycle; status `PENDING_EXECUTION → OPEN | UNFILLED → CLOSING → CLOSED`
  (also `FAILED`, `RECONCILIATION_REQUIRED`). Holds only lifecycle pointers plus the frozen snapshot hash.
- **trade_report_versions** — v1 is the immutable pre-trade snapshot (`DecisionSnapshot`, schema `tdr-snapshot-v1`).
- **trade_report_events** — append-only timeline, sequenced per report, tagged `PRE_TRADE | EXECUTION | POST_TRADE`.
- **orders / order_events** — lifecycle per Notion 03 state machine; every transition recorded with actor and correlation id.
- **fills** — immutable, `simulated = true`, with fill-model version and the book snapshot used.
- **ledger_entries** — signed cash deltas; one row per trade notional and one per fee component; realized P&L on sells.
  Balances are `SUM()` projections, never stored.

## Not yet in the schema (deliberately)

RLS policies (pending DEC-011, ADR-004), settlement postings (no resolution flow yet), research provider
output, privacy processing inventory (SYN-71), raw high-frequency market data (out of the transactional path).

## Account deletion

Financial and audit tables reference `users` with `ON DELETE RESTRICT`. Account deletion therefore needs a
designed retention / pseudonymisation workflow (SYN-72) rather than a cascade that would destroy audit history.
