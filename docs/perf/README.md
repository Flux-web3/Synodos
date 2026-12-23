# Load and performance evidence (Workstream J)

**Harness:** `apps/api/scripts/load/harness.ts`. Run it with `pnpm --filter @synodos/api load -- --profile small|medium|large|stress`.

**Scope of these numbers:**
- LOCAL ONLY: one container (4 vCPU, Node v22.23.5) and a local PostgreSQL 16.
- The data is the SYNTHETIC universe on a fixed clock (`2026-12-03T09:00:30.000Z`), so runs are reproducible.
- They describe this machine only. They say nothing about hosted capacity, network latency or real data volumes.

**Method:**
- Each variant builds a fresh disposable `*_load_test` database.
- It then runs the production job handlers to completion: catalogue → ingestion fan-out → features → planning → per-proposition evaluation → alerts, lifecycle, settlement and scoring.
- **Baseline:** row-by-row observation inserts, one job at a time.
- **Optimized:** batched inserts (`unnest`, 500 rows per statement) and 8 concurrent jobs with per-queue fairness.

**Profiles** are `<propositions>/<API reads>`:
- small 50/100;
- medium 500/1000;
- large 2500/5000;
- stress 10000/10000 (optional; not run here).

## Pipeline (time to drain all work)

| Profile | Variant | Wall time | Jobs | Jobs/s | Dead | Propositions | Listings | Instruments | Observations | Signal versions | DB size |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| small | baseline | 3.1 s | 113 | 36.2 | 0 | 56 | 96 | 14 | 3744 | 121 | 16 MB |
| small | optimized | 1.4 s | 113 | 82.5 | 0 | 56 | 96 | 14 | 3744 | 121 | 16 MB |
| medium | baseline | 17.1 s | 733 | 42.9 | 0 | 501 | 870 | 65 | 17225 | 1041 | 36 MB |
| medium | optimized | 8.0 s | 733 | 91.7 | 0 | 501 | 870 | 65 | 17225 | 1041 | 36 MB |
| large | baseline | 76.7 s | 3595 | 46.9 | 0 | 2481 | 4317 | 305 | 80016 | 5144 | 120 MB |
| large | optimized | 37.2 s | 3595 | 96.5 | 0 | 2481 | 4317 | 305 | 80016 | 5144 | 126 MB |

**Speed-up, optimized vs baseline:** small 2.3×, medium 2.1×, large 2.1×.

**Outcomes are identical in both variants:** same row counts, zero dead jobs, zero unfinished jobs.

**Where the time goes:** per-kind totals come from `job_kind_stats`. Summed job time exceeds wall time under concurrency.
- small: INGEST_INSTRUMENT 14 runs, max 446 ms; EVALUATE_PROPOSITION 54 runs, max 89 ms; COMPUTE_FEATURES 14 runs, max 162 ms
- medium: INGEST_INSTRUMENT 65 runs, max 567 ms; EVALUATE_PROPOSITION 479 runs, max 108 ms; COMPUTE_FEATURES 65 runs, max 191 ms
- large: INGEST_INSTRUMENT 305 runs, max 559 ms; EVALUATE_PROPOSITION 2371 runs, max 98 ms; COMPUTE_FEATURES 305 runs, max 237 ms

## API reads (optimized database, in-process, 16 concurrent)

Requests cycle through six endpoints:
- three walk pages with keyset cursors: propositions, category filter, search;
- two walk signal pages: history and live;
- one opens proposition detail.

Latencies are server-side: Fastify, the rights evaluation and PostgreSQL. There is no network hop.

| Profile | Requests | Req/s | p50 | p95 | p99 | max | Non-200 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| small | 100 | 348 | 41.7 ms | 81.7 ms | 119.1 ms | 119.1 ms | 0 |
| medium | 1000 | 474 | 27.4 ms | 66.8 ms | 85.9 ms | 203.3 ms | 0 |
| large | 5000 | 333 | 39.4 ms | 99.2 ms | 120.1 ms | 166.6 ms | 0 |

Per endpoint at the large profile (p50 / p95):
- `propositions:page`: 26.9 / 43.9 ms
- `propositions:category`: 26.4 / 43 ms
- `propositions:search`: 26.4 / 44.4 ms
- `propositions:detail`: 55.7 / 93.8 ms
- `signals:history-page`: 70.7 / 111.1 ms
- `signals:live`: 72.5 / 114.5 ms

## Index justification: EXPLAIN (ANALYZE, BUFFERS)

Each plan is measured with the index, then with it dropped inside a rolled-back transaction. Columns show execution time and shared buffers hit.

