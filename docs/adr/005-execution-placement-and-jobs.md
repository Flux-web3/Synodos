# ADR-005 — Execution placement and durable jobs

**Status:** Proposed · **Traceability:** Platform Architecture 3 Nov §5, §14

## Decision (Sprint 0)
* Paper execution runs **in-process in the API** behind an `ExecutionPort` interface, synchronously after the report transaction commits.
* The durable intent is the `orders` row in `AUTHORIZED` state, written in the same transaction as the Trade Decision Report. If the process dies between commit and simulation, the order remains `AUTHORIZED` and is visible for reconciliation; it is never silently dropped or resubmitted under a new id.
* No Redis, no Supabase Queues (Public Alpha), no Render Workflows yet.

## Next step (Sprint 1–2)
Move the simulator to a Render Background Worker that claims `AUTHORIZED` orders with `FOR UPDATE SKIP LOCKED` leases, bounded retries and a dead-letter state. Report assembly / narrative jobs move to an outbox consumed by a worker or Render Workflow.
