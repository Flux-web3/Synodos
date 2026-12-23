# Build 3 — Multi-market intelligence, scalable processing and installable PWA

**Branch:** `feat/multi-market-platform` · **PR:** #7, stacked on #5 (`feat/signal-to-paper-mvp`), which is
stacked on #4.

**Scope boundaries:**
- Observe + Paper only.
- All data is SYNTHETIC and fictional.
- $0: local PostgreSQL only, no new services.

**Never added:**
- live execution;
- venue accounts or credentials;
- wallets or custody;
- deposits or withdrawals;
- email, SMS or push channels.

**Related:**
- [ADR-016](adr/016-job-lease-protocol-and-fan-out.md): leases and fan-out.
- [ADR-017](adr/017-pwa-and-offline-policy.md): PWA and offline. **Build 4:** PWA install/offline is outside the
  current MVP (DEC-016); the implementation described here is inactive unless `PWA_ENABLED=true`.
- [PWA](pwa.md).
- [Performance](perf/README.md).
- R1 remediation: [signal-to-paper-mvp.md §5.1](signal-to-paper-mvp.md).

## 1. Market universe (Workstream A)

**Canonical model** (migration 0013 on top of 0012):
- assets, instruments (index, spot and perpetual per asset);
- propositions: `THRESHOLD`, or `BINARY_EVENT` with explicit resolution source and cancellation rule;
- outcomes and listings, with append-only `venue_listing_versions`;
- contract matches, resolutions, observations, append-only `feature_snapshots`;
- signal versions with strategy/model/feature versions, and venue action plans.

**Synthetic universe** (`packages/venues/src/universe.ts`): deterministic for a given (seed, size,
revision).

| Profile | Generated propositions |
| --- | --- |
| demo | 0 |
| small | 50 |
| medium | 500 |
| large | 2,500 |
| stress | 10,000 |
| `<n>` | n |

Fixtures covered:

| Area | Fixtures |
| --- | --- |
| Categories | Crypto (60%) plus Economics, Technology, Sports, Politics and Culture binary events |
| Match grades | EXACT, EQUIVALENT (New York wording, reviewed), RELATED, UNVERIFIED, unlisted |
| Market quality | thin depth, stale venue quotes, conflicting price paths across venues, data gaps |
| Source rights | GRANTED, UNKNOWN, BLOCKED |
| Lifecycle | resolved, unresolved and disputed propositions |
| Robustness | every 97th item deliberately malformed |
| Catalogue updates | revision 2 rewords and delists some listings |

**Incremental, resumable discovery** (`intel/catalog.ts`):
- Opaque page cursors; a `catalog-sync` checkpoint records run, cursor, batch and counts.
- Each item runs in its own SAVEPOINT: a malformed or unavailable item is recorded as `ERROR` with a
  category and never blocks the page.
- Content-hash versioning appends a listing version only on change; history is never mutated.
  Delisting is a new `DELISTED` version.
- After a full pass, unseen entities become `STALE` and propositions past their instant become
  `EXPIRED`.
- A restart resumes from the checkpoint.
- Evaluation jobs skip propositions that are no longer `ACTIVE`.

## 2. Fan-out and job runtime (Workstreams B, C)

[ADR-016](adr/016-job-lease-protocol-and-fan-out.md) covers:
- per-proposition and per-instrument jobs, idempotent by dedupe key;
- the lease token, heartbeat and fenced writes;
- deterministic backoff, dead letters, and deferral without consuming attempts;
- per-queue fairness and the evaluation backpressure ceiling;
- per-venue and global provider limiters (no unbounded `Promise.all`);
- the dedicated worker with readiness/liveness and graceful drain;
- the audited operator CLI, and metrics in `job_kind_stats` and `worker_heartbeats` (never shown to
  ordinary users).

| Setting | Default | Meaning |
| --- | --- | --- |
| `INTEL_PIPELINE_MODE` | `inline` | `inline` (API drains), `worker` (API only schedules), `off` |
| `INTEL_UNIVERSE` | `demo` | synthetic universe size |
| `INTEL_CATALOG_PAGE_SIZE` / `INTEL_EVAL_PAGE_SIZE` | 200 / 500 | page sizes |
| `INTEL_MAX_QUEUED_EVALUATIONS` | 20,000 | backpressure ceiling |
| `WORKER_CONCURRENCY` / `WORKER_BATCH_SIZE` | 4 / 50 | jobs in flight / claim size |
| `WORKER_LEASE_MS` / `WORKER_POLL_MS` / `WORKER_SHUTDOWN_GRACE_MS` | 60 s / 1 s / 20 s | lease and loop timing |
| `WORKER_QUEUE_RUNNING_CAP` | 8 | Per-process stricter ceiling. The effective per-queue maximum is the lower of this value and the shared database `queue_limits` value (migration 0014); the database limit is hard across workers. The `*` shared default is 8, and a missing default fails closed. |
| `VENUE_CONCURRENCY` / `PROVIDER_GLOBAL_CONCURRENCY` | 4 / 16 | provider call limits |
| `JOB_RETENTION_HOURS` | 48 | SUCCEEDED-job retention |