| Index | Purpose | small with / without | medium with / without | large with / without | Large plan with index |
| --- | --- | --- | --- | --- | --- |
| `propositions_discovery_idx` | Discover first page (keyset order) | 0.05 ms (6) / 0.04 ms (6) | 0.04 ms (25) / 0.25 ms (51) | 0.04 ms (3) / 1.41 ms (249) | Limit → Index Only Scan(propositions_discovery_idx) |
| `propositions_category_idx` | Discover filtered by category | 0.04 ms (6) / 0.03 ms (6) | 0.04 ms (26) / 0.21 ms (51) | 0.04 ms (7) / 0.15 ms (121) | Limit → Index Only Scan(propositions_category_idx) |
| `(none)` | Full-text search as the API runs it (no dedicated index: filtered keyset scan) | 0.05 ms (6) / n/a | 0.28 ms (51) / n/a | 1.09 ms (249) / n/a | Limit → Sort → Seq Scan |
| `signals_feed_idx` | Signal feed keyset order | 0.04 ms (24) / 0.12 ms (11) | 0.04 ms (27) / 0.3 ms (36) | 0.05 ms (27) / 1.32 ms (152) | Limit → Index Scan(signals_feed_idx) |
| `jobs_claim_idx` | Job claim candidates (20,000 queued jobs inserted for the measurement, rolled back) | 0.05 ms (6) / 8.82 ms (395) | 0.08 ms (16) / 4.54 ms (432) | 0.16 ms (48) / 4.86 ms (599) | Limit → Index Only Scan(jobs_claim_idx) |
| `venue_listings_proposition_idx` | Listings of one proposition | 0.04 ms (10) / 0.03 ms (10) | 0.04 ms (6) / 0.18 ms (73) | 0.03 ms (7) / 0.21 ms (84) | Index Only Scan(venue_listings_proposition_idx) → Limit → Index Only Scan(propositions_pkey) |
| `contract_matches_listing_idx` (removed) | Latest contract match for a listing version (oldest listing: worst case for a pkey scan) | 0.03 ms (5) / 0.02 ms (5) | 0.03 ms (6) / 0.02 ms (6) | 0.06 ms (6) / 0.02 ms (6) | Limit → Sort → Nested Loop |
| `(none)` | Latest feature snapshot per instrument (served by the primary key, scanned backward) | 0.03 ms (7) / n/a | 0.03 ms (4) / n/a | 0.04 ms (6) / n/a | Limit → Limit → Index Only Scan(instruments_pkey) |

### Conclusions
- **Kept:**
  - `jobs_claim_idx`: the claim over 20,000 queued jobs stays sub-millisecond; it degrades to a sort over the whole table without the index.
  - `signals_feed_idx`: keyset feed with no sort.
  - `propositions_discovery_idx` and `propositions_category_idx`: index-only keyset pages.
  - `venue_listings_proposition_idx`.
  - At small sizes the planner rightly prefers sequential scans; the benefit appears from medium upward.
- **Removed from migration 0013** (not applied to any persistent database yet; the third removal is below):
  - the GIN index on `search_tsv`, which was never chosen (every search also orders by `observe_at` with a LIMIT). The planner uses a filtered sequential scan, about 1.1 ms at 2,500 propositions. Revisit with evidence if the catalogue grows by an order of magnitude;
  - `feature_snapshots_latest_idx`, which duplicates the primary key (the same columns; btree scans either direction).
  - Both remain measured as "(none)" rows above.
- **`contract_matches_listing_idx`: also removed.** Even measured on the oldest listing, the worst case for a
  primary-key scan, it was no faster at any size. The existing UNIQUE (listing_id, matcher_version,
  listing_terms_hash, …) key serves the lookup, and there is one match row per listing version. Later runs
  show this case as "(none)".

## Not measured / limits
- **Not measured:**
  - ~~the stress profile (10,000 propositions)~~ and ~~multi-process workers~~: measured in Build 4 (below);
  - hosted database latency and connection-pooler overhead under load.
- **Where to measure those:**
  - the pooler and emulation suites cover correctness, not throughput;
  - the worker crash and drain behaviour is covered by tests, not by this harness.
- **Raw results:** `docs/perf/results/<profile>.json` (Build 4; the later Build 6 runs are separate files).

## Build 4 stress profile (26 Nov 2026) — multi-process, faults injected

**Harness:** `apps/api/scripts/load/stress.ts`; tables: `scripts/load/stress-summary.ts`;
raw results: `docs/perf/results/stress-<N>-run<k>.json` (every sample is kept).

**Environment (recorded in each file):**
- one container: 4 vCPU, 16 GB, Node v22.23.5, local PostgreSQL 16;
- **3 worker processes** (`src/worker.ts`, the production binary), each with concurrency 4, lease 15 s and
  poll 250 ms;
