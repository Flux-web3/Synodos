# Fundamental Intelligence — Build 4

## Scope

Build 4 adds an authenticated, paginated event-feed API and a Fundamentals page in the SYNODOS web application.

## API and user interface

- `GET /fundamental/events` requires an authenticated session and supports keyset pagination with category, lifecycle-status and verified-asset filters.
- Returns latest canonical event version only, current source attribution, confidence/severity, event time/precision and verified asset relationships.
- Events are omitted unless **all** linked source observations have current, approved, effective rights for derivation, title display, derived-output display and retained history. Disabled sources, expired/revoked/suspended rights or a missing policy fail closed.
- Asset relationships are returned only for owner-verified canonical assets; unresolved/ambiguous identities are not shown.
- The response deliberately omits model-generated summaries, raw facts, provider excerpts and article bodies until their display permissions and structured-data rights have separate, explicit handling.
- The Fundamentals page exposes category/status filters and shows provenance, attribution, event lifecycle and any verified asset association. It labels events as context, not proof of causality or a trade recommendation.

## Rights model hardening

Migration 0020 adds `can_display_derived`, independent of `can_display_title`. Existing rights rows default to false, so old grants do not silently gain permission to display derived analytics. A new rights version must explicitly grant this use. The flag cannot be true unless `can_derive` is true.

The event API requires both title-display and derived-display rights. This is needed because the feed includes normalized event classifications and event-to-asset relationships. An allowed source title alone does not authorize showing derived asset-impact context.

The ingestion pipeline also requires retention permission before network fetch and rechecks it at observation persistence. There is no implicit permanent retention where the provider has not granted it.

## Explicit exclusions

This build does not add real-coin price feeds, CEX announcement feeds, coin price-surge attribution, forecasts, model-generated summaries, event-driven trade signals or automated trading. Current SYNODOS market-data adapters remain explicitly synthetic. A displayed event is not evidence that it caused a coin-price movement.

## Validation

API and UI integration tests are authored, including current-rights filtering and summary/fact withholding. They have not been executed locally or in CI against this commit. Migration 0020 is not applied to production.
