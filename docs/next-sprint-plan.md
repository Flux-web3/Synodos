# Next milestone plan — "Close the paper loop": durable jobs, settlement, forecast scoring

> **Historical:** the scope of Build 6, whose development closed on 22 Dec 2026. Next: [next-build-plan.md](next-build-plan.md).

**Status (22 Dec 2026): items 1–5 implemented in Build 6 (PR #11, stacked on PR #9), awaiting owner review;
item 6 remains excluded (no paid or external services).** Originally proposed for owner approval (decision
A-3). Built from the Notion backlog (89 items, queried 22 Nov 2026) and DEC-016. How it was built, and the
places where the implementation differs from this plan, are in [paper-loop.md](paper-loop.md).

| # | Build 6 status | Where it differs from the plan below |
| --- | --- | --- |
| 1 | Implemented; wired to persisted forecasts; log-loss terms memoized | — |
| 2 | Implemented as `user_forecasts` (user-owned) | captured on an explicit *Record forecast* action, not on every preview (the preview stays pure) |
| 3 | Implemented as job kind `EXECUTE_PAPER_ORDER` on the **existing** `jobs` outbox and worker (Build 3–4) | the reconciler stays in the API process and in the cron trigger; the worker gained `--once` |
| 4 | Implemented as `market_resolution_events` + `market_settlements` | corrections and disputes included; a correction after settlement posts compensating entries |
| 5 | Implemented: `GET /analytics/forecasts` and `/analytics` | adds a market-implied baseline and segments |
| 6 | Not started (excluded from Build 6) | — |

## 1. Why this milestone

Under DEC-016, every MVP feature is a signal that is paper-traded, resolved and then scored. Today the
loop stops at "position open/closed by a manual exit":

- nothing resolves a market;
- nothing records a forecast as an immutable, scoreable object;
- background work runs inside the API process.

Signal work (SYN-78 to SYN-89) builds on these three foundations. None of them needs external data
rights, so all of them can proceed on SYNTHETIC fixtures while SYN-87/88 remain Blocked.

## 2. Scope (backlog traceability)

| # | Work | Backlog | Points (Notion) | Acceptance criteria covered this sprint |
| --- | --- | --- | --- | --- |
| 1 | **Forecast scoring engine** (domain): Brier, log loss, base-rate skill, reliability buckets, segmentation, small-sample warnings | SYN-24 | 5 | Brier + log loss; reliability by bucket; segment by category/horizon/model with sample sizes; small-sample warnings; compare versions/baselines. **Started; see §5** |
| 2 | **Immutable forecast records**: `forecasts` append-only table (probability, uncertainty, model/feature version, evidence ids, market snapshot id, provider and cost metadata, `expires_at`); user-estimate forecasts captured from every probability preview/entry; an expired forecast cannot back a new entry | SYN-22 | 5 | All six SYN-22 AC; binary sums-to-one/range; NaN rejected |
| 3 | **Durable job outbox and worker**: `jobs` table (type, payload, idempotency key, `run_after`, attempts, lease owner/expiry, `DEAD` state); `FOR UPDATE SKIP LOCKED` claiming; bounded exponential retry; separate worker entrypoint (`dist/worker.js`); reconciler moved into it | SYN-56 (outbox dependency); ADR-005 | 5 (enabler) | Retries idempotent and do not duplicate timeline events; a worker crash re-leases the job; a dead-letter is visible |
| 4 | **Simulated settlement**: synthetic resolution events for mock markets (`market_resolutions`, append-only, source `SYNTHETIC`); a settlement job posts `SETTLEMENT` ledger entries through `settle()`; positions close; report moves to `SETTLED` with a POST_TRADE event; VOID refunds cost basis | SYN-32 (ledger tracks settlement), SYN-52 | 8 | Ledger tracks fills/fees/**settlement**; positions/balances derive from the ledger; realized vs unrealized distinct; accounting invariants tested; paper never mixes with live |
| 5 | **Scoring read model and UI**: `/analytics/forecasts` endpoint (user-scoped) and a page with the reliability table, Brier/log loss vs the base rate, sample-size warnings, labelled "SIMULATED OUTCOMES" | SYN-24, groundwork for SYN-86 | — | Include all eligible forecasts, not only traded ones; small-sample warning visible |
| 6 | **Ops carry-over**: Resend mail adapter behind `MAIL_TRANSPORT=resend` (sandbox only, after approval); dual-key proxy-secret rotation; Actions pinned to SHAs | SYN-6, A-2 | — | — |

Out of scope:

- real market data or resolution sources (DEC-015/017);
- the signal registry itself (SYN-78, which starts next sprint and builds on items 2 and 3);
- live anything (ADR-010).

## 3. Key design rules

- Settlement and scoring are deterministic domain code over decimals. LLMs never compute P&L, payouts or scores.
- Resolution events are append-only. A corrected resolution is a new event that supersedes the old one; it
  never updates it. Settlement is idempotent per (position, resolution event).
- Fail closed: an ambiguous or disputed resolution leaves the position open, flags it
  `RESOLUTION_REVIEW`, and does not settle.
- Synthetic resolutions are labelled `SYNTHETIC` end to end (DB, API, UI). They are never presented as
  real outcomes.
- The worker uses the least-privilege `synodos_app` role. Jobs table grants: SELECT/INSERT, UPDATE on
  lifecycle columns, and DELETE only through the retention guard (SUCCEEDED rows older than one hour).
- Every new user-owned endpoint gets a cross-tenant test.

## 4. Definition of Done (milestone)

1. All acceptance criteria above are met, each with a linked test.
2. Gates are green locally and in hosted CI: `format:check`, `lint`, `typecheck`, `test`, `build`, `test:e2e`.
3. An E2E journey covers: paper entry → synthetic resolution → settlement → report SETTLED → score updated.
4. Settlement accounting invariant (property test):
   Σ ledger = starting cash + Σ realized P&L, and a settled position has quantity 0 and cost basis 0.
   As built: Σ ledger(report) = Σ ledger realized(report) = position realized P&L + Σ corrections.
5. Crash test: kill the worker mid-job; the job is re-leased and applied exactly once.
6. Migrations are new numbered files only. The ADR-005 amendment records the worker topology.
7. Implementation log and Notion statuses are updated only after AC verification. Nothing is marked Done
   without owner review.

## 5. Started before Build 6 (historical)

**Item 1 — the forecast scoring engine is implemented** in `packages/domain/src/scoring/forecast.ts`
(`scoreForecasts`, `scoreBySegment`). It has 11 unit tests with hand-computed values:

- Brier 0.125, log loss 0.4003674357, BSS 0.5 on the reference set;
- bucket boundaries, including p = 1;
- VOID exclusion and clamping of certain-but-wrong forecasts;
- null metrics on empty input and a degenerate baseline;
- fail-closed validation and deterministic segmentation.

**Status:** implemented and unit-tested. It is not yet wired to persisted forecasts (that is item 2), so
SYN-24 stays **In Progress**, not Done.

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| Synthetic resolutions make scores meaningless as evidence of skill | Label everything SIMULATED. Scores validate the pipeline, not a model |
| Worker split adds a second process to staging (cost) | The worker can run in-process behind a flag until staging approval; the code path is the same |
| Scope creep into the signal registry | Signal registry is explicitly next sprint; items 2–3 are its prerequisites |