- shared per-queue limit `'*' = 4`, so 12 slots against a limit of 4 and fairness binds;
- 20 synthetic users with 50-item watchlists and alerts on;
- 16 concurrent in-process API readers walking cursors (propositions, signals, search, detail, alerts,
  watchlist);
- a duplicate scheduler re-enqueueing 20 random existing dedupe keys every second;
- the commit-time fairness detector from `fairness.test.ts`.

**Faults injected in every run:**
1. SIGKILL a worker at 30 % of the window (it is restarted at 45 %).
2. Terminate every runtime connection at 55 % (as the local `postgres` superuser).
3. A real `service postgresql restart` at 75 %.

**Seeds and runs:** 2,500 × 3 (seeds 41–43), 5,000 × 2 (51–52) and 10,000 × 2 (61–62). Identical configuration
within each stage. Work arrives on wall-clock 60 s evaluation buckets, so **jobs/s measures the demand that fell
inside the window, not capacity**. Backlog and queue wait are the capacity signals.

**Caveat:** runs 2,500 #2–#3 and 5,000 #1 overlapped with a CPU-heavy domain mutation sweep; the higher 2,500
CV (28 %) partly reflects that.

#### Per run
| Propositions | Run (seed) | Catalogue s | Jobs/s | Max backlog | End backlog | Succeeded | Dead | Retried | Queue wait p50 / p95 / p99 ms | API req/s | API p50 / p95 / p99 ms | API 5xx | Worker RSS MB | Worker CPU % | PG RSS MB | PG CPU % | Max conns |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2500 | 1 (41) | 12 | 26 | 2303 | 276 | 3781 | 0 | 17 | 6173 / 27347 / 30465 | 755 | 13.2 / 56.7 / 89.7 | 21 | 516 | 272 | 3019 | 286 | 34 |
| 2500 | 2 (42) | 9.5 | 42 | 2252 | 435 | 5667 | 0 | 15 | 5359 / 19771 / 24695 | 693 | 13.8 / 61 / 93 | 21 | 511 | 256 | 2911 | 251 | 34 |
| 2500 | 3 (43) | 16.6 | 45.9 | 2333 | 0 | 6153 | 0 | 9 | 10153 / 32235 / 37749 | 408 | 29.8 / 86.3 / 128.8 | 21 | 576 | 194 | 3088 | 238 | 33 |
| 5000 | 1 (51) | 21.3 | 67.1 | 5090 | 4152 | 13183 | 0 | 5 | 19272 / 59831 / 68481 | 502 | 22 / 78.3 / 109.9 | 19 | 697 | 198 | 4634 | 270 | 35 |
| 5000 | 2 (52) | 18.7 | 61.7 | 4714 | 0 | 11859 | 0 | 11 | 24659 / 53035 / 76505 | 505 | 26.2 / 68.7 / 96 | 17 | 581 | 255 | 4219 | 326 | 34 |
| 10000 | 1 (61) | 19.6 | 53.6 | 19970 | 17936 | 13725 | 0 | 8 | 46101 / 148811 / 171249 | 474 | 24.8 / 82.1 / 114.5 | 19 | 662 | 281 | 5080 | 337 | 35 |
| 10000 | 2 (62) | 20.1 | 56.8 | 19953 | 16781 | 14473 | 0 | 9 | 45382 / 152222 / 178824 | 429 | 31.5 / 82.3 / 110.8 | 24 | 636 | 288 | 5269 | 358 | 36 |

#### Variance across repeated runs (coefficient of variation)
| Propositions | Runs | Jobs/s mean (CV) | API p95 mean ms (CV) | Queue wait p95 mean ms (CV) |
| --- | --- | --- | --- | --- |
| 2500 | 3 | 38 (28%) | 68 (24%) | 26451 (24%) |
| 5000 | 2 | 64.4 (6%) | 74 (9%) | 56433 (9%) |
| 10000 | 2 | 55.2 (4%) | 82 (0%) | 150517 (2%) |

#### Integrity and fairness (every run)
| Propositions | Run | Fairness violations | Max running/queue (limit 4) | Duplicate dedupe keys | Duplicate enqueues accepted / attempted | Identical consecutive signal versions | Duplicate alerts | RUNNING after drain | Worker exit codes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2500 | 1 | 0 | 4 | 0 | 0 / 2220 | 0 | 0 | 0 | 0,0,0 |
| 2500 | 2 | 0 | 4 | 0 | 0 / 2200 | 0 | 0 | 0 | 0,0,0 |
| 2500 | 3 | 0 | 4 | 0 | 0 / 2180 | 0 | 0 | 0 | 0,0,0 |
| 5000 | 1 | 0 | 4 | 0 | 0 / 3340 | 0 | 0 | 0 | 0,0,0 |
| 5000 | 2 | 0 | 4 | 0 | 0 / 3360 | 0 | 0 | 0 | 0,0,0 |
| 10000 | 1 | 0 | 4 | 0 | 0 / 4500 | 0 | 0 | 0 | 0,0,0 |
| 10000 | 2 | 0 | 4 | 0 | 0 / 4500 | 0 | 0 | 0 | 0,0,0 |

