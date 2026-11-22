# ADR-013 — Trade Decision Report persistence and immutability

**Status:** Proposed · **Traceability:** FR-066–073; Notion 13; Notion 03 §Trade reporting

## Decision
1. Evaluation (market snapshot, data-rights check, capability validation, EV/cost calculation, sizing, risk) is deterministic and produces a `DecisionSnapshot` (zod-validated).
2. If risk rejects: a `trade_decisions` row with reason codes is written (decision log). No report, no order.
3. If risk allows: **one transaction** inserts `trade_decisions`, `trade_reports` (status `PENDING_EXECUTION`), `trade_report_versions` (v1 = frozen snapshot + SHA-256 of canonical JSON), `trade_report_events` (`TradeReportCreated`, `TradeReportEntrySnapshotFrozen`), `orders` (`AUTHORIZED`), `order_events`, `audit_events`. **Only after commit** is the order passed to the execution port. Any failure in this transaction aborts the trade before submission (tested by fault injection).
4. Fills, order transitions, position and ledger postings and report events (`TradeReportFirstFill`, `TradeReportPartialFill`, `TradeReportClosed`, …) are written in a second transaction. Report status moves `PENDING_EXECUTION → OPEN | UNFILLED` and later `CLOSING → CLOSED`.
5. Immutability: `trade_report_versions` and `trade_report_events` reject UPDATE/DELETE at the DB level. The report header row holds only status/lifecycle pointers; corrections are new events.
6. Financial fields (P&L, fees) are derived from `fills` and `ledger_entries`, never from narrative text. No LLM is involved anywhere in the path; a narrative field is reserved with status `NOT_REQUESTED`.
7. Verification: `GET /reports/:id` recomputes the snapshot hash and returns `integrity: VERIFIED | MISMATCH`.
