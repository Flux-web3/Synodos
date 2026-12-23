# Signal-to-Paper MVP (Observe + Paper)

Status: **implemented, tested locally, integration-tested and E2E-tested on local infrastructure.**
Not deployed. Every dataset is **SYNTHETIC**, all execution is **PAPER**, and the models are
**EXPERIMENTAL and uncalibrated**. This milestone depends on PR #4 (stacked on its branch).

Binding boundaries carried over unchanged:
- ADR-010: paper only; no live adapter, route, signer, key or credential exists.
- DEC-011 stays open.
- No real provider API or production data feed is connected; separate commercial/regulatory correspondence is in progress. No venue credentials are collected.

---

## 1. Architecture

```
 ObservationSource (synthetic)        MarketDataProvider (synthetic composite: mock + mock_alt)
        │  rights-gated ingest                │ read-only books, fees, capability profiles
        ▼                                     ▼
 market_observations ──► features ──► probability model ─┐
        (append-only)                                    ├─► Signal engine ─► Signal Registry
 propositions ◄─ contract_matches ◄─ venue_listings ─────┘     (signals, versions, state events,
                                                                 SignalVenueActions, forecasts)
                                                                        │ outbox (same tx)
                                                                        ▼
                         jobs (PostgreSQL, FOR UPDATE SKIP LOCKED) ─► alerts (in-app)
                                                                        │
 user ── POST /signals/:id/actions/:actionId/paper-entry ──► PaperTradingService.enter
         (all gates re-checked)                              risk → Transaction A (report + frozen
                                                             snapshot incl. signal ref + AUTHORIZED
                                                             order + signal_paper_links) → simulator
 exit monitor ─► PaperTradingService.exit (system-attributed)
 settlement   ─► proposition_resolutions → paper_settlements + SETTLEMENT ledger → report SETTLED
 scoring      ─► /performance (LIVE_SYNTHETIC vs REPLAY, horizon and model segments)
```

Code map:

| Layer | Files |
|---|---|
| Domain (pure, decimal) | `packages/domain/src/intel/*`: `observations`, `eventSemantics`, `signals`, `strategies`, `venueAction`, `publication`, `exits` |
| Synthetic fixtures | `packages/venues/src/synthetic.ts` (underlying), `mock.ts` (venues `mock`, `mock_alt`, composite) |
| Schema | `apps/api/migrations/0012_signal_intelligence_paper_loop.sql` |
| Services | `apps/api/src/intel/`: `catalog`, `engine`, `alerts`, `signalPaper`, `settlement`, `jobs`, `pipeline`, `controls`, `routes` |
| CLIs | `src/admin/killSwitchCli.ts`, `src/admin/replayCli.ts` |
| Web | `apps/web/src/app/(app)/{signals,watchlist,alerts,performance}`, `components/Signals.tsx`, `lib/intel.ts` |

## 2. Signal lifecycle

Signal-scope states (shared by all users):

| From | Allowed to |
|---|---|
| (new) | WATCH, NO_TRADE |
| WATCH | ENTRY_TRIGGERED, INVALIDATED, EXPIRED, CANCELLED |
| ENTRY_TRIGGERED | EXIT_TRIGGERED, INVALIDATED, EXPIRED, CANCELLED |
| EXIT_TRIGGERED | EXPIRED, CANCELLED |
| INVALIDATED / EXPIRED / CANCELLED / NO_TRADE | terminal |

User-scope states: ACTIVE_PAPER → CLOSED_PAPER, recorded as `signal_paper_links` plus the
position/report status. A shared signal never becomes ACTIVE_PAPER because one user traded it.

The same table is enforced in two places: the domain (`assertSignalTransition`) and the database
(`signals_guard` trigger). The identity fields (strategy, proposition, outcome, dedupe key, mode) are
immutable, and versions only increase.