#### Fault recovery
| Propositions | Run | SIGKILL worker: held jobs → freed after s | Terminate all conns: DB back / probe job done / all workers heartbeating (s) | PostgreSQL restart: restart s / probe job done / all workers heartbeating (s) | API 5xx |
| --- | --- | --- | --- | --- | --- |
| 2500 | 1 | 0 → 0 | 0.5 / 0.7 / 3.9 | 7.1 / 7.7 / 7.7 | 21 |
| 2500 | 2 | 1 → 15.2 | 0.4 / 0.7 / 3.9 | 7.2 / 7.7 / 7.7 | 21 |
| 2500 | 3 | 4 → 15.4 | 0.4 / 0.7 / 4.2 | 7.2 / 7.7 / 7.7 | 21 |
| 5000 | 1 | 1 → 0.5 | 0.1 / 0.3 / 2.9 | 7.1 / 7.7 / 7.7 | 19 |
| 5000 | 2 | 1 → 15.2 | 0.3 / 12.6 / 12.6 | 7.1 / 7.6 / 7.6 | 17 |
| 10000 | 1 | 3 → 16.4 | 0.5 / 0.7 / 3.6 | 7.2 / 7.8 / 7.8 | 19 |
| 10000 | 2 | 3 → 15.3 | 0.4 / 0.7 / 3.3 | 7.1 / 7.7 / 7.7 | 24 |

#### Job kinds at the largest stage (last run)
| Kind | Completed | Queue wait p50 / p95 ms | Run time p95 / max ms |
| --- | --- | --- | --- |
| EVALUATE_PROPOSITION | 10903 | 69721 / 160577 | 91 / 369 |
| DELIVER_ALERTS | 1957 | 47 / 104 | 27 / 183 |
| INGEST_INSTRUMENT | 730 | 4617 / 10126 | 300 / 527 |
| COMPUTE_FEATURES | 720 | 8239 / 11434 | 138 / 342 |
| SYNC_CATALOG | 138 | 2 / 9 | 750 / 4340 |
| LIFECYCLE_CHECK | 8 | 16 / 139 | 196 / 227 |
| MONITOR_PAPER_EXITS | 6 | 189 / 6231 | 76 / 99 |
| PLAN_EVALUATION | 5 | 67 / 214 | 819 / 844 |
| SETTLE_PROPOSITIONS | 2 | 5449 / 8681 | 5384 / 5648 |
| INGEST_OBSERVATIONS | 2 | 0 / 0 | 23 / 24 |
| PURGE_JOBS | 1 | 5596 / 5596 | 4 / 4 |
| SCORE_SIGNALS | 1 | 5405 / 5405 | 9 / 9 |

#### Hot-query plans at the largest stage
- `claimCandidates`: 5.6 ms — Limit → Sort → Aggregate → Seq Scan
- `runningPerQueue`: 0.02 ms — Aggregate → Index Scan(jobs_queue_running_idx)
- `signalFeed`: 0.03 ms — Limit → Index Scan(signals_feed_idx)
- Active statements over 250 ms sampled: 13; worst: 2535 ms `autovacuum: VACUUM ANALYZE public.markets`; 2196 ms `autovacuum: VACUUM ANALYZE public.markets`; 1644 ms `autovacuum: VACUUM ANALYZE public.markets`


### Findings
- **Integrity held in every run:**
  - 0 fairness violations (sampled maximum running per queue = the limit, 4);
  - 0 duplicate jobs from 22,300 duplicate enqueue attempts;
  - 0 identical consecutive signal versions and 0 duplicate alerts;
  - 0 dead letters;
  - nothing left RUNNING after a graceful drain, and every worker exited 0.
- **Reliability defect found and fixed (`ebc8f49`):** before the fix, a connection termination or PostgreSQL
  restart crashed the API and worker processes (unhandled pg `error` event). See
  [build4-hardening.md §E](../build4-hardening.md).
- **Recovery after the fix:**
  - **Worker SIGKILL:** held jobs are freed at lease expiry (15.2–16.4 s with a 15 s lease; production
    default 60 s).
  - **Terminating every connection:** the database is back within 0.5 s, and a probe job completes in
    0.3–0.7 s in 6 of 7 runs. 5,000 #2 took 12.6 s, during an evaluation burst. The cause is *inferred, not
    verified*: either the `default` queue was at its limit, or an acknowledgement was lost and held its slot
    until lease expiry.
  - **Real PostgreSQL restart:** about 7.1 s restart, probe job done at 7.6–7.8 s, all workers heartbeating.
  - **API 5xx:** 17–24 per run, every one inside the second of a fault; none outside the fault windows.
