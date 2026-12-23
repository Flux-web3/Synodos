# ADR-016 — Job lease protocol, fenced writes and per-proposition fan-out

**Status:** Proposed (stacked on PR #5) · **Amends:** ADR-015 · **Traceability:** Build 3 Workstreams B–D

## Context
ADR-015 introduced a PostgreSQL job outbox claimed with `FOR UPDATE SKIP LOCKED` and a fixed lock
timeout. Build 3 grows the synthetic universe from 6 to 2,500+ propositions and adds a dedicated worker.
Three problems follow:
1. A worker whose lock expires (GC pause, slow provider, crash) could still acknowledge or write after
   another worker reclaimed the job, so effects could be applied twice or out of order.
2. One "evaluate everything" job does not scale: a single failure retries the whole universe and
   nothing bounds work per venue or per data source.
3. Operators had no safe way to see or retry failed work.

## Decision
1. **Lease = token + expiry.**
   - Every claim sets a new random `lease_token`, `locked_until = now + lease` and `heartbeat_at`.
   - The running job renews by heartbeat (lease/3) only while the token matches and the lease is live.
   - A failed renewal aborts the handler (`AbortSignal`).
2. **Fenced writes.**
   - Every handler write transaction first calls `fence(tx)`: `SELECT … FOR SHARE` on the job row with
     the token and an unexpired lease. A lost lease raises `LeaseLostError` and the transaction rolls back.
   - `finishJob` / `releaseJob` are token-checked. A stale worker's acknowledgement changes nothing
     (`STALE`).
3. **Recovery.**
   - Expired RUNNING jobs are reclaimable with a fresh token.
   - A job that expires on its last attempt goes to DEAD (`LEASE_EXPIRED`) rather than staying RUNNING.
4. **Outcomes.**
   - Deterministic capped backoff: 5 s·2^(n−1), maximum 5 min.
   - `PermanentJobError` and validation errors go straight to DEAD.
   - Deferral ("upstream not ready") does not consume an attempt. It is capped at 50 deferrals and demotes
     priority so it cannot starve other work.
   - Stored errors are redacted (no connection strings or `password=` style values).
5. **Fan-out.**
   - The pipeline is SYNC_CATALOG (paged with continuation jobs and a checkpoint) → INGEST_OBSERVATIONS →
     one INGEST_INSTRUMENT per instrument (queue `source:<id>`) → COMPUTE_FEATURES → PLAN_EVALUATION →
     one EVALUATE_PROPOSITION per proposition (queue `category:<x>`), then lifecycle, alerts, exits,
     settlement, scoring and purge.
   - Every enqueue is idempotent by dedupe key (per proposition and time bucket).
   - Evaluation takes a per-proposition advisory lock and the lease fence, so two workers evaluating the
     same proposition produce one signal version.
6. **Fairness and backpressure.**
   - Claims rank candidates per queue and interleave them round-robin within a priority level.
   - A queue already running `WORKER_QUEUE_RUNNING_CAP` jobs receives no more. This is a soft cap: two
     claimers can briefly exceed it by one batch.
   - Within a process, `KeyedLimiter` bounds provider calls per venue/source and globally. There is no
     unbounded `Promise.all` over the universe.
   - Planning stops when queued evaluations reach `INTEL_MAX_QUEUED_EVALUATIONS`, records this in its
     checkpoint and resumes on the next tick.
7. **Runtime.**
   - `src/worker.ts` is a dedicated process: claim loop, heartbeats into `worker_heartbeats`, loopback-only
     `/live` and `/ready`, and drain on SIGTERM/SIGINT (stop claiming, wait for the grace period, release
     still-held jobs without consuming the attempt).
   - The API can run the same handlers inline (serverless/single process) or schedule only
     (`INTEL_PIPELINE_MODE=worker`).
8. **Operations.**
   - `admin:jobs` CLI: status, dead, retry, retry-dead. Retries are validated, idempotent and audited,
     and output never includes payloads.
   - There is deliberately no HTTP retry endpoint.
   - `/internal/ops/status` is CRON_SECRET-protected. User routes expose no job data.
9. **Retention.**
   - The runtime role may DELETE only SUCCEEDED jobs past retention: enforced by a row trigger and a
     no-truncate trigger, and verified by lockdown R4 and four real-row runtime-negative probes.
   - DEAD jobs, audit and append-only history are never purged.

## Consequences
- At-least-once delivery remains. Handlers must stay idempotent; dedupe keys, content hashes and
  ON CONFLICT make that true today.
- A stuck handler that keeps heartbeating keeps its lease. The grace period and the operator CLI are the
  controls; there is no forced kill.
- ~~The fairness cap is soft.~~ **Superseded by the Build 4 amendment below:** the cap is a hard,
  database-enforced invariant.
- Evidence:
  - `apps/api/test/platform.test.ts`: lease, fence, stale acknowledgement, competing claimers, fairness,
    backoff, DLQ CLI, graceful drain, a SIGKILLed child worker, purge guard, backpressure, concurrent
    evaluation.
  - Mutation checks in `docs/multi-market-platform.md` §9.

## Build 4 amendment (25 Nov 2026) — hard per-queue concurrency limit
**Defect found.** The Build 3 claim counted RUNNING jobs inside the claiming statement's snapshot. Claimers
with different kind filters or process caps could each see the same count and together exceed the cap
(reproduced: 11 running against a cap of 4).

**Decision.** Per-queue concurrency is a hard invariant held in PostgreSQL (no Redis, no new service):
1. Limits live in `queue_limits` (migration 0014): a row per queue, falling back to `'*'` (seeded at 8).
   No `'*'` row means limit 0 — **fail closed**. A process's own `perQueueRunning` can only be stricter.
2. Each claim runs in one transaction per call. For every candidate queue it takes
   `pg_try_advisory_xact_lock(hashtextextended('jobq:'||queue, 0))`. If another claimer holds it the queue
   is skipped this round (`QUEUE_BUSY`) — never waited on, so claimers cannot deadlock or convoy.
3. Under the lock it re-counts **live** RUNNING jobs (`locked_until >= now`); expired leases free their slot
   (crash recovery) and are re-claimed through the normal lease path with a new token.
4. Free capacity = `min(limit − running, due)`, allocated round-robin across queues up to the batch size, so
   a high-volume queue cannot take capacity a low-volume queue can use.
5. Rows are taken `FOR UPDATE SKIP LOCKED` inside the locked queue; duplicates resolve to one winner.
6. Every call reports a reason per queue: `CLAIMED`, `QUEUE_AT_CAPACITY`, `QUEUE_BUSY`, `BATCH_FULL`,
   `NO_DUE_JOBS`. The worker exposes the last reasons in `status()`; `/internal/ops/status` adds running, due,
   limit and oldest wait per queue.
7. `setQueueLimit` (CLI `jobs set-limit <queue|*> <n>`, 0–1000) takes the same queue lock, writes an
   append-only `queue_limit_events` row and an audit event. Lowering a limit never pre-empts running jobs;
   new claims wait until running falls below it.

**Evidence.** `apps/api/test/fairness.test.ts` runs real child processes (`test/fixtures/claim-loop.ts`)
against an isolated database with a deferred constraint trigger that records any commit leaving a queue
over its limit. Ten scenarios: contention on one queue; several queues; crash after reservation and lease
expiry; stale release; duplicates and retries; saturation; high- vs low-volume; limit change while pending;
missing default; crash after side effects without duplicate signal versions. Mutations MB1 (lock removed),
MB2 (shared limit ignored) and MB3 (running not counted) are all killed — see `docs/build4-hardening.md`.

**Trade-off.** One extra transaction and advisory lock per candidate queue per claim. Measured in the
Build 4 stress profile (`docs/perf/README.md`).