How states are decided (`apps/api/src/intel/engine.ts`):
- **Hard failure** → NO_TRADE for a new signal; INVALIDATED for a live one, or CANCELLED when the kill
  switch is the cause. Hard failures are:
  - source rights;
  - data quality UNUSABLE;
  - kill switch;
  - insufficient sample;
  - too close to resolution.
- **At least one ACTIONABLE venue action** → ENTRY_TRIGGERED. This is not a fill; the simulator decides
  what fills.
- **Otherwise** WATCH. A live ENTRY_TRIGGERED signal whose edge or momentum has gone → EXIT_TRIGGERED.
- **Past `expiresAt`** → EXPIRED.

Windows (signals are deduplicated per strategy, proposition, outcome and window):
- value windows are 6 h;
- scalp windows are 15 min.

Versioning:
- A new version is created only on a material change (`isMaterialChange`) or when the set of venue
  action statuses changes.
- Every version is immutable (`signal_versions` is append-only) and carries a SHA-256 content hash.

## 3. Strategies and methodology

### 3.1 Probability / value (`threshold-lognormal-v1-experimental`, `probability-value-v2`)

**Model:**
- P(index meets the threshold at the observation instant) under a zero-drift lognormal walk.
- σ is the realised per-bar log-return volatility over the last 288 five-minute bars (24 h), scaled per
  √second.
- Uncertainty band: σ ± its standard error (σ/√(2(n−1))), widened by ±0.03 for model risk.

**Conservative edge, priced per venue:**
- YES is evaluated at the band's **lower** bound; NO at 1 − the **upper** bound.
- Each venue is evaluated on its own book with its own fee schedule (`evaluateValueOnBook`).

**Entry requires all of:**
- conservative edge after fees ≥ 0.02 per unit, and outside the uncertainty band;
- spread ≤ 0.05;
- expected fill ratio ≥ 0.5;
- ≥ 48 bars;
- ≥ 24 h to resolution;
- an exit target above the entry price.

**Exits:**
- exit target = the central probability (edge convergence);
- stop: `floorToTick(expected average entry price − 0.10)` (see below);
- maximum hold ends 1 h before the observation instant.

**Why this stop is measured from the entry price, and a scalp's from the bid.** Both are sold by the same monitor, once
`bid ≤ stop`. A scalp bets on the next ticks, so its stop is a distance from the current bid. A Probability signal bets on
the outcome and is held for days: its stop is a loss budget of 0.10 per contract from the price paid. With a spread of up
to 0.05 a stop 2 ticks under the bid would sell on noise and change the planned risk. The scalp formula is not used here.

- The average is the depth-weighted price of the planned quantity. Rounding goes down, so the planned loss per contract
  is at least 0.10 and less than 0.10 + 1 tick, before fees.
- Under one tick there is no stop: `NO_ROOM_FOR_STOP`, no trade. v1 raised such a stop to 0.01. That changed the planned
  risk, and with a bid of 0.01 the stop was already reached. An entry under 0.11 is therefore never a signal trade.
- **The plan** also needs `bid − stop ≥ 1 tick` (`STOP_BELOW_BID`) and bids at or above the stop for at least half of the
  planned quantity (`INSUFFICIENT_EXIT_DEPTH`).
- **Checked again at entry**, on the same frozen book the order fills on. The stop is never moved; the entry is refused:
  - `STOP_BELOW_BID`: `bid − stop < 1 tick`, or no bid;
  - `EXIT_DEPTH_SUFFICIENT`: bids at or above the stop cover less than half of the order plus everything the portfolio
    already holds or has ordered in that outcome;
  - `STOP_LOSS_WITHIN_PLAN`: `average entry price − stop ≥ 0.10 + 1 tick`. The entry limit follows from the edge and can
    be far above the ask, so without this check the loss down to the frozen stop could be several times the planned one.
  These checks read the bids the book displays, also if exits already used some of them on this snapshot: the stop would
  be sold on a later book. Only the execution of an exit allocates bids. The average entry price is that of the offers earlier
  entries left over (ADR-007, fill model v3), so a late entry can be refused here although the book displays the plan's price.