- **Capacity on this configuration:**
  - **2,500:** keeps up. The backlog drains between buckets (end backlog 0–435).
  - **5,000:** roughly at its limit. One run ended with 0, the other with 4,152 queued.
  - **10,000:** **does not keep up**:
    - the backlog grows to about 19,960, where the 20,000 queued-evaluation ceiling holds it (backpressure
      working as designed);
    - queue wait p95 is about 150 s against a 60 s cycle.

  10,000 was reached and run safely, **but it is beyond sustained capacity for 3 workers × 4 with a
  per-queue limit of 4.** Category queues (for example `category:Crypto`) dominate queue wait, because the
  hard limit is doing its job. Per-queue limits and worker counts must be sized before real volumes; this
  is a tuning decision, not a defect.
- **API reads during processing:** p95 57–86 ms, p99 90–129 ms and max about 7.3 s (the restart window), with
  16 readers sharing the container with the workers. Per-endpoint tables are in each JSON file.
- **Resources (peak):** workers 3 × about 200 MB (total RSS 511–697 MB, CPU up to 288 %); PostgreSQL up to
  5.3 GB RSS and 358 % CPU at 10,000; at most 36 connections (31 runtime).
- **Plans at 10,000 with about 17,000 queued:**
  - the claim-candidates aggregate is a sequential scan, 5.6 ms per claim. At this backlog a partial index
    on due QUEUED rows by queue is a candidate, *not added*, because it has not been measured against write
    cost;
  - the running-count check is an index scan (0.02 ms);
  - the feed is an index scan (0.03 ms).
- **Slow statements:** the only statements sampled over 250 ms were autovacuum on `markets`.

### Not measured
- hosted database latency;
- PgBouncer/Supavisor overhead under this load (the pooler suite proves correctness, not throughput);
- more than 3 worker processes;
- a 60 s production lease (the stress lease was 15 s).

## Build 6 re-measurement (22 Dec 2026) — Build 4 and Build 6 on the same machine

**Why:** the 30 November Build 6 profile runs looked slower than Build 4's (`large`, optimized: 46.7 s against
37.2 s, +25 %). They ran on a 2.10 GHz CPU and Build 4's on a 2.30 GHz one, so they are not comparable. This
section replaces that comparison.

**Environment:** one container, Intel Xeon 2.30 GHz, 4 vCPU, Node v22.24.0, local PostgreSQL 16.16. Steps ran one
after another. Build 4 = `b6baf8a` (with this harness); Build 6 = `5d27e18`. LOCAL, SYNTHETIC, not hosted capacity.

### Pipeline: no slowdown found (`scripts/load/ab.py`)

Every round runs each arm once on a fresh database, in rotating order. The evidence is the ratio within a round.

| Profile | Rounds | Build 4 median | Build 6 without 0016 | Build 6 median | Build 6 / Build 4 | With / without 0016 |
| --- | --- | --- | --- | --- | --- | --- |
| medium | 9 | 11.80 s | 11.60 s | 11.92 s | 0.994 (95 % interval 0.96–1.12) | 1.034 (0.93–1.09) |
| large | 3 | 57.37 s | 55.74 s | 54.02 s | 0.936, 0.947, 0.986 | 0.905, 0.969, 1.025 |

