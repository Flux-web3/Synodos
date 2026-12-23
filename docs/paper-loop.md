# The closed paper loop (Build 6)

**Scope:** forecast → paper trade → durable execution → SYNTHETIC resolution → settlement → forecast
scoring → analytics.

**Backlog traceability.** Build 6 delivers parts of five items; some items are broader than this build:

| Item | Backlog title | What Build 6 contributes |
| --- | --- | --- |
| SYN-22 | Define probability model contract and immutable forecasts | §1 |
| SYN-24 | Build probability calibration evaluation | §5 |
| SYN-32 | Build paper portfolio ledger and reconciliation | settlement, refund and correction entries (§3, §4) |
| SYN-52 | Generate trade reports from order, fill and position lifecycle | settlement and correction events on the report (§4) |
| SYN-56 | Build deterministic report assembler and async narrative fallback | its job/outbox dependency only (§2); no narrative generator exists |

**Boundary (unchanged):**
- Observe + Paper only. There is no live execution path, venue order, wallet, signing or custody.
- Every outcome is **SYNTHETIC**: operator fixtures or the synthetic market-data adapter's own fixture.
  There is **no external resolution provider**; the schema pins `market_resolution_events.data_class` to
  `SYNTHETIC`, and adding a real source needs a new ADR.
- Analytics are labelled **SIMULATED OUTCOMES** and are never evidence of real forecasting skill or
  profitability.

Code: `apps/api/src/loop/` (forecasts, resolution, settlement, analytics, routes),
`apps/api/src/trading/paperService.ts` (durable execution), `packages/domain/src/forecasts/`,
`packages/domain/src/settlement/`, `packages/domain/src/scoring/`. Schema: migrations 0015 and 0016.

## 1. Forecasts (SYN-22)

**Table:** `user_forecasts`. It is user-owned, append-only (trigger + runtime grants + TRUNCATE guard) and
never updated.

| Field | Meaning |
| --- | --- |
| `market_id`, `outcome_id` | the outcome the probability refers to ("YES" = this outcome wins) |
| `probability_yes`, `probability_no` | exact decimals; `CHECK (probability_yes + probability_no = 1)` |
| `uncertainty_low/high` | optional, both or neither, must contain the estimate |
| `market_probability` | decision-time book midpoint ÷ payout: the baseline for scoring (NULL without a two-sided book) |
| `forecast_type`, `source` | `USER_ESTIMATE` / `SIGNAL_MODEL_EXPERIMENTAL`; `PROBABILITY_WORKSPACE` / `PAPER_ENTRY` / `SIGNAL_ENTRY` |
| `model_id`, `model_version`, `feature_version`, `strategy_ref`, `signal_id/version` | provenance |
| `evidence_ids`, `market_snapshot_id`, `provider` | evidence hashes, the frozen book, provider/cost metadata |
| `category`, `horizon_seconds`, `data_class` | segmentation; horizon = close time − capture time |
| `created_at`, `expires_at` | expiry = min(created + TTL (default 24 h, 60 s–30 d), market close) |
| `idempotency_key`, `request_hash` | the same key returns the same forecast; a different request under it is 409 |

**Capture happens only at explicit boundaries:**
- *Record forecast* in the probability workspace (`POST /forecasts`). The client key is derived from the
  form inputs, so a re-render or double click returns the same row.
- A probability paper entry without a `forecastId`. The forecast is captured inside Transaction A with a
  key derived from the entry's own idempotency key.
