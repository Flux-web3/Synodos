# Historical milestone plan — "Close the paper loop": durable jobs, settlement, forecast scoring

> **Status — 25 November 2026:** This is a historical pre-build plan, retained for traceability. The core synthetic Observe + Paper scope was implemented on open, unmerged PR #5: PostgreSQL job outbox and server/in-process pipeline triggers, immutable Signal Registry and venue actions, synthetic forecasts/resolutions, paper settlement, scoring/replay, signal-linked paper entries/reports and the performance view. Current PR #5 head `02f67e50178d424e5f4daa90849c8f7490c9abcd` passed all three required hosted CI jobs in run [45456750761](https://github.com/Flux-web3/Synodos/actions/runs/45456750761). PR #5 remains open/unmerged and is not deployed. The original scope and estimates below are not current work to schedule again. Follow-up hardening: job-lease heartbeat, per-claim ownership tokens, graceful worker drain and bounded per-proposition fan-out. Real-world calibration remains blocked by licensed-data and regulatory gates; synthetic scores are diagnostics only.

**Status: Historical / superseded as an active delivery plan.** The original two-week duration and unvalidated capacity assumptions are not commitments. See ADR-005 and the implementation log for current engineering state.

## 1. Why this milestone

**Pre-build rationale (22 November 2026; historical):** Under DEC-016, the intended MVP loop was a signal that is paper-traded, resolved and scored. At that point, the loop stopped at manual position closure: resolution, immutable forecast records and durable background work were still being designed. PR #5 subsequently implemented the synthetic version of this loop; this paragraph explains the original motivation, not the current code state.

Signal work (SYN-78 to SYN-89) builds on these three foundations. None of them needs external data
rights, so all of them can proceed on SYNTHETIC fixtures while SYN-87/88 remain Blocked.

## 2. Scope (backlog traceability)

| # | Work | Backlog | Points (Notion) | Acceptance criteria covered this sprint |
| --- | --- | --- | --- | --- |
| 1 | **Forecast scoring engine** (domain): Brier, log loss, base-rate skill, reliability buckets, segmentation, small-sample warnings | SYN-24 | 5 | Brier + log loss; reliability by bucket; segment by category/horizon/model with sample sizes; small-sample warnings; compare versions/baselines. **Started; see §5** |
| 2 | **Immutable forecast records**: `forecasts` append-only table (probability, uncertainty, model/feature version, evidence ids, market snapshot id, provider and cost metadata, `expires_at`); user-estimate forecasts captured from every probability preview/entry; an expired forecast cannot back a new entry | SYN-22 | 5 | All six SYN-22 AC; binary sums-to-one/range; NaN rejected |
| 3 | **Durable PostgreSQL job outbox**: `jobs` table with idempotency key, retry schedule, attempts and lease state; `FOR UPDATE SKIP LOCKED` claims, bounded retries/backoff, dead-letter state and idempotent persisted effects. PR #5 runs the pipeline through API/server timers, a throttled serverless trigger and a protected internal route; no separate Render worker/paid queue is selected | SYN-56 (outbox dependency); ADR-005 | 5 (enabler) | Retryable jobs; idempotent effects; observable dead letters. Execution is at-least-once, not exactly-once; production hardening still needs lease heartbeat, per-claim token, graceful drain and bounded fan-out |
| 4 | **Simulated settlement**: synthetic resolution events for mock markets (`market_resolutions`, append-only, source `SYNTHETIC`); a settlement job posts `SETTLEMENT` ledger entries through `settle()`; positions close; report moves to `SETTLED` with a POST_TRADE event; VOID refunds cost basis | SYN-32 (ledger tracks settlement), SYN-52 | 8 | Ledger tracks fills/fees/**settlement**; positions/balances derive from the ledger; realized vs unrealized distinct; accounting invariants tested; paper never mixes with live |
| 5 | **Scoring read model and UI**: `/analytics/forecasts` endpoint (user-scoped) and a page with the reliability table, Brier/log loss vs the base rate, sample-size warnings, labelled "SIMULATED OUTCOMES" | SYN-24, groundwork for SYN-86 | — | Include all eligible forecasts, not only traded ones; small-sample warning visible |
| 6 | **Ops carry-over**: Resend mail adapter behind `MAIL_TRANSPORT=resend` (sandbox only, after approval); dual-key proxy-secret rotation; Actions pinned to SHAs | SYN-6, A-2 | — | — |

Out of scope:

- real market data or resolution sources (DEC-015/017);
- the signal registry itself (SYN-78; originally deferred to a following sprint in this pre-build plan, but subsequently implemented on synthetic fixtures in PR #5);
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
5. Crash/retry check: after lease expiry, a failed job can be reclaimed and persisted effects remain idempotent. The worker does not provide exactly-once processing; lease heartbeat and per-claim ownership-token hardening remain follow-up work.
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

**Updated status — 25 November 2026:** the scoring implementation is wired to persisted synthetic forecasts in PR #5, including Brier/log-loss and baseline/reliability metrics. SYN-24 remains **In Progress** because synthetic scoring does not establish calibrated performance on licensed, representative real outcomes; keep real-data calibration explicitly blocked by data-rights and validation gates.

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| Synthetic resolutions make scores meaningless as evidence of skill | Label everything SIMULATED. Scores validate the pipeline, not a model |
| Job-lease and worker concurrency risks | Add lease heartbeat, per-claim ownership token, graceful drain and bounded per-proposition fan-out before raising workload; preserve idempotent effects |
| Re-scheduling completed scope | Signal registry, matching, venue actions, paper linkage and synthetic scoring are implemented in PR #5; retain Review status until PR review/merge and do not mark licensed data or real-world calibration Done |
