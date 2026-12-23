# ADR-005 — Execution placement and durable jobs

**Status:** **Accepted by the owner, 22 Dec 2026**, as amended in Build 6: paper orders execute as background jobs and
the API may answer "queued" (202). Accepting it approves neither a merge nor a deployment
**Earlier:** proposed in Sprint 0 · amended 22 Nov 2026 (D5) · amended 30 Nov 2026 (Build 6: durable paper execution) ·
22 Dec 2026: resolution re-check inside the fill transaction
**Traceability:** Platform Architecture 3 Nov §5, §14; SYN-56

## Decision (current, Build 6)
* Paper execution is a **durable job** (`EXECUTE_PAPER_ORDER`) on the existing PostgreSQL `jobs` outbox
  (ADR-015/ADR-016 lease protocol). There is no second scheduler, queue product or outbox.
* The **durable intent** is the AUTHORIZED order **plus** its execution job. Both are written in Transaction A,
  together with the Trade Decision Report, frozen snapshot and forecast. Report-before-submission is
  unchanged: no committed report, no job, no execution.
* **The handler executes from the frozen inputs** in the job payload: order, book snapshot id, capability
  profile and fee schedule. Fills, ledger entries, position, report events **and the job acknowledgement**
  commit in one fenced transaction.
  - At-least-once delivery has exactly-once effects. `transitionOrder` re-checks the order's status under a
    row lock; `UNIQUE (order_id, sequence)` guards fills; the lease fence and in-transaction acknowledgement
    do the rest.
* **Fail closed:**
  - an order not executed within `ORDER_AUTHORIZED_TTL_MS` is EXPIRED, never filled on a stale book;
  - so is an order whose market received a resolution event. This is checked before simulating and again in
    the fill transaction, under a per-market lock shared with every other fill and exclusive to resolution
    appends, so a fill can never commit after a resolution;
  - frozen inputs that do not match the order fail the order.
* **Placement:**
  - With `INTEL_PIPELINE_MODE=worker`, only the dedicated worker executes; the API answers 202 and the
    report page polls.
  - Otherwise the API expedites the job it just enqueued, through the **same** claim path (queue advisory
    lock, hard per-queue limit, lease, fence). If it cannot claim (queue busy or at capacity, database
    trouble), it answers 202 and the job stays durable.
* **Retries:** bounded exponential backoff (5 s … 5 min), at most 5 attempts, then a visible DEAD job. The
  stale-order reconciler then expires the order and releases its reservation.
* **A killed process is different from a failed attempt.** Its job waits for the lease to end (`WORKER_LEASE_MS`), not
  for the backoff. With the default lease (60 s, equal to the order deadline) that is too late to fill: the order
  **expires unfilled**. Details: [paper-loop.md](../paper-loop.md) §2.

## History
* **Sprint 0:**
  - paper execution ran in-process, synchronously after the report transaction committed;
  - the durable intent was the AUTHORIZED order alone;
  - no Redis, Supabase Queues or Render Workflows.
* **22 Nov 2026 (D5):**
  - a stale-order reconciler (`trading/reconciler.ts`) expired stale AUTHORIZED orders and failed UNKNOWN
    orders without fills;
  - `transitionOrder` started verifying the actual current status under a row lock.

  Both remain in force. The API can no longer produce UNKNOWN; the reconciler still resolves legacy UNKNOWN
  rows.
* **Build 6:** the "next step" recorded in Sprint 0 (a worker claiming AUTHORIZED orders with SKIP LOCKED
  leases, bounded retries and a dead-letter state) is implemented as above. Report assembly and narrative
  jobs remain synchronous; no narrative generator exists.

## Consequences
* **A changed failure contract (deliberate):** a recording failure after simulation is now a retried job with
  the order still AUTHORIZED (202), not UNKNOWN + RECONCILIATION_REQUIRED + 500. Nothing was committed, so
  AUTHORIZED is the honest state.
* **Clients must accept 202** and poll the report. The web app does.
* **Capacity:** execution capacity is governed by `queue_limits` (`paper:exec`). Its production sizing is an
  owner decision, taken on 22 Dec 2026: `paper:exec` 8, and `paper:settlement` 2 where a separate worker runs
  ([handover](../ops/build6-release-handover.md) §3). Nothing has been applied to any environment.
* **No live path:** live execution still needs a new ADR superseding ADR-010. The no-live-path test asserts
  that only the paper job handler calls the execution port.