- A plan made by v1 is refused (`SUPERSEDED_STRATEGY`) until the next pass replaces it.
- A manual Probability trade has no stop price. Nothing is checked or claimed about one.

**Known weaknesses:**
- zero drift;
- no fat tails or jumps;
- volatility from 24 h only;
- uncalibrated.

The UI and reports label it EXPERIMENTAL everywhere.

### 3.2 Price scalp (`price-scalp-momentum-v2`)

Momentum on the contract's **own** price path. The anchor is the EXACT listing; every other venue is
evaluated on its own path. If a venue's path disagrees, it gets `VENUE_PATH_DISAGREES`.

Parameters:
- lookback 10 points;
- trigger ≥ 2 ticks;
- target: best ask + 3 ticks;
- stop: `floorToTick(min(best bid, best ask)) − 2 ticks` (see below);
- max hold 30 min, expiry 15 min;
- spread ≤ 2 ticks;
- bids at or above the stop can absorb at least half of the planned quantity;
- a fee-checked round trip.

**Why the stop is measured from the bid.** Only long positions exist: YES or NO is bought at its ask and can be left only
by selling into the same token's bids. The exit monitor therefore sells once `bid ≤ stop`. v1 used `ask − 2 ticks`. That
distance contains the spread, so at the usual 2-tick spread the stop was the current bid, and every position was sold at
once. The distance now starts at the price the monitor watches. The entry fill is at or above the ask, so the stop is
below the fill too.

- No bid (`NO_BID_DEPTH`), or a result under one tick (`NO_ROOM_FOR_STOP`): no trade. A stop is never clamped.
- **Checked again at entry**, on the same frozen book the order fills on: `STOP_BELOW_BID` needs `bid − stop ≥ 2 ticks`
  (manual scalps: 1 tick), and `EXIT_DEPTH_SUFFICIENT` needs enough bids at or above the stop. A plan whose price has moved
  is refused, not adjusted. The depth counts the order plus what the portfolio already holds in the outcome, and is
  counted again under the portfolio lock (`EXIT_DEPTH_AFTER_RESERVATIONS`).
- **Manual 1 tick, signal 2 ticks: intended.** One tick is the rule for every stop: it must not be reached when the
  position opens. Two ticks is the parameter `stopTicks` of the signal strategy; a signal entry must still have the
  distance its plan was made with. A user chooses their own stop, sees its loss before entry, and no monitor acts on it:
  a manual position is only sold by its owner. The product specification sets no number for either.
- A contract whose best bid is 0.01 or 0.02 can therefore not be signal-scalped, and at 0.01 not manually either.
- A stop is a trigger, not a guaranteed price. After a gap, or with thin bids, the exit gets the bids that exist.
- The planned loss is now the real one: spread + 2 ticks + fees. In the 15 reviewed scalps that is 0.42 to 0.50 per 10
  units, against a planned gain of 0.20 to 0.28. A trade like that must reach its target in about 60 to 71% of cases to
  break even. Whether the momentum rule does so is not known; synthetic prices cannot show it.

There is no model probability, and none is invented.

### 3.3 No LLM arithmetic

Every number is deterministic domain code using `decimal.js`: features, probability, EV, fees, sizing,
P&L, settlement and scores. No LLM is called anywhere in this milestone.

## 4. Venue isolation (SignalVenueAction)

There is one immutable plan per signal version × matched listing. `buildSignalVenueAction` throws
`VenueIsolationError` if any of these belongs to a different venue/market/outcome than the listing:
- the book;
- the fee schedule;
- the capability profile;
- the rights decision;
- the evaluation.

Each plan also records three capability states separately:
- `listingFound: true`;
- `userEligibility: UNKNOWN` (never inferred from a public listing);
- `orderExecutability: NOT_AVAILABLE_IN_MVP`.