## 3. Storage (Workstream D)

**Batch ingestion:** `insertBarsBatch` does one `unnest` statement per 500 rows with `ON CONFLICT DO
NOTHING`, preserving per-row provenance. Row-by-row insertion remains only as the load-test baseline.

**Indexes:** each new index is justified by `EXPLAIN (ANALYZE, BUFFERS)` with and without it, in
[perf/README.md](perf/README.md).

**Retention design.** No destructive cleanup of audit data exists or is planned without an ADR and owner
approval.

| Data | Retention |
| --- | --- |
| `jobs` SUCCEEDED | purged after `JOB_RETENTION_HOURS` (runtime DELETE limited to these rows by trigger) |
| `jobs` DEAD / FAILED | kept until an operator retries; never auto-deleted |
| `job_kind_stats` | one row per kind per day; small, kept |
| `worker_heartbeats` | one row per worker id; kept (a future sweep of STOPPED rows needs no audit change) |
| `audit_events`, report versions, fills, ledger, signal versions, listing versions, feature snapshots, alert suppressions, signal evaluations | append-only; never deleted |
| `market_observations` | kept; at real data volumes, monthly range partitioning and cold-storage export would be the next step (requires an ADR and DEC-011 hosting) |

## 4. Discovery API and UX (Workstream E)

**Keyset cursors:** opaque base64url `{v, k, f}` bound to a filter hash.
- A cursor replayed under other filters, or forged, returns 400.
- `limit` is 1–100, default 25.
- Applies to `/propositions`, `/signals`, `/watchlist`, `/alerts` and `/intel/instruments`.

**Filters:** category, asset, venue, grade, horizon, data quality, status, live signals, watched, and
full-text search (`search_tsv`, `simple` config, sanitised `to_tsquery`).

**Restricted content:**
- Search returns catalogue metadata only.
- Signal content, venue activity and underlying snapshots in results follow the same current-rights
  evaluator as everywhere else (R1).

**Web:**
- `/discover`: catalogue with filters, debounced search, skeletons, infinite scroll plus a "Load more"
  button. Loading, empty, failed, partly loaded and filled are separate states: a failed request is never shown as
  an empty result, propositions of an earlier filter are not left below a failed one, and both failures can be
  tried again.
- `/discover/[id]`: expiry/resolution, venue comparison with listing versions, live signals, underlying
  context, stale and rights warnings.
- Paged signals (with History), watchlist and alerts.

## 5. Alerts (Workstream G)

In-app inbox plus browser notifications (with permission, while the app is open). Alerts are
informational only and never trade.

Delivery happens in one transaction:
- the published version is re-checked;
- current ALERT rights are re-checked (suppressed as `RIGHTS_NOT_CURRENT`);
- an ENTRY alert that expired before delivery is suppressed;
- the hourly rate limit is applied under a per-user advisory lock (holds under concurrent workers);
- dedupe is per (user, signal, version, kind). A retried delivery is a duplicate, not a rate-limit
  event;
- in quiet hours the alert is stored with status `QUIET` and no browser notification;
- the link path is `/signals/<id>?v=<n>`.

Every suppression is recorded in append-only `alert_suppressions`. Browser outcomes are reported
forward-only.

## 6. Evaluation (Workstream H) — methodology `signal-eval-v1`

**Population:** every *publishable* signal version, triggered or not, traded or not, scored once its
outcome is known.
- **Value signals:** when the proposition resolves (YES/NO/VOID).
- **Scalp signals:** once `generatedAt + maxHold` has passed.
- Timestamps come from the signal's own `generatedAt`, so replays are deterministic.

**Separate measures:**
1. **Signal quality.** Trigger rate (Wilson 95% CI), and counts of expired, invalidated, no-trade and
   superseded.
2. **Value outcome.** Side won (Wilson CI), and forward edge per unit:
   `payout − ask at generation − expected fees` per actionable venue (mean ± SE).
3. **Scalp outcome.** The venue's own price path is walked bar by bar to target, stop or time, never past
   the horizon. Forward return per unit is net of two-way expected fees.
4. **Forecast vs market.** Model Brier against a market-implied baseline (venue mid at generation), on
   the same YES-side resolutions.
