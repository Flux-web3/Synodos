# ADR-005 — Execution placement and durable jobs

**Status:** Proposed · **Traceability:** Platform Architecture 3 Nov §5, §14

## Decision (Sprint 0)
* Paper execution runs **in-process in the API** behind an `ExecutionPort` interface, synchronously after the report transaction commits.
* The durable intent is the `orders` row in `AUTHORIZED` state, written in the same transaction as the Trade Decision Report. If the process dies between commit and simulation, the order remains `AUTHORIZED` and is visible for reconciliation; it is never silently dropped or resubmitted under a new id.
* Current implementation uses the PostgreSQL outbox/jobs path; it does not use or require Redis, Supabase Queues, Render Workflows, a separate Render worker or a paid external queue/scheduler.

## Amendment — 22 Nov 2026 (finding D5)
* A **stale-order reconciler** (`trading/reconciler.ts`) closes the crash window: stale `AUTHORIZED` orders are
  `EXPIRED` (never submitted; reservation released; report reverted), `UNKNOWN` orders without fills become
  `FAILED`, `UNKNOWN` with fills are left for manual review. Row locks + `SKIP LOCKED` make it idempotent and safe
  from several processes. It runs in the API process (startup + `RECONCILE_INTERVAL_MS`).
* `transitionOrder` now locks the row and verifies the actual current status (`OrderStateConflictError`), so a
  late execution result cannot overwrite a reconciled order.

## Superseding implementation update — 24 November 2026

The earlier proposal to move the simulator to a Render Background Worker and Render Workflow is superseded by the current Vercel + Supabase + GitHub target in ADR-014 and the implementation in PR #5. PR #5 now uses a PostgreSQL `jobs` outbox with `FOR UPDATE SKIP LOCKED` claims, bounded retries/backoff, dead-letter state, dedupe keys and idempotent effects. It is triggered by the API server timer, a throttled serverless `maybeRun()` and the bearer-authenticated `/internal/pipeline` route. No Render worker, external queue or paid scheduler is part of the current implementation.

**Known follow-up from the PR #5 review:** jobs currently use a fixed 60-second lease without heartbeat; acknowledgements use `locked_by` without a per-claim token; shutdown does not gracefully drain in-flight work; and one generation job covers all propositions. Add lease heartbeat, per-claim ownership token, graceful drain and bounded per-proposition fan-out before increasing workload or relying on the worker for production-scale operation. The current idempotency constraints protect persisted effects, but duplicate work and same-worker stale-ack risk remain. See `docs/signal-to-paper-mvp.md` §5.2. DEC-011 remains Open and no hosted worker has been deployed.
