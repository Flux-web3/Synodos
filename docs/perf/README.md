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
  - the stress profile (10,000 propositions; optional);
  - hosted database latency, connection-pooler overhead under load and multi-process workers.
- **Where to measure those:**
  - the pooler and emulation suites cover correctness, not throughput;
  - the worker crash and drain behaviour is covered by tests, not by this harness.
- **Raw results:** `docs/perf/results/<profile>.json`.