Contract matching (`threshold-matcher-v1`):

| Grade | Meaning | Actionable |
|---|---|---|
| EXACT | identical terms | yes |
| EQUIVALENT | terms differ only by a normalisation recorded in a review (e.g. New York wording of the same UTC instant) | yes, only with a review |
| RELATED | different reference, oracle or rule | **never** |
| UNVERIFIED | missing oracle or missing-data rule | **never** |

The database `CHECK` constraints enforce the last column even if the application is wrong.

## 5. Rights and publication gates

Underlying sources have append-only `data_source_policies`. A source must be GRANTED, carry an
approval reference and expiry, and grant the specific purpose. The purposes are:
- INGESTION;
- STORAGE;
- FEATURE_CALCULATION;
- SIGNAL_GENERATION;
- CUSTOMER_DISPLAY;
- ALERT_DELIVERY;
- EXPORT.

Unknown rights are never permission:
- Exchange Z (UNKNOWN) is never ingested or computed on.
- Its signals are NO_TRADE with `GENERATION:SOURCE_UNKNOWN` and `DISPLAY:SOURCE_UNKNOWN`.
- The API withholds every derived field.
- Alerts are not sent for non-publishable signals.

`decidePublication` reports separate gates; no single "allowed" flag exists:

| Gate | Value |
|---|---|
| sourceData | PASS / FAIL with reasons |
| dataQuality | PASS / FAIL with reasons |
| killSwitch | PASS / FAIL with reasons |
| strategy | PASS / FAIL with reasons |
| userEligibility | UNKNOWN |
| orderRouting | NOT_PERMITTED_IN_MVP |
| regulatory | NOT_ASSESSED |

Venue (prediction-market) data still goes through the existing `venue_data_rights_policies`. Only
the synthetic venues `mock` and `mock_alt` are GRANTED, and only for synthetic data.

### 5.1 Current-rights enforcement (review finding R1, remediated)

**The problem.** The generation-time publication decision is stored on `signal_versions.publication`.
Before this fix, it was reused as if it were the current authorization by `GET /signals`,
`GET /signals/:id` and `deliverAlert`. Signal paper entry did not re-check the underlying source's
rights at all. A policy that expired or was restricted after generation therefore stayed usable.

**Fix** (`apps/api/src/intel/currentRights.ts`):

1. **Provenance, immutable.** Every new version records `publication.decidedAt` and `policyRefs`: the
   exact policy id, version and SHA-256 hash in force at generation for every underlying source and every
   listed venue. Old versions are never rewritten.
2. **Re-evaluation at use time.** Sources are resolved from the version's own provenance:
   - underlying sources for probability/value content;
   - venues for scalp content;
   - the plan's venue for each venue plan.

   | Use | Underlying purposes | Venue checks |
   |---|---|---|
   | DISPLAY (API) | CUSTOMER_DISPLAY | ORDER_BOOKS CUSTOMER_DISPLAY/NORMALIZED and DERIVED_ANALYTICS/DERIVED |
   | ALERT (immediately before insert) | CUSTOMER_DISPLAY + ALERT_DELIVERY | same as DISPLAY |
   | PAPER_ENTRY (inside Transaction A) | SIGNAL_GENERATION + CUSTOMER_DISPLAY | same as DISPLAY |

   Content is shown only if the stored decision was publishable **and** current rights allow it. A venue
   plan additionally needs that venue's current rights.
3. **Fail closed** on:
   - missing policy (`NO_POLICY`);
   - malformed policy (`POLICY_MALFORMED`);
   - ambiguous policy: two different policies recorded at the same instant (`POLICY_AMBIGUOUS`);
   - expired, not-yet-effective, revoked, blocked or unknown policy;
   - a missing purpose;
   - an unknown source;
   - an empty source list;
   - a database error (the request fails).

   When withheld, the API returns only minimal status: strategy, proposition, outcome, expiry, reason
   codes, data quality, provenance and `currentRights.reasonCodes`. No derived values, plans or evidence
   are returned.
