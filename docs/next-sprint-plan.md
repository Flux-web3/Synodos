# Next milestone plan — "Close the paper loop": durable jobs, settlement, forecast scoring

> **Status update — 24 November 2026:** This was the proposed pre-build plan. Its core scope has since been implemented on synthetic fixtures in open, unmerged PR #5: PostgreSQL job outbox, immutable Signal Registry and venue actions, persisted synthetic forecasts/resolutions, paper settlement, scoring/replay, signal-linked paper entries/reports and the performance view. Current PR #5 head `02f67e50178d424e5f4daa90849c8f7490c9abcd` passed hosted CI run [45456750761](https://github.com/Flux-web3/Synodos/actions/runs/45456750761). The implementation-code tests were recorded on earlier head `d888846` in run [45395168486](https://github.com/Flux-web3/Synodos/actions/runs/45395168486). PR #5 remains open/unmerged and is not deployed. Treat the original scope and estimates below as a historical plan, not uncompleted work to schedule again. The next engineering follow-up identified in PR #5 review is job-lease heartbeat, per-claim ownership tokens, graceful worker drain and bounded per-proposition fan-out. Model calibration on real data remains blocked by licensing and is not established by synthetic scoring.

**Status: proposed (needs owner approval, decision A-3).** Two-week sprint; no dates are committed
because team capacity is unknown (DEC-010). The plan was built from the Notion backlog
(89 items, queried 22 Nov 2026) and DEC-016.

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
- The worker uses the least-privilege `synodos_app` role. Jobs table grants: SELECT/INSERT/UPDATE, no DELETE.
- Every new user-owned endpoint gets a cross-tenant test.

## 4. Definition of Done (milestone)

1. All acceptance criteria above are met, each with a linked test.
2. Gates are green locally and in hosted CI: `format:check`, `lint`, `typecheck`, `test`, `build`, `test:e2e`.
3. An E2E journey covers: paper entry → synthetic resolution → settlement → report SETTLED → score updated.
4. Settlement accounting invariant (property test):
   Σ ledger = starting cash + Σ realized P&L, and a settled position has quantity 0 and cost basis 0.
5. Crash test: kill the worker mid-job; the job is re-leased and applied exactly once.
6. Migrations are new numbered files only. The ADR-005 amendment records the worker topology.
7. Implementation log and Notion statuses are updated only after AC verification. Nothing is marked Done
   without owner review.

## 5. Started in this session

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
