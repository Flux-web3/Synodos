# Build 6 — owner decisions, limits and merge plan

**Prepared 22 Dec 2026 for PR #11.** Everything here is a recommendation. No decision has been taken, no limit set,
and nothing merged or deployed. All figures are local and SYNTHETIC (one 4-vCPU container), not hosted capacity.
Synthetic outcomes test the mechanics only: they say nothing about real forecasting performance.

| # | Decision | Recommendation |
| --- | --- | --- |
| 1 | ADR-005 amendment: paper orders run as durable jobs | Accept |
| 2 | `paper:exec` limit | 4 |
| 3 | `paper:settlement` limit | 2 |
| 4 | Operating envelope | up to 2,500 live propositions; 10,000 is not supported |
| 5 | Merge method for the stack | merge commits, in the order of §5 |

## 1. ADR-005 amendment

**Proposal:** the order and its execution job commit together with the decision report. A job then simulates the order
and records fills, ledger, position and its own acknowledgement in one transaction
([ADR-005](adr/005-execution-placement-and-jobs.md)).

| If accepted | Consequence |
| --- | --- |
| A crash cannot lose or duplicate a fill | tested: crash before, during and after commit; stale worker |
| The API may answer **202 queued** instead of 201 | every client must poll the report; the web app does |
| A failed recording is retried | the order stays AUTHORIZED; it no longer becomes UNKNOWN with a 500 |
| An order not run within 60 s expires unfilled | `ORDER_AUTHORIZED_TTL_MS`; the reservation is released |
| In worker mode a stopped worker stops paper execution | orders expire; nothing is filled late |

If rejected, PR #11 cannot merge as it is: execution would have to be rebuilt. The paper-only boundary (ADR-010) is the
same either way.

## 2. Queue limits

A limit is how many jobs of a queue may run at once across all processes. Neither queue has its own row today, so both
use the default `'*'` = 8. A process also never exceeds `WORKER_QUEUE_RUNNING_CAP` (8) in worker mode.

**Evidence:** `apps/api/scripts/load/paper-queue-bench.ts`, raw `perf/results/paper-queues.json`. Each cell ran twice.

| Limit | Worker mode: 240 queued orders, 3 workers × 4 slots (jobs/s) | Inline mode: orders of 120 left queued, 4 clients | same, 16 clients |
| --- | --- | --- | --- |
| 1 | 57, 81 | 7, 9 | 38, 46 |
| 2 | 145, 127 | 0, 0 | 8, 12 |
| **4** | **198, 217** | **0, 0** | **0, 0** |
| 8 | 146, 136 | 0, 0 | 0, 1 |
| 12 (worker) / 16 (inline) | 168, 185 | 0, 0 | 0, 1 |

| Settlement limit (1 worker × 3 slots, 3 markets, 1,200 positions) | Reports/s | Longest wait of a paper order arriving meanwhile |
| --- | --- | --- |
| 1 | 189 (first settlement), 274 | 1.0 s, 0.9 s |
| **2** | **316, 319** | **1.0 s, 1.0 s** |
| 8 | 493, 419 | 1.2 s, 1.7 s |

- **`paper:exec` = 4.** Nothing was gained above 4, and below it users get 202s. One second of waiting is the worker's
  poll interval, not queueing.
- **`paper:settlement` = 2.** One job settles a whole market and holds its slot throughout. At 8, settlements can take
  every slot of a worker and paper orders wait for them. Keep this limit at least 2 below the slots of one worker
  (default 4).
- **What is not known:** hosted database latency, and real order volume (there is none). Re-measure on the hosted
  database before relying on these numbers.

To apply after your decision, per environment (audited; takes effect at the next claim):
```bash
pnpm --filter @synodos/api admin:jobs set-limit paper:exec 4
pnpm --filter @synodos/api admin:jobs set-limit paper:settlement 2
```

## 3. Safeguards, monitoring, failure, rollback

**Watch** `admin:jobs status` (or `/internal/ops/status`). Nothing alerts on these automatically yet; the thresholds
are proposals.

| Signal | Act when | Action |
| --- | --- | --- |
| `paper:exec` oldest wait | over 10 s (orders expire at 60 s) | check that a worker is running, then its database latency |
| DEAD `EXECUTE_PAPER_ORDER` | any | inspect; do not retry after the deadline |
| `paper:settlement` oldest wait | over 5 min | check for `DEFERRED:EXECUTION_IN_FLIGHT` or a DEAD job |
| DEAD `SETTLE_MARKET` | any | fix the cause, then `admin:jobs retry <id>`: settlement is idempotent |
| ledger check (runbook §9c) | any mismatch | treat as an incident (runbook §8) |