4. **Race guarantees:**
   - Policy writers (`recordSourcePolicy` / `recordVenuePolicy`) take a transaction-scoped
     **exclusive** advisory lock per source.
   - Paper entry (inside Transaction A) and alert delivery take **shared** locks on all their sources,
     then read the current policy in the same transaction. A policy change therefore commits either
     before the action reads it (the action sees it) or after the action commits (the action was
     authorized under the policy then in force).
   - API reads run in one `REPEATABLE READ READ ONLY` snapshot, so the data returned and the policies it
     was authorized against come from the same snapshot.
   - Expiry is time-based and evaluated at the action's clock, so no pipeline tick is needed.

**Tests.** `apps/api/test/rights-current.test.ts`, 8 tests:
- expiry without a pipeline tick;
- a newer restrictive version;
- a single purpose removed;
- malformed, ambiguous and unknown sources;
- venue-only revocation;
- a real concurrent-writer race (the entry blocks, then is refused);
- restoration;
- historical provenance unchanged.

**Mutation checks.** 8 mutants, all killed:
- display ignores current rights;
- alerts ignore current rights;
- no in-transaction recheck;
- no pre-check;
- expired policy allowed;
- missing/malformed policy allowed;
- ambiguity ignored;
- no shared lock.

**Out of scope here; tracked for the next milestone:**
- Trade Decision Reports remain the user's own immutable record, including the frozen signal content.
- Report export or redaction under revoked rights is assessed in the next milestone's security review.

### 5.2 Targeted review: worker lease / concurrency model (as requested with R1)

