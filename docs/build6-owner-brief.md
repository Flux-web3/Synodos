# Build 6 — owner decisions

> **Decided on 22 Dec 2026:** 1 accepted; 2 `paper:exec` stays at 8; 3 `paper:settlement` = 2 where a separate worker runs.
> **Still open:** 4 (proposition ceiling) and 5 (merge). Current status:
> [release handover](ops/build6-release-handover.md). The rest of this page is the evidence behind the decisions.

**22 Dec 2026, for PR #11.** No limit has been set, nothing merged or deployed. All measurements are local
and SYNTHETIC (one 4-vCPU container). Synthetic outcomes test the mechanics only: they say nothing about real forecasting
performance.

| # | Decision | Recommendation | Evidence |
| --- | --- | --- | --- |
| 1 | ADR-005 amendment: paper orders run as durable jobs | **Accept** | strong: tested failure by failure |
| 2 | `paper:exec` limit 4 | **Do not set it yet; keep the default 8** | 4 is best only without database latency |
| 3 | `paper:settlement` limit 2 | **Accept, if a worker process is used** | moderate |
| 4 | Ceiling of 2,500 live propositions | **Accept for a database on the same machine only.** Start a hosted one at 1,000 | 2,500 fell behind at 2 ms of latency |
| 5 | How to merge | Route A of the [merge runbook](ops/build6-merge-runbook.md) | tried in a throwaway copy |

*Changed since the first version of this brief:* it recommended `paper:exec` = 4 and a general ceiling of 2,500. Tests with
added database latency do not support either for a hosted database.

## 1. ADR-005 amendment

**Proposal:** the order and its execution job commit together with the decision report. A job then simulates the order
and records fills, ledger, position and its own acknowledgement in one transaction
([ADR-005](adr/005-execution-placement-and-jobs.md)).

| If accepted | Consequence |
| --- | --- |
| A crash cannot duplicate a fill or lose a recorded one | tested, including killed processes. An order held by a killed process expires unfilled with the default lease ([paper-loop.md](paper-loop.md) §2) |
| The API may answer **202 queued** instead of 201 | every client must poll the report; the web app does |
| A failed recording is retried | the order stays AUTHORIZED; it no longer becomes UNKNOWN with a 500 |
| An order not run within 60 s expires unfilled | `ORDER_AUTHORIZED_TTL_MS`; the reservation is released |
| In worker mode a stopped worker stops paper execution | orders expire; nothing is filled late |

If rejected, PR #11 cannot merge as it is: execution would have to be rebuilt. The paper-only boundary (ADR-010) is the
same either way.

## 2. Queue limits

A limit is how many jobs of a queue may run at once across all processes. Neither queue has its own row today, so both
use the default `'*'` = 8.

### `paper:exec`

**Measured** (queued orders cleared per second by 3 workers × 4 slots, two runs each):

| Added database round trip | Limit 4 | Limit 8 |
| --- | --- | --- |
| none | **198, 217** | 146, 136 |
| 2 ms | 32, 30 | 30, **39** |
| 5 ms | 15, 18 | **27, 24** |
| 20 ms | 5, 5 | **8.5, 7** |

With the API executing its own orders and no added latency, limits 1 and 2 left orders queued (202); from 4 up at most 1 of
120 was.

**Recommended:** keep 8 until it is measured on the hosted database. 4 is not unsafe: at 5 ms it still clears roughly 900
orders within their 60 s deadline. It is reasonable if you want to spare database connections.

**Assumed:** the hosted round trip is 2 ms or more; order bursts are small. There is no real volume to check either.

### `paper:settlement`

**Measured** (longest wait of a paper order while three markets settle, 1 worker × 3 slots):

| Added database round trip | Limit 1 | Limit 2 | Limit 8 |
| --- | --- | --- | --- |
| none | 1.0, 0.9 s | 1.0, 1.0 s | 1.2, 1.7 s |
| 5 ms | 0.2, 0.1 s | 1.0, 1.2 s | **3.3**, 1.2 s |

**Recommended:** 2. One job settles a whole market and holds its slot throughout; at 8, settlements can take every slot
of a worker. Keep it at least 2 below one worker's slots (default 4). Use 1 if order waiting time matters more to you than
settlement speed.

**Assumed:** a dedicated worker with 4 slots. The planned serverless hosting has none (§4).

To apply at deployment, per environment (audited; takes effect at the next claim):
```bash
pnpm --filter @synodos/api admin:jobs set-limit paper:settlement 2
```

## 3. Proposition ceiling

Every live proposition is evaluated once a minute, so N propositions need N ÷ 60 jobs/s.

**Measured** (3 workers × 4 slots, limit 4 per queue):

| Propositions | Needed jobs/s | Added round trip | Jobs/s while work was waiting | Result |
| --- | --- | --- | --- | --- |
| 2,500 | 41 | none | 63 | kept up |
| 2,500 | 41 | 2 ms | 35 | **fell behind** |
| 2,500 | 41 | 5 ms | 25 | **fell behind** |
| 5,000 | 83 | none | 77 | at the limit: 0–4,152 jobs left at the end |
| 10,000 | 167 | none | 83, 92 | **not supported**: waits over 150 s (p95) |

Falling behind was safe in every run: no lost, duplicated or dead jobs, and no fairness violation. Signals arrive late.

**Recommended:** 2,500 only where the database is on the same machine or as fast. For a hosted database start at **1,000**.

**Assumed:** 1,000 is a calculation, not a measurement: 25 jobs/s at 5 ms allows about 1,500, less a third as reserve.

## 4. What is not known

- **No hosted SYNODOS database exists**, so nothing has been measured on one. Plan, stop rules and decision rules:
  [hosted-queue-validation.md](ops/hosted-queue-validation.md).
- **The hosting planned in November runs jobs inside web requests**, without workers, with 2–3 database connections and at most 30 s per
  request. The figures of §2 (worker rows) and §3 do not apply to it. A worker process is
  recommended: [hosting-owner-brief.md](hosting-owner-brief.md).

## 5. Safeguards, failure, rollback

- **Monitoring:** `scripts/db/paper-queue-health.sql` and `admin:jobs status`; thresholds in the
  [validation plan](ops/hosted-queue-validation.md) §4. Nothing sends alerts by itself yet.
- **DEAD `EXECUTE_PAPER_ORDER`:** inspect; do not retry after the deadline.
- **DEAD `SETTLE_MARKET`:** fix the cause, then `admin:jobs retry <id>`: settlement is idempotent. A settlement that waited
  about 12 minutes for an order in flight also ends here.
- **Ledger mismatch** (runbook §9c): treat as an incident (runbook §8).
- **Pause a queue:** set its limit to 0. Paused settlement waits safely. Paused execution makes new orders answer 202
  and expire after 60 s.
- **Inline mode:** an order left queued is only picked up by the next pipeline run (every 60 s by default), about as long
  as its deadline, so it may expire.
- **Undo a limit:** set the previous value (8). Running jobs are never interrupted.
- **Undo the release:** migrations 0015 and 0016 are forward-only, and the PR #9 build refuses to start on the upgraded
  database. Going back means a corrective release, or restoring the backup taken before migrating (which loses later
  data). So back up first.