- **Pause a queue:** set its limit to 0. Paused settlement waits safely. Paused execution makes new orders answer 202
  and expire after 60 s.
- **Inline mode:** an order left queued is only picked up by the next pipeline run (every 60 s by default), about as long
  as its deadline, so it may expire. On serverless, runs also need traffic. Prefer worker mode if 202s appear.
- **Undo a limit:** set the previous value (8). Running jobs are never interrupted.
- **Undo the release:** migrations 0015 and 0016 are forward-only, and the PR #9 build refuses to start on the upgraded
  database. After migration, going back means a corrective release, or restoring the backup taken before migrating
  (which loses later data). So back up first.

## 4. Operating envelope

Every live proposition is evaluated once a minute, so N propositions need N ÷ 60 jobs/s. Measured with 3 workers × 4
slots, a limit of 4 per queue and injected faults:

| Propositions | Needed jobs/s | Measured | Verdict |
| --- | --- | --- | --- |
| 2,500 | 42 | backlog cleared between cycles (0–435 left at the end) | recommended ceiling |
| 5,000 | 83 | 77 jobs/s under backlog on Build 6; 0–4,152 left at the end | at the limit: do not plan for it |
| 10,000 | 167 | 83 and 92 jobs/s under backlog on Build 6; queue wait p95 over 150 s | **not supported** |

At 10,000 the system stayed correct (no fairness or duplicate violations, no dead jobs) but fell steadily behind. That is
a safe overload, not capacity. Going past 2,500 needs more workers or higher limits, measured first on the target
database.

## 5. Merge plan

Checked against GitHub on 22 Dec 2026. The chain is linear: each PR's base is the exact head of the one before.

| Order | PR | Head | Base now | Hosted CI on that head |
| --- | --- | --- | --- | --- |
| 1 | #4 | `4e93100` | `main` | passed (run 45290221619) |
| 2 | #5 | `02f67e5` | #4's branch | passed (45456750761) |
| 3 | #7 | `1dd873a` | #5's branch | passed (45564381620) |
| 4 | #8 | `b6baf8a` | #7's branch | passed (45995599045) |
| 5 | #9 | `4249714` | #8's branch | passed (46308625759) |
| 6 | #11 | see the PR | #9's branch | **has not run** |

- **PR #11's base is right today.** It shows only Build 6. After #9 merges, change the base to `main`.
- **Change each base by hand.** Merged branches are not deleted automatically here, so GitHub will not move the bases.
  Merging a PR while it still targets the previous branch would **not** reach `main`.
- **Use merge commits.** A trial merge in this order was conflict-free, and after each step the tree equalled that PR's
  head. With squash merges the second PR already conflicts.
- **For each PR:**
  1. set its base to `main`; the file list must not change;
  2. confirm CI passed on the exact head;
  3. merge with a merge commit;
  4. wait for `main`'s own CI to finish before the next one, because a new push cancels the run in progress.
- **Nothing enforces this.** `main` has no branch protection, and none of the six PRs has a review. Consider requiring
  the three CI jobs.
- **Before the first merge,** check that no hosting project deploys `main` automatically (not visible from here).
- **Outside the stack:** #6 (docs, on #5) conflicts with the finished stack in `next-sprint-plan.md`; decide whether to
  close or rework it. #10 is a separate draft and already conflicts with #11's branch.

## 6. Running CI once billing is fixed

GitHub starts no job for PR #11: "recent account payments have failed or your spending limit needs to be increased".
Changing the code cannot fix that.

1. The account owner settles the payment or raises the limit under *Billing & plans*.
2. PR #11 → **Checks** → the newest CI run → **Re-run all jobs**. Or `gh run rerun <run id>`. GitHub allows this for 30
   days after a run was created; later, use `gh workflow run ci.yml --ref feat/build6-close-paper-loop`.
3. Check that the run's commit is the PR head, that every job shows steps and a runner, and that all three jobs passed:
   quality, secret scan, end-to-end. A job with 0 steps did not run.
4. A changed base does not start CI by itself. After moving PR #11 to `main`, start it with the `gh workflow run` command
   above.