| Property | Current state (PR #5) | Risk | Next milestone |
|---|---|---|---|
| Claiming | `FOR UPDATE SKIP LOCKED`; disjoint claims are tested | low | keep |
| Lease length | fixed 60 s, **no heartbeat** | A job running longer than 60 s can be reclaimed while still running, so the handler runs twice. Effects stay idempotent (DB uniqueness), but work is duplicated. | lease heartbeat plus an ownership token |
| Stale acknowledgement | `finish()` matches `locked_by` | A reclaimed job's old worker cannot overwrite it if the new worker has a different id. It **can** if both claims used the same worker id, which happens only on reuse. | ownership must include a per-claim lease token |
| Crash on final attempt | dead-lettered as `LEASE_EXPIRED` | low | keep |
| Shutdown | no graceful drain | in-flight work is abandoned until its lease expires | stop claiming, drain, release |
| Fan-out | one GENERATE job covers all propositions | one slow proposition delays every other | per-proposition jobs with bounded concurrency |

## 6. Paper lifecycle against a signal

`POST /signals/:id/actions/:actionId/paper-entry` with body `{ idempotencyKey, quantity?, note? }`.

1. Re-checks on the server, at entry time:
   - signal state ENTRY_TRIGGERED;
   - action belongs to that signal **and** its current version;
   - action ACTIONABLE;
   - window not elapsed;
   - kill switch off;
   - content hash intact.

   Any failure → 409 with `reasonCodes`.
2. Builds a normal `PaperEntryRequest`:
   - value: the decision probability is the conservative bound, source `SIGNAL_MODEL_EXPERIMENTAL`;
   - scalp: the plan's target, stop and max hold;
   - limit: the plan's entry limit, IOC.
   A signal is the same for all users, and they share its offers: first come, first served
   ([ADR-007](adr/007-paper-fill-model.md), fill model v3).
3. `PaperTradingService.enter` runs risk on the offers that are left, then **Transaction A** in one transaction:
   - Trade Decision Report;
   - frozen snapshot, including the `signal` reference (version, content hash, plan, plan hash,
     listing, match grade);
   - AUTHORIZED order;
   - the `signal_paper_links` row.

   It commits **before** the execution port is called (report-before-submission).
4. `UNIQUE (user_id, action_id)` makes a second entry on the same action a 409. The same idempotency
   key replays the original result, also when both requests arrive at once. A refused request made no order, so repeating
   it is a new attempt ([ADR-007](adr/007-paper-fill-model.md)).
5. The exit monitor (`MONITOR_PAPER_EXITS`, every minute) applies `decidePaperExit`:
   - RISK_CONTROL (kill switch, whatever the signal's state; or signal cancelled) > THESIS_INVALIDATION > STOP_LOSS > target (EDGE_CONVERGENCE
     or TAKE_PROFIT) > TIME_EXIT > SIGNAL_REVERSAL (scalp).
   - It exits at the current bid, IOC, with deterministic idempotency keys.
   - Positions are taken by opening time. Exits on one order book, automatic and manual, share its bids: each bid is sold
     to once ([ADR-007](adr/007-paper-fill-model.md), fill model v3). What is not sold stays open and is tried again
     the next minute, on the next book. An exit is never recorded as filled for contracts that had no buyer.
   - The limit is the best bid. If earlier exits took it, this exit sells nothing now, even if lower bids are left.
   - Exits are **system-attributed**: report event actor `system:exit-monitor`, audit actor SYSTEM
     with no user id.
6. Settlement (`SETTLE_PROPOSITIONS`) runs after the observation instant plus a 5-min finality delay:
   - `resolveThreshold` on the synthetic oracle;
   - one `proposition_resolutions` row per proposition (PK);
   - one `paper_settlements` row per report (PK);
   - a SETTLEMENT ledger entry, position CLOSED, report SETTLED plus `TradeReportSettled`;
   - VOID refunds the cost basis;
   - UNRESOLVABLE data and unknown source rights are left open and never guessed.

   Manual (workspace) positions on these markets settle the same way.

## 7. Forecasts, scoring and the replay harness

**Forecasts:**
- One forecast per YES-side value signal version (`forecasts`, append-only). This avoids double
  counting the NO side.
- REPLAY forecasts carry a `run_id` and are scored separately.

**Scoring** (`GET /performance`):
- Brier, log loss, base-rate (climatology) Brier, skill score and reliability buckets (`scoreForecasts`).
- Reported per mode (LIVE_SYNTHETIC and REPLAY), by horizon band (<1d, 1-7d, 7-30d, >30d) and by
  model version.
- Small-sample flags apply under 30 forecasts overall and under 10 per bucket.
- The page also shows the user's own paper results on signals, by strategy and status (user-scoped).

**Replay** (`pnpm --filter @synodos/api intel:replay <fromDay> <days> [runId]`; refuses
`APP_ENV=production`):
- Each day has one proposition at 16:00 UTC, with thresholds on a FIXED grid (1440–1560). The set does
  not depend on outcomes, so there is no selection look-ahead.
- Forecasts are made 72 h, 24 h and 6 h before.
- Only bars that ended at or before `asOf` are used. A `LookAheadError` guard enforces this and is
  mutation-tested with a leaky bar source.
- Only already-final history is replayed.

Interpretation: replay scores are diagnostics of an experimental model on synthetic data. They are
**not** evidence of skill, calibration or profitability.

## 8. Worker / job design (no external queue)

**Claiming:**
- `jobs` table; claims use `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)` with a 60 s lease.
- Claimed jobs are processed in enqueue (id) order, so a tick's INGEST runs before its GENERATE.

**Retries:**
- Failure → QUEUED again with backoff 5 s × 2^(n−1), capped at 5 min.
- On the final attempt → DEAD.
- A crashed worker's job is reclaimed after its lease expires. If that was its final attempt, it is
  dead-lettered with category `LEASE_EXPIRED`.

**Deduplication:**
- `dedupe_key` UNIQUE: per-bucket pipeline jobs, and outbox alerts `alert:{signal}:{version}:{kind}`.
- Alert jobs are enqueued in the **same transaction** as the state change (outbox).

**Idempotent effects:**
- Observations: UNIQUE (instrument, timeframe, observed_at).
- Alerts: UNIQUE (user, dedupe_key).
- Resolutions and settlements: primary keys.
- Paper links: UNIQUE (user, action).
- Exits: deterministic idempotency keys.

**Triggers:** these are the same as stale-order reconciliation.
- Server: a timer (`INTEL_PIPELINE_INTERVAL_MS`, default 60 s; 0 disables).
- Serverless: throttled `maybeRun()` on requests.
- Idle backstop: `GET|POST /internal/pipeline` with `Authorization: Bearer $CRON_SECRET`.
- Running in several processes at once is safe.

**Time:** every enqueue takes `runAfter` from the same injected clock the worker claims with.

## 9. API

All routes require a SYNODOS session; responses carry the label `SYNTHETIC / PAPER`.

| Method | Path | Notes |
|---|---|---|
| GET | `/intel/status` | kill switch state, job counts |
| GET | `/intel/instruments` | per-instrument rights, quality and latest bar (withheld without display rights) |
| GET | `/intel/instruments/:id/observations?limit=` | 403 without display rights |
| GET | `/propositions` | canonical propositions, listings and match grades, watched flag |
| GET | `/signals?state=&strategy=&live=&limit=` | current versions and per-venue actions; content withheld without display rights |
| GET | `/signals/:id` | versions, actions, state events, **the caller's own** paper links |
| POST | `/signals/:id/actions/:actionId/paper-entry` | 201 new / 200 replay / 409 not open / 404 mismatched pair; 30/min |
| GET | `/watchlist` | |
| PUT | `/watchlist/:propositionId` | `{ active }` |
| GET / PUT | `/alerts/preferences` | opt-in; default OFF; records the browser permission state |
| GET | `/alerts?unread=` | own alerts only |
| POST | `/alerts/:id/read` | 404 for another user's alert |
| GET | `/performance` | |
| GET / POST | `/internal/pipeline` | only when CRON_SECRET is set; bearer auth; counts only |

## 10. Local development

```bash
pnpm install
pnpm --filter @synodos/api db:migrate          # applies 0012
pnpm --filter @synodos/api dev                 # pipeline runs at start, then every 60 s
pnpm --filter @synodos/web dev
# optional
pnpm --filter @synodos/api intel:replay 2026-10-01 30
pnpm --filter @synodos/api build && pnpm --filter @synodos/api admin:kill-switch on "reason"
```

## 11. Synthetic dataset guide

**Underlying** (`packages/venues/src/synthetic.ts`):
- The fictional asset MCK has:
  - an index from the Fictional Index Provider (FIX);
  - Exchange X spot;
  - Exchange Y perpetual (basis, funding, open interest).
- The fictional asset SYN has:
  - an index **lagging 3 h** (stale by design);
  - Exchange Z spot with **UNKNOWN rights** (restricted by design).
- Bars are 5-minute bars from a deterministic mean-reverting integer log path, with one
  high-volatility day per week.
- An index has zero volume; none is invented.

**Venues** (`mock.ts`):
- `mock` (EXACT listings) and `mock_alt`. `mock_alt` has 150 bps fees, minimum quantity 5 in steps of 5,
  wider spreads, and New York-time wording.
- Books are deterministic per minute bucket. The NO book is independent and wider.
- One listing uses a SAWTOOTH pattern so scalps can trigger.

**Propositions:**

| Proposition | Listings | Designed outcome |
|---|---|---|
| MCK ≥ 1550 (Mar 2027) | EXACT + reviewed EQUIVALENT | actionable on both venues, different levels |
| MCK < 1300 | EXACT + RELATED (different reference/oracle) | RELATED never actionable |
| MCK ≥ 1600 (Jun 2027) | EXACT | — |
| MCK > 1700 | UNVERIFIED only (oracle and missing-data rule unstated) | never actionable |
| SYN ≥ 40 | — | NO_TRADE (stale index) |
| SYN-on-Z ≥ 25 | — | NO_TRADE (unknown rights) |

Everything is fictional and labelled SYNTHETIC. Nothing resembles a real asset, venue or index.

## 12. Testing guide

| Suite | What it proves |
|---|---|
| `packages/domain/test/intel.test.ts` (45) | quality, matching, resolution, lifecycle, strategies, venue isolation, publication gates, exit rules |
| `apps/api/test/intel.test.ts` (20, real PostgreSQL) | ingestion rights; per-venue pricing; RELATED/UNVERIFIED never actionable (app + DB CHECK); NO_TRADE reasons and withheld API content; idempotent re-run; paper entry freezing the exact version/plan hash; duplicate and replay; report-before-submission on the signal path; tenancy; opt-in, dedupe and kind-aware alerts; expiry; DB transition and immutability guards; audited kill switch → CANCELLED → system-attributed RISK_CONTROL exit; concurrent settlement once only; fail-closed resolution; replay walk-forward + look-ahead guard; job dedupe, lease reclaim, dead-letter, backoff; real-clock quote freshness |
| `apps/web/e2e/signals.spec.ts` | signal → venue comparison → paper entry → report with frozen signal; restricted/stale NO_TRADE with no entry; watchlist + opt-in preferences; performance labelling; mobile 390 px without horizontal overflow; another user sees no paper positions |

Mutation checks were performed for this milestone (each mutant applied, the suite run, then reverted).
**All were killed.**

| Mutant | Tests that failed |
|---|---|
| no signal link in Transaction A | 3 |
| kill switch skipped at entry | 1 |
| automated exit attributed to the user | 1 |
| look-ahead guard removed | 1 |
| alerts ignore opt-in | 1 (after strengthening) |
| alerts ignore the per-kind preference | 1 |
| rights-withheld content leaked | 1 |
| job order reversed | 8 |
| quote-clock fix reverted | 1 |

The pre-existing "must be persisted before submission" tests are unchanged and pass.

## 13. Runbook

| Situation | Action |
|---|---|
| Stop all new signal entries now | `admin:kill-switch on "<reason>"`. Live signals → CANCELLED on the next pass; signal-linked positions exit with RISK_CONTROL. Record the printed correlation id with your name. |
| Release | `admin:kill-switch off "<reason>"` |
| Jobs failing | `GET /intel/status` (counts by kind/status); `SELECT kind, last_error_category, last_error FROM jobs WHERE status IN ('QUEUED','DEAD') ORDER BY updated_at DESC` |
| Idle serverless deployment | schedule `GET /internal/pipeline` with the CRON_SECRET bearer (as for `/internal/reconcile`) |
| Unresolved proposition | check the source rights policy and whether the oracle bar exists; resolutions are never forced or guessed |

## 14. Limitations (honest status)

- **Data:**
  - Synthetic only.
  - No licensed underlying feed and no real venue data.
  - Rights for any real provider are **not** established (DEC-011 open).
- **Models:**
  - Experimental and uncalibrated.
  - Replay is on synthetic history.
  - No out-of-sample evidence on real data.
  - Nothing here shows profitability.
- **Execution:**
  - Paper only.
  - User venue eligibility is UNKNOWN.
  - No order routing.
  - There is no live code path and no dormant live code path.
- **Alerts:** in-app inbox plus optional browser notifications while the page is open. No email, SMS or
  web-push service; a $0 budget means no paid provider.
- **Scale:** the generation pass is sequential per proposition; sized for the synthetic catalogue,
  not a large universe.
- **Regulatory:** signal distribution is NOT_ASSESSED. Any public or paid use needs counsel review
  first.
- **Hosting:** not deployed. Do not describe local tests as a hosted staging deployment.