- A paper entry against a signal (`SIGNAL_ENTRY`, with the signal's model and feature versions).

`GET /paper/preview` stays pure: nothing is persisted.

**Validation (fail closed):**
- Probabilities must be plain decimal strings with at most 8 places, in [0, 1].
- NaN, Infinity, exponents and JSON numbers are rejected (422 or 400).
- The database rejects them too: CHECKs, plus numeric overflow for Infinity.

**Entry authorization:** an entry with `forecastId` requires that the forecast:
- belongs to the caller (another user's forecast is a 404);
- is for the same market and outcome;
- carries the same probability as the entry;
- has **not expired** at the authorization instant (otherwise 422 `FORECAST_EXPIRED`).

Expired forecasts remain readable and scoreable forever. `trade_reports.forecast_id` links the report
immutably.

## 2. Durable paper execution (SYN-56 outbox dependency, ADR-005 amendment)

**All paper portfolios of all users share one finite market.** An offer is bought from once and a bid is sold to once per order book,
first come, first served. Another user's trade can therefore make yours dearer, smaller or impossible until the next book.
What is not available is never recorded as filled. Rule, fairness and comparability with older results:
[ADR-007](adr/007-paper-fill-model.md).

There is no second scheduler: execution is a job kind (`EXECUTE_PAPER_ORDER`) on the existing `jobs` outbox
(leases, fencing tokens, bounded backoff, DEAD, per-queue fairness).

1. **Transaction A** commits the Trade Decision Report, frozen snapshot, forecast, AUTHORIZED order **and the
   execution job** together. Its payload holds the frozen inputs: order, book snapshot id, capability profile
   and fee schedule. If the transaction fails, there is no job (report-before-submission still holds).
2. **The job handler:**
   - An order no longer AUTHORIZED is acknowledged as a no-op (idempotent).
   - An order authorized under another simulator version is **EXPIRED** (`EXECUTION_MODEL_CHANGED`), never filled by this one.
   - If the execution deadline has passed (`ORDER_AUTHORIZED_TTL_MS`, default 60 s), or the market has a
     resolution event, the order is **EXPIRED**: it is never filled on a stale book.
   - An entry is filled with the offers, an exit with the bids, allocated to it in Transaction A
     ([ADR-007](adr/007-paper-fill-model.md), fill model v3). Repeating or reordering jobs changes nothing.
   - Otherwise it re-checks the frozen inputs against the order (any mismatch fails closed), then simulates
     deterministically.
   - In **one fenced transaction** it writes the fills, ledger, position, report events **and the job
     acknowledgement**. That transaction first takes the market's shared resolution lock and checks for a
     resolution event **again**: a resolution that committed after the first check expires the order instead
     of filling it (§3, *Execution against resolution*).
3. **Who runs it:**
   - `INTEL_PIPELINE_MODE=worker`: the API answers **202** (`execution: QUEUED`) and the dedicated worker
     executes. The report page polls until the order is terminal.
   - Otherwise the API *expedites* the job it just wrote, through the same claim path (advisory lock, queue
     capacity, lease, fence), and answers 201. If the queue is at capacity or the database fails after
     commit, it answers 202 and the job stays durable.

| Failure | Behaviour | Test |
| --- | --- | --- |
| process killed after claiming the job, before the fill commits | nothing was written. The job is reclaimed when its lease ends (attempt 2): **filled once if the order deadline has not passed, otherwise EXPIRED unfilled**, reservation released. **With the default settings it expires** (see below) | `paper-loop.test.ts` B (reclaim within the deadline); one-off kill test |
| an attempt fails but the process survives | transaction rolls back; retried with backoff (from 5 s); one set of fills | B |
| crash after commit, before ack | ack is in the same transaction; a re-delivery is a no-op | B |
| stale worker | fence/ack refused (`STALE`); no second write | B |
| retries exhausted | job `DEAD` and visible; reconciler expires the order, reservation released | B |
| reconciler expired it first | `OrderStateConflictError` → acknowledged no-op | `audit-regressions.test.ts` D5 |
| an order ends without a fill (expired, failed, rolled back) | its allocated offers or bids are free again with the same commit; they cannot be freed twice or stay held | `shared-sellers.test.ts`, `shared-buyers.test.ts` |
| queue at capacity | expedite does not claim; 202; claimed later within the limit | B |
| market resolves between the first check and the fill | order `EXPIRED` (`MARKET_RESOLVED`), no fill, reservation released | C2 |

**After a killed process, the lease decides whether the order can still fill.**
- The deadline runs from authorization (`ORDER_AUTHORIZED_TTL_MS`, default 60 s). The lease runs from the later claim
  (`WORKER_LEASE_MS`, default 60 s). So with the defaults the lease never ends before the deadline, and an order whose
  process was killed always **expires unfilled**. The user has to enter it again.
- This is safe: no duplicate, partial or late fill, and the reservation is released.
- To let such orders fill, `WORKER_LEASE_MS` must be well below the deadline. No value has been approved. A short lease
  has a cost: a worker that cannot renew it in time loses the job and the work is repeated.
- An orderly stop (SIGTERM) is not affected: held jobs are released at once.

| Kill test, 22 Dec 2026, at `4d73491` | Orders | Caught by the kill | Result |
| --- | --- | --- | --- |
| lease 5 s, 4 rounds | 240 | 16 | all 240 filled exactly once |
| default lease 60 s, 1 round | 60 | 4 | 56 filled, 4 expired unfilled |

Real worker processes were stopped with SIGKILL during execution. Ledger, positions and events matched the fills in every
round. It was a one-off script on local PostgreSQL and is not part of the test suite.

**Changed contract (deliberate):**
- Before Build 6, a recording failure after simulation left the order `UNKNOWN` and the report
  `RECONCILIATION_REQUIRED`, with a 500.
- Now nothing committed means the order is honestly still `AUTHORIZED`, and the job retries from the same
  frozen inputs.
- The reconciler still resolves legacy `UNKNOWN` rows.
- Four tests were rewritten to the new contract, keeping every safety assertion (see
  `implementation-log.md`).

**Queues:** `paper:exec` (priority 9) and `paper:settlement`. Both fall under `queue_limits` like every other
queue; an operator can set a per-queue limit. A job deferred 50 times (about 12 minutes) becomes DEAD, never "done"; an
operator can retry it (`admin:jobs retry <id>`).

## 3. SYNTHETIC resolution (SYN-32)

**Table:** `market_resolution_events`, one append-only chain per market. Each event has a status
(`RESOLVED` with the winning outcome, `VOID` or `DISPUTED`), a source (`SYNTHETIC_FIXTURE`,
`SYNTHETIC_PROVIDER`), an evidence reference, `resolved_at` and `supersedes_event_id`.

- **Effective resolution:** the newest event (the head), by numeric id. *Defect fixed on 22 Dec 2026:* the lookup sorted
  ids as text, so when ids gained a digit (9 → 10, 99 → 100) an older event stayed the head: the correction was not
  applied and further ones were refused (test in C3, mutant R6).
- **Corrections, disputes and determinations** are new events that **must supersede the current head**:
  - the service checks the expected head (409 if stale);
  - the database enforces a linear chain with a BEFORE INSERT guard, `UNIQUE (supersedes_event_id)` and one
    first event per market.
- **Refused:**
  - unknown markets (404);
  - markets whose data class is not SYNTHETIC (422);
  - unknown outcomes (422, never coerced);
  - "corrections" that change nothing (409).
- **Atomic settlement trigger:** appending an event enqueues `SETTLE_MARKET` in the same transaction.
- **Sources:**
  - Operator: `pnpm --filter @synodos/api admin:resolve-market --market <id> --status RESOLVED|VOID|DISPUTED
    [--outcome <id>] --evidence "<ref>" [--supersedes <head eventId>]`.
  - Automatic: `RESOLVE_MARKETS`, every 5 minutes, asks the synthetic adapter for closed synthetic markets
    that have open positions or forecasts. A non-SYNTHETIC provider is refused outright.
    - A market the adapter does not know, does not answer for, or answers unusably (an outcome it does not
      have) is skipped, logged and asked again later. The other markets are resolved in the same run.
    - A run asks at most 200 markets, starting after the last one asked, and goes round (checkpoint
      `resolve-markets:<venue>`). Older markets that stay unresolved therefore cannot hold back newer ones: each
      eligible market is asked once within ⌈eligible ÷ 200⌉ complete runs.
    - **One silent market or an outage?** After each market without a usable answer (error, timeout, or an answer
      that says nothing about it) the venue is asked again for the latest resolution it has already given. If it
      gives a final answer about that market, it works, and the silence belongs to the one market: the run goes
      on. If not, or if the venue has never resolved anything, it counts as an outage: the run stops for this
      venue and fails.
    - Why not a market that no source has: "not found" can come from an adapter or router that never asked. The
      router of the application does exactly that, so until 29 December 2026 no outage of a venue was noticed.
      Why not a number of silent markets: it says nothing about the source, whatever the number.
    - Each venue has its own position (`resolve-markets:<venue>`) and its own outages: one that is down holds
      back no market of another.
    - An outage or a database error fails the run. The retry starts behind the market where it stopped, so a
      market that brings the source down cannot stop the others either.
    - A run ends after 5 minutes, when the next one is due; that one continues behind the last market asked.
    - **Limits.** The only sources are synthetic and answer from memory, so an outage of a real provider has
      never been observed; the tests cut off the last step to the venue. An adapter that answers from a cache
      would hide an outage (`getResolution` forbids it; nothing can check it from outside). "Not found" for all
      markets, for example after the venue changed its IDs, does not fail the run: it is in the warning and in
      the checkpoint. Closed markets that a venue leaves unresolved for ever are not reported.
- **Once a market has any resolution event, no new entry, exit, forecast or fill is accepted.**

**Execution against resolution.** Every append takes an exclusive advisory lock per market
(`resolution:<marketId>`). Entry and exit authorisation, forecast capture and fill recording take the same
lock in shared mode, then check for a resolution event inside the same transaction. So either:
- the fill commits first, and the resolution (and its settlement) sees the filled position; or
- the resolution commits first, and the order expires.

*Lock order:* the resolution lock comes before any portfolio, report, order, position or market row. A
waiting append blocks later shared requests, so an entry holding its portfolio row while waiting for the lock
could otherwise deadlock with a fill. (A fill transaction already holds its own job row; nothing takes that
row after the resolution lock.)

*Defect fixed on 22 Dec 2026:* until then the handler checked only before simulating, so a resolution that
committed during the simulation could be followed by a fill on a resolved market; forecast capture had the
same gap. Five tests (`paper-loop.test.ts` C2) cover it, and all five fail on the earlier code.

## 4. Settlement and accounting (SYN-32, SYN-52)

`SETTLE_MARKET` applies the **effective** resolution. A job for a superseded event does nothing; the newer
event's job applies the newer head. Every write is a fenced transaction that re-checks the head and the
report under row locks.

| Effective resolution | Unsettled report (OPEN / RESOLUTION_REVIEW) | Report settled through this path |
| --- | --- | --- |
| RESOLVED (outcome o) | settle: payout = qty × payoutIfTrue if held outcome = o, else 0 | correction |
| VOID | settle: payout = remaining cost basis (refund) | correction |
| DISPUTED | **no money moves**; report → `RESOLUTION_REVIEW`; position preserved | `REVIEW` record; no money moves |

**Accounting equations.** The cost basis includes capitalised entry fees (see `applyFill`). The
settlement basis (quantity, cost basis) is frozen in `market_settlements` at first settlement.

```
first settlement   cash = payout                     realized = payout − costBasis
correction         cash = target(new head) − Σ paid   realized = the same amount
VOID               payout = costBasis                realized = 0   (the report nets to exactly 0)
report realized P&L = positions.realized_pnl (final once CLOSED) + Σ CORRECTION realized deltas
invariant          Σ ledger_entries.amount(report) = Σ ledger_entries.realized_pnl(report) = report realized P&L
```

**Ledger rows:**
- A first settlement always posts one `SETTLEMENT` ledger row, so a losing settlement still realizes its
  loss in the ledger (that feeds the daily realized-loss limit).
- A correction posts an `ADJUSTMENT` row only when cash moves.
- The CLOSED position and the SETTLED report stay final (database guards). History is never rewritten.

**Exactly once:**
- `UNIQUE (report_id, resolution_event_id)` and one `SETTLEMENT` per report.
- A cross-path trigger: a report settled through the proposition (signal) path can never be paid through the
  market path, and vice versa. The handler also skips such a report explicitly, so it cannot fail the
  market's whole settlement.
- Reports with an execution still in flight in the market are deferred, never settled from a half-known
  position.
- A correction can overtake a settlement still in progress for the older event. The newer event's job then
  waits for the report, finds it settled under the older event, and corrects it in its second pass. *Defect
  fixed on 22 Dec 2026:* that second pass used to skip any report the first pass had visited, so this
  correction was lost (test in C2, mutant S7).

**Realized vs unrealized:**
- Realized: settled and closed reports (ledger).
- Unrealized: open positions marked to the executable bid (portfolio).

The report view shows the effective resolution, every settlement and correction record, and the corrected
realized P&L.

**Tests:**
- Seeded property runs: 2,000 random fill-and-correction chains and 1,000 idempotent replays
  (`packages/domain/test/forecast-settlement.test.ts`).
- Integration tests for won, lost, VOID, dispute → determination, correction → dispute → VOID, chain guard,
  cross-path, deferral and duplicate delivery (`apps/api/test/paper-loop.test.ts` C); races with resolution
  events (C2); guards found untested by mutation (C3).

## 5. Scoring and analytics (SYN-24)

`GET /analytics/forecasts` covers the caller's own forecasts.

**Filters:** `modelId`, `modelVersion`, `category`, `source`, `forecastType`, `horizon`, `from`, `to`.
Results use keyset `cursor` and `limit`; a cursor replayed with other filters is rejected.

**Eligibility:**
- **every** forecast counts, traded or not;
- effective RESOLVED → scored;
- VOID → excluded and counted;
- DISPUTED → excluded (fail closed);
- unresolved → excluded.

**Metrics:**
- computed by the existing exact-decimal engine: Brier score, log loss (clamped to [1e-6, 1 − 1e-6]),
  climatology (base-rate) Brier skill score, and 10 reliability buckets;
- segments by category, horizon band, model, model@version, source and forecast type;
- a **market-implied baseline** (decision-time midpoint) on the same forecasts;
- warnings: `SIMULATED_OUTCOMES` (always), `SMALL_SAMPLE` (fewer than 30), `BASELINE_DEGENERATE`,
  `VOID/DISPUTED/UNRESOLVED_EXCLUDED`, `TRUNCATED` (more than 50,000).

**Performance:** log-loss terms are memoized (bit-identical results). Measured numbers are in
`docs/perf/README.md` (Build 6).

**UI:** `/analytics` (Research → Forecast analytics) shows:
- a SIMULATED OUTCOMES banner and KPI tiles;
- a reliability diagram (single series against the perfect-calibration diagonal), with hover/focus details
  and a table fallback;
- the market baseline, segments, warnings and a paginated forecast list;
- empty, loading and error states.

The probability workspace has the *Record forecast* action.

## 6. API summary

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/forecasts` | 201 new, 200 replay, 409 different request under the key, 422 invalid / closed / resolved market |
| GET | `/forecasts`, `/forecasts/:id` | own forecasts only (another user's → 404) |
| GET | `/analytics/forecasts` | see §5 |
| GET | `/markets/:marketId/resolution` | the SYNTHETIC chain (market data, not user data) |
| POST | `/paper/entries`, `/paper/reports/:id/exit` | 201 executed, **202 queued**, 200 replay; optional `forecastId` on entries |

Cross-tenant tests cover forecasts, entries with a foreign `forecastId`, and analytics.

## 7. Known limits

- Resolutions are SYNTHETIC only. The market-level path covers the mock markets; the earlier proposition
  path remains for signal propositions, and the two are mutually exclusive per report.
- Analytics recompute on each request: about 0.4 s at 20,000 forecasts with a warm memo, and about 1.1 s
  cold with all-distinct probabilities. A persisted score snapshot is the next step if users exceed that.
- The settlement deferral waits for in-flight executions in the same market (15 s per retry). The execution
  deadline bounds it.
- ADR-005 and the queue limits were decided on 22 Dec 2026. Still open: `WORKER_LEASE_MS` for a deployment (above).
  Decisions and release gates: [ops/build6-release-handover.md](ops/build6-release-handover.md).