5. **Paper execution quality** (the user's own). Fill ratio, fill vs limit, unfilled/partial counts,
   fees, realized P&L, max drawdown.

**Segments:** strategy, category, asset, venue, grade, horizon, model, feature set, week, final state.

**Thin cohorts:**
- n < 10: counts only; rates and intervals are suppressed.
- n < 30: flagged as thin.

**No dataset mixing:**
- Every figure is per (data class, mode).
- LIVE_SYNTHETIC and REPLAY forecasts are scored separately.
- Non-synthetic rows are excluded and counted, never blended in.
- Signals are LIVE_SYNTHETIC only (DB CHECK).

**Not claimed:** real-world calibration, profitability or commercial rights. All numbers describe
synthetic data and an experimental model.

## 7. Security revalidation (Workstream I)

| Area | Finding | Resolution |
| --- | --- | --- |
| Reports frozen from a signal | View/export showed signal-derived content (model probability, EV, conditions, plan) after source rights were revoked or narrowed; only venue export rights were checked | View re-evaluates DISPLAY and export.json re-evaluates DISPLAY + EXPORT. Derived fields are withheld in the response; the stored snapshot is unchanged and still verifies; export redaction is audited |
| Operator retry | `retryDeadJobs` wrote a column the runtime role may not update, so the CLI failed | Correlation id kept in the audit event only |
| `/signals?live=false` | 500: unreferenced timestamp parameter | Parameters are bound only when used |
| Performance with non-synthetic rows | Threw (500) | Excluded and counted; never mixed |
| Scoring clock | Used the DB wall clock | Uses the signal's own `generatedAt` |
| Alert retries | Counted as rate-limited | Dedupe check before the hourly limit |
| Ops data | Not exposed on user routes | `/internal/ops/status` needs `CRON_SECRET`; tests assert no job, lease or worker fields on `/intel/status` |
| Tenancy | Watchlist, alerts, browser-status and read endpoints are user-scoped | Cross-tenant tests: 404 for another user's alert; no rows through a foreign cursor |
| Offline | No queued trades | Offline paper actions are refused before any request; the service worker never caches `/api` |
| Lockdown | New tables and the jobs DELETE grant | R4 allows only the guarded jobs purge; R5/R6 updated; runtime-negative has 51 refusal checks, including four real-row probes of the purge guard |

## 8. Build 3 verification snapshot (local, PR #7 baseline before Build 4)

| Suite | Result |
| --- | --- |
| API integration (PostgreSQL, runtime role) | 200/200 (14 files; `platform.test.ts` 23, `rights-current.test.ts` 12) |
| API through PgBouncer transaction mode | 200/200 |
| Supabase- and Neon-shaped emulations | PASS, 200/200 each |
| Lockdown / runtime-negative | PASS / 51 of 51 |
| Domain / venues unit | 149 / 14 |
| Web unit (`node --test`) | 26 |
| E2E | HTTP 41/41 · embedded 30/30 · embedded-staging 8/8 |

The new journeys in `e2e/build3.spec.ts` (16 of them) were stable across three consecutive runs.

## 9. Mutation checks (all killed)

Each mutation was applied to a copy, the relevant tests were run, and the original was restored.

| # | Mutation | Detected by |
| --- | --- | --- |
| M1 | No current-policy revalidation | rights-current (9 failed) |
| M2 | Expired policy allowed | rights-current (1) |
| M3 | Unknown/missing policy treated as allowed | rights-current (2) |
| M4 | Per-proposition idempotency removed (eval lock) | platform (1) |
| M5 | Lease ownership disabled (fence ignores token) | platform (5) |
| M5b | Stale acknowledgement accepted | platform (2) |
| M6 | Active-owned work reclaimed | platform (1) |
| M7 | Backpressure disabled | platform (2) |
| M8 | Duplicate page cursor (`/propositions`, `/watchlist`) | platform (1 each) |
| W1 | Private API cached by the service worker | E2E #11 |
| W2 / W2b | Offline paper action allowed (UI / `api()` guard) | E2E #12 / web unit |
| W3 | Stale signal display reintroduced offline | E2E #12 |
| M12 | Scoring only triggered/traded signals | platform (1) |
| M13a / M13b | Synthetic and non-synthetic data mixed (forecasts / evaluations) | platform (1 each) |
| M14 | Tenant scoping disabled (alerts list) | platform (1) |
| MI1 / MI2 | Report view/export ignores current signal rights / EXPORT purpose | rights-current (3 / 1) |
| — | Alert rate-limit lock removed; DLQ retry writes an unauthorised column; jobs delete guard disabled | platform; platform; runtime-negative (4 FAIL) |

Two first attempts were invalid and were redone:
- W2's first test asserted "disabled" while the confirmation box was unticked; the test was strengthened.
- One pattern stopped matching after Prettier reformatted the code; it was rerun on the formatted text.

## 10. Not done, limits and decisions still open
- **Not deployed:** no hosted staging. DEC-011 (hosting) is open; hosted CI runs on the PR head only.
- **No real market data:**
  - Real data needs DEC-015 (provider and rights) and DEC-017.
  - Commercial rights are not claimed.
  - Model calibration is not claimed.
- **Alert channels:** email, SMS and push are not built and need approval. DEC-012 is open.
- **Load numbers** come from one container ([perf/README.md](perf/README.md)) and say nothing about
  hosted capacity.
- **Queue fairness:** Build 4 supersedes the earlier soft per-process cap. Migration 0014 and `claimJobsDetailed()` enforce a shared, database-coordinated hard per-queue limit across workers; see [build4-hardening.md](build4-hardening.md) §B. Local capacity still needs sizing, and 10,000 propositions exceed the tested three-worker configuration.
- **Accessibility:** Build 4 adds automated axe-core and keyboard E2E coverage. Manual screen-reader/assistive-technology testing (NVDA, JAWS, VoiceOver, TalkBack, forced colours and voice control) remains outstanding; see [accessibility.md](accessibility.md).