- **The +25 % did not reproduce.** Build 6 was not slower in any `large` round.
- **No improvement is claimed either.** At `medium` the interval still allows an effect of about 10 % either way;
  at `large`, three rounds are too few for an interval (the raw file's `ci95` there is just the observed range).
- All arms wrote the same signal versions, with 0 dead and 0 unfinished jobs.
- Raw: `results/build6-ab-{medium,large}.json`.

### Migration 0016, repeated (`scripts/load/scheduler-bench.ts`, 3 runs per variant, order b o o b b o)

Medians of three runs, without → with the index:

| Due jobs | History | Claim p50 ms | Drain jobs/s | Candidate query ms | Enqueue backlog ms |
| --- | --- | --- | --- | --- | --- |
| 2,500 | 0 | 34.2 → 25.9 | 550 → 641 | 1.0 → 0.8 | 17 → 19 |
| 10,000 | 0 | 60.1 → 25.9 | 322 → 573 | 3.0 → 4.4 | 75 → 119 |
| 20,000 | 0 | 90.8 → 31.2 | 221 → 519 | 8.6 → 8.0 | 204 → 208 |
| 2,500 | 200,000 | 44.7 → 28.3 | 456 → 562 | 11.7 → 8.0 | 19 → 33 |
| 10,000 | 200,000 | 76.5 → 47.5 | 241 → 402 | **3.7 → 8.3** | 113 → 132 |
| 20,000 | 200,000 | 140.1 → 54.4 | 166 → 305 | **10.6 → 19.3** | **201 → 326** |

- **Claim latency and drain throughput improve in all six cells**, and the runs of the two variants never overlap
  on either measure.
- **Costs that also reproduce:** with 200,000 history rows the candidate query is slower at 10,000 and 20,000 due
  jobs, and bulk enqueueing is slower at 2,500 and 20,000. In the other cells the enqueue runs overlap.
- **Withdrawn:** the 30 November drain regression at 2,500 / 200,000 (463 → 379 jobs/s, single samples) did not
  reproduce.
- An `EXECUTE_PAPER_ORDER` job behind the backlog was taken by the first claim in every run.
- Raw: `results/scheduler-{baseline,optimized}-r{1,2,3}.json`.

### Stress, paired by seed (`scripts/load/stress.ts`)

Same script, seeds, windows (10,000: 240 s; 5,000: 180 s), workers and injected faults for both builds; the
10,000 runs in order 6, 4, 4, 6.

| Propositions (seed) | Build | Jobs/s in window | Jobs/s while a backlog exists | Evaluations done | Max / end backlog | Queue wait p95 s | API req/s | API p50 / p95 / p99 ms | API 5xx |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10,000 (61) | 4 | 48.0 | 68.3 | 8,968 | 17,391 / 16,544 | 117 | 512 | 19.5 / 82.9 / 115.1 | 13 |
| 10,000 (61) | 6 | 66.8 | 82.9 | 12,961 | 13,905 / 12,548 | 158 | 396 | 32.0 / 98.6 / 133.5 | 15 |
| 10,000 (62) | 4 | 51.3 | 58.4 | 9,669 | 23,471 / 23,481 | 146 | 379 | 35.8 / 95.9 / 128.8 | 14 |
| 10,000 (62) | 6 | 69.3 | 92.0 | 14,276 | 15,784 / 11,601 | 153 | 443 | 21.6 / 96.5 / 134.2 | 16 |
| 5,000 (51) | 4 | 25.9 | 67.2 | 3,132 | 4,243 / 1,138 | 52 | 738 | 15.7 / 57.0 / 93.3 | 15 |
| 5,000 (51) | 6 | 64.1 | 77.0 | 10,197 | 5,374 / 2,611 | 78 | 431 | 29.4 / 88.8 / 122.8 | 13 |

- **Integrity, all six runs:** 0 fairness violations, duplicate jobs, duplicate alerts, dead letters, or jobs
  RUNNING after the drain; every worker exited 0.
- **Do not compare jobs/s in the window across builds.** Evaluations arrive in bursts on 60 s wall-clock
  boundaries, and the seed does not fix where they fall in the window: the 5,000 Build 4 run received one burst,
  the Build 6 run three. That also explains its faster API reads. "While a backlog exists" (sampled intervals
  with more than 500 queued) removes the idle time.
- **Reading:** Build 6 completed more jobs per second under backlog in all three pairs, the direction 0016
  predicts. With one or two pairs per size, the size of the gain is not established. API latency shows no
  consistent change at 10,000.
- **Unchanged conclusion:** 10,000 is still beyond sustained capacity at 3 workers × 4 with a per-queue limit of 4.
- Raw: `results/stress-<N>-run{b4,b6}-<seed>.json`.

### Paper queues at different limits (`scripts/load/paper-queue-bench.ts`)

Tables and the reading of them: [build6-owner-brief.md](../build6-owner-brief.md) §2. Raw: `results/paper-queues.json`
(400 users; 0 rejected entries, 0 dead jobs, 0 reconciliation mismatches).

### The same benchmarks with database latency added

The database was reached through a local proxy that delays every round trip by 2, 5 or 20 ms. Tables:
[hosted-queue-validation.md](../ops/hosted-queue-validation.md) §1. Raw: `results/paper-queues-rtt{2,5,20}.json` and
`results/stress-2500-runrtt{0,2,5}.json`.
- **2,500 propositions, 3 workers × 4:** 63 jobs/s without delay, 35 at 2 ms, 25 at 5 ms; 41 are needed.
- **The best `paper:exec` limit moves from 4 to 8 or more** as soon as there is latency.
- The queue runs used the code before the two fixes `9eeac10` and `456bbef`; the stress runs used `456bbef`. In the 2 ms
  queue run one entry was refused with 503: the defect fixed in `9eeac10`.
- "Jobs/s" is the rise in finished jobs over the sampled intervals with more than 200 queued.
- A first set of stress runs was discarded: the delay also slowed the catalogue load, which exposed the defect fixed in
  `456bbef`.

### Do the later fixes change these results?

The runs above used `5d27e18`. Four product fixes came later. **The pipeline, scheduler and stress runs were not repeated for
the first two:** none of them runs a settlement (no `SETTLE_MARKET` job in any raw file), and that is the only code the fixes touch.
- **`b8c7b59` (lost correction)** changes which ids the settlement's second pass excludes.
  - It sends exactly the same number of SQL statements: 1,446 for a first settlement of 120 reports, 1,206 for a
    correction.
  - Old and new code, alternated in one process on the same data (8 databases, 120 users): correction time ratio
    0.99 (95 % interval 0.95–1.06, 128 pairs); first settlement 1.08 (0.94–1.17, 8 pairs).
  - No difference was found; at first settlement an effect of up to about 17 % is not excluded.
- **`a385435` (resolution head)** changes only the sort key of two one-market lookups.
- **`9eeac10` (first orders on a market)** still sends one statement for a known market, and up to two more for a new one.
- **`456bbef` (deferral limit)** changes nothing until a job has been deferred 50 times. Evaluations are then planned
  while a catalogue load is still running, where they used to be skipped.

## Build 6 (30 Nov 2026) — scheduler investigation and paper loop

4 vCPU, 16 GB, Node v22.23.5, local PostgreSQL 16, **2.10 GHz CPU** (Build 4 ran at 2.30 GHz). Numbers describe
this machine only; nothing here is hosted capacity. The profile and stress runs of that day are kept as
`results/{small,medium,large}-build6.json` and `results/stress-{2500,5000}-runb6.json` (the 5,000 run used a
120 s window, Build 4's 180 s); **they are not comparable with the Build 4 files.**

### Scheduler investigation (`scripts/load/scheduler-bench.ts`)

**Method:**
- Each cell runs on a fresh table: due QUEUED jobs over 64 category queues, plus 10 % not-yet-due retries
  (attempts 1–4) and 1 % DEAD rows.
- Optionally 200,000 retained SUCCEEDED rows (what 48 h of retention keeps at volume).
- **Measured:** EXPLAIN (ANALYZE, BUFFERS) of the claim-candidate query; single-claimer claim latency (40
  claims of 20); 4-claimer drain throughput with no-op handlers (cap 3,000 jobs / 20 s); the number of claims
  until an `EXECUTE_PAPER_ORDER` job enqueued behind the backlog is taken.
- **Baseline** = the scheduler before migration 0016. **Optimized** = with `jobs_queue_claim_idx`. The claim
  code is identical in both.
- Raw results: `results/scheduler-{baseline,optimized}.json`.

**Finding (plan-verified, not inferred):**
- The candidate aggregate is cheap and linear: 0.13 ms at 50 due jobs → 7.8 ms at 20,000.
- The cost sits elsewhere. The **per-queue claim** (`WHERE queue = $q AND <claimable> ORDER BY priority,
  run_after, id LIMIT n FOR UPDATE SKIP LOCKED`) had no queue-leading index:
  - it bitmap-scanned every active job and filtered by queue (about 5 ms per queue at 20,000);
  - it ran once per queue receiving work, so a claim cost O(queues × backlog).

| Due jobs | History | Claim p50 / p95 ms (before → after) | Drain jobs/s (before → after) | Candidate query ms (before / after) |
| --- | --- | --- | --- | --- |
| 50 | 0 | 19.7 / 25.9 → 19.5 / 28.9 | 573 → 766 | 0.13 / 0.18 |
| 2,500 | 0 | 27.7 / 34.5 → 20.4 / 27.3 | 568 → 732 | 0.97 / 0.95 |
| 10,000 | 0 | 51.6 / 76.4 → 22.7 / 33.4 | 292 → 658 | 4.07 / 3.79 |
| 20,000 | 0 | 88.9 / 138.6 → 30.1 / 40.4 | 192 → 513 | 7.75 / 7.41 |
| 2,500 | 200,000 | 64.0 / 107.9 → 38.2 / 45.5 | 463 → 379 | 3.10 / 3.76 |
| 10,000 | 200,000 | 81.2 / 117.9 → 56.7 / 84.9 | 239 → 280 | 6.53 / 12.81 |
| 20,000 | 200,000 | 127.5 / 151.5 → 39.9 / 55.5 | 149 → 381 | 8.73 / 12.21 |

**Decision: added `jobs_queue_claim_idx (queue, priority, run_after, id) WHERE status IN
('QUEUED','RUNNING')` (migration 0016).**
- Claim latency falls up to 3× and drain throughput rises up to 2.7× at 10–20k due jobs.
- Small backlogs are unchanged; about 19 ms is a fixed floor of per-queue round trips (advisory locks).
- **Write cost:** bulk-enqueueing 20,000 jobs 185 → 228 ms (+23 %); index size +2 MB at 20,000 active rows.
  Finished history never enters the partial index.
- **Honest regressions:**
  - with 200,000 history rows the planner sometimes picks a BitmapOr for the *candidate* query (6.5 →
    12.8 ms at 10,000), though end-to-end claim latency still improves;
  - one cell's drain (2,500 / 200,000) measured lower (463 → 379 jobs/s): single samples. *It did not reproduce
    in the repeated runs of 22 December (above).*
- **Not changed:** batching the per-queue advisory-lock round trips (the ~19 ms floor) is a recorded
  candidate. It is not justified at current per-job durations of about 100 ms.
- **Unchanged guarantees:** fairness logic, lease, fencing and the hard per-queue invariant (the fairness
  suite passes). `EXECUTE_PAPER_ORDER` (priority 9, queue `paper:exec`) was claimed in the **first** claim
  in every cell, so user-facing paper execution is never queued behind evaluation backlogs.

### Pages that read a whole portfolio (`scripts/load/history-bench.ts`)

Baseline of 23 December 2026. In process, one request at a time, no network, SYNTHETIC, 15,200 fills in the database, two fills per report.
Before = `e766969` (migration 0028), after = the release candidate. Median of 15, two alternating runs each:

| Reports | Request | Before | After | Difference |
| ---: | --- | ---: | ---: | ---: |
| 1,000 | portfolio with breakdowns | 89 / 90 ms | 117 / 118 ms | +29 ms |
| 1,000 | history, first page | 32 / 31 ms | 39 / 41 ms | +8 ms |
| 1,000 | complete export | 145 / 161 ms | 169 / 163 ms | +13 ms |
| 2,500 | portfolio with breakdowns | 210 / 210 ms | 235 / 241 ms | +28 ms |
| 2,500 | history, first page | 46 / 46 ms | 69 / 67 ms | +22 ms |
| 2,500 | complete export | 352 / 356 ms | 393 / 396 ms | +40 ms |

- **Cause:** the simulator version of a report is read from its fills, about 8 µs per report. The totals cover every matching report, so the
  history page does this for all of them, not only for the 50 it shows.
- **Kept, because every alternative costs more than 22 ms at 2,500 reports.** Reading all fills of the user at once saves about 15 ms, but needs a new index
  on `fills`, which every trade would have to maintain. Storing the version on the report would be a second truth beside the fills.
- **Look at it again** when real portfolios pass about 10,000 reports, or if the page takes over 200 ms. These are suggestions, not limits.
- The 95th percentile varies too much between runs on this machine to compare versions.

### Paper loop (`scripts/load/loop-bench.ts`, raw: `results/loop.json`, `results/loop-distinct.json`)

**Entries:** 200 users, 1 entry each, 8 concurrent, expedited durable execution. Two runs: p50 52 and 60 ms, p95 119
and 147 ms, p99 178 and 248 ms; 1 and 0 answers other than 201 (that status code was not recorded).

**Settlement of one market (200 reports, single `SETTLE_MARKET` job):**
- first settlement 627 and 674 ms (**318 and 297 reports/s**);
- correction 530 and 654 ms (**376 and 306 reports/s**);
- **0 reconciliation mismatches**: Σ ledger(report) = position realized + corrections.

**Analytics latency** (`GET /analytics/forecasts`, one user with N forecasts):

| N forecasts | Before the memo (p50) | After, typical probabilities (first / p50 / p95 ms) | After, all-distinct probabilities (first / p50 / p95 ms) |
| --- | --- | --- | --- |
| 100 | 30 ms | 23 / 6.5 / 14.7 | 19 / 8.7 / 19.2 |
| 1,000 | 265 ms | 48 / 23.9 / 33.2 | 97 / 33.8 / 83.1 |
| 5,000 | 1,310 ms | 103 / 101 / 135 | 302 / 125 / 167 |
| 20,000 | 5,337 ms | 480 / 379 / 480 | 1,056 / 415 / 564 |

- **Root cause:**
  - Decimal `ln` at 40 significant digits costs about 80 µs;
  - the six segmentations recomputed it for every forecast (2.7 s of 3.2 s at 5,000 in a profile).
- **Fix:** memoize the exact log-loss term per (clamped probability, outcome), so results are bit-identical
  (domain tests unchanged).
- **Remaining cost** is linear: the SQL plus Decimal arithmetic. A persisted score snapshot is the next step
  beyond about 20,000 forecasts per user. Aggregation is capped at 50,000 with a `TRUNCATED` warning.
