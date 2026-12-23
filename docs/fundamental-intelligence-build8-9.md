# Fundamental Intelligence — Builds 8–9

## Build 8 — rights-checked event-study execution
- Adds authenticated `POST /fundamental/event-studies` for a previously recorded event version and owner-verified asset/instrument crosswalk.
- Requires a directly evidenced event-to-asset link, current verified asset identity, valid crosswalk at the event anchor, and current rights for every linked CFIE source.
- Market observations are selected from completed historical candles only. The instrument's source ID and data class must match every returned bar. `VENUE_API` requires current market-source permission for history, derivation and derived display; `SYNTHETIC` stays labelled synthetic.
- Gaps, incomplete windows, future anchors, missing policies, mixed sources/classes, and ambiguous identities fail closed. No interpolation or partial-window result is persisted.
- Persists immutable run/results with policy-version provenance and a deterministic fingerprint for idempotency.
- The answer keeps its fields: `quality` has the metrics as JSON numbers, for reading. New is `exact`: the same metrics as decimal strings, exactly as stored. Use these for any further calculation.

## Build 9 — matched-control research foundation
- Adds a deterministic nearest-neighbour control matcher restricted to same exchange, instrument kind and quote unit.
- Excludes the treated instrument, same underlying asset and controls with overlapping known event windows.
- Matches on pre-event realized volatility and quote turnover, reports median control return and abnormal return.
- Requires at least 20 matched controls; otherwise abstains. The empirical tail probability is a descriptive cross-sectional rank, not a causal p-value or proof of significance.
- Takes and returns decimal strings. A control that is exactly as unusual as the treated asset counts; with binary numbers rounding decided that. The probability is between 1/(n+1) and 1, never 0.
- This is a pure research foundation; the production event-study endpoint does not yet automatically discover, rights-check or persist control universes. Benchmark/market-model abnormal returns, confounder controls, multiple-testing correction and out-of-sample inference remain later gates.

## Validation status
- Build 7 post-event return and excursion baselines corrected to use the final pre-event close.
- Unit tests added for Build 9 control eligibility and abstention.
- Build 8 API/DB integration, migration execution and full exact-head CI remain unverified until hosted CI exposes successful job steps and a disposable PostgreSQL test environment.
- No production migration, external feed, VIE integration, scheduled scan, alert or forecast is activated.

SYNODOS remains Observe + Paper only.
