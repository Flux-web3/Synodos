# ADR-005 — Execution placement and durable jobs

**Status:** Proposed · **Traceability:** Platform Architecture 3 Nov §5, §14

## Decision (Sprint 0)
* Paper execution runs **in-process in the API** behind an `ExecutionPort` interface, synchronously after the report transaction commits.
* The durable intent is the `orders` row in `AUTHORIZED` state, written in the same transaction as the Trade Decision Report. If the process dies between commit and simulation, the order remains `AUTHORIZED` and is visible for reconciliation; it is never silently dropped or resubmitted under a new id.
* No Redis, no Supabase Queues (Public Alpha), no Render Workflows yet.

## Amendment — 22 Nov 2026 (finding D5)
* A **stale-order reconciler** (`trading/reconciler.ts`) closes the crash window: stale `AUTHORIZED` orders are
  `EXPIRED` (never submitted; reservation released; report reverted), `UNKNOWN` orders without fills become
  `FAILED`, `UNKNOWN` with fills are left for manual review. Row locks + `SKIP LOCKED` make it idempotent and safe
  from several processes. It runs in the API process (startup + `RECONCILE_INTERVAL_MS`).
* `transitionOrder` now locks the row and verifies the actual current status (`OrderStateConflictError`), so a
  late execution result cannot overwrite a reconciled order.

## Next step (next milestone — see docs/next-sprint-plan.md)
Move the simulator to a Render Background Worker that claims `AUTHORIZED` orders with `FOR UPDATE SKIP LOCKED` leases, bounded retries and a dead-letter state. Report assembly / narrative jobs move to an outbox consumed by a worker or Render Workflow.
