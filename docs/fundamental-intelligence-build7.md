# Fundamental Intelligence — Build 7: event-study foundation

## Purpose
Build 7 establishes identity-safe, rights-aware measurement around canonical events. It does not create a prediction model or establish causality.

## Database
- intel_asset_instrument_crosswalk: owner-managed, append-only, evidence-backed mapping between a VERIFIED CFIE asset and a market instrument. Runtime can read but cannot create or modify mappings.
- intel_event_study_runs: immutable event/version, asset, instrument, crosswalk, source, policy version, data class, timeframe, anchor and window provenance.
- intel_event_study_results: immutable pre/post returns, turnover, realized volatility, excursion metrics, counts and quality status.

## Calculation
The deterministic engine calculates pre/post close returns, quote-turnover totals and ratio, realized volatility from log returns, and maximum favourable/adverse excursions. It rejects malformed timestamps, duplicate bars, invalid OHLCV and negative turnover. It never interpolates missing bars; insufficient windows and gaps are explicitly labelled.

All of it is calculated with `Decimal` from `@synodos/domain` (40 digits), from the decimal strings of the database, never with JavaScript numbers. Results are rounded half to even once, at the end, to the scale of their columns: 12 places, turnover 10. This is methodology `event-study-v3`. The version is part of the fingerprint of a study: a study stored by v2 (binary numbers) stays unchanged, and the same request now makes a new one.

## Interpretation and rights
- Spot, perpetual and index instruments remain distinct.
- A VERIFIED asset requires a separately owner-approved crosswalk to a market instrument.
- Anchor basis is explicit: EVENT_OCCURRED, FIRST_PUBLISHED or FIRST_SEEN.
- Synthetic observations remain synthetic and cannot support real-crypto performance or forecast claims.
- A missing, expired or revoked market-data policy blocks a study. VENUE_API is not blanket permission for historical retention, derivation or display.
- Event studies are descriptive. Causal or predictive language requires matched controls, benchmarks, overlapping-event controls, confounder treatment, multiple-testing correction and out-of-sample validation.

## Exclusions
No external crypto price feed, exchange key, source enablement, scheduled job, automatic VIE hook, alert or forecast is introduced. No production migration is applied.

## Validation
Unit tests cover returns, turnover, excursions, insufficient windows, gaps and invalid inputs, and since v3 repeated sums, rounding, very small values and identical results in every run. They pass locally; there is no hosted CI result. Migration 0022 is not applied to any deployed database.
