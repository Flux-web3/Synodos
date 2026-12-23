# Fundamental Intelligence — Build 6

## Scope

Build 6 adds the first queryable point-in-time event-to-coin context layer for investigating a measured price move. It is deliberately a context and evidence-ranking feature, not a causal inference system, predictive model or trading strategy.

## User workflow

An authenticated user selects a VERIFIED coin identity, enters the start time of a previously observed move, and requests a retrospective event-evidence report. The report uses the existing canonical event, event-version, asset-link, source-lineage and rights records. It does not detect a move or query a live price feed.

## Timing classification

The timing classifier distinguishes four cases:

- `SCANNER_KNOWN_BEFORE_MOVE`: publication, first-seen, ingestion, source update (when present), canonical event-version creation and verified-asset linking all predate or equal the move start.
- `PUBLISHED_PRE_MOVE_NOT_READY`: publication predates the move, but at least one scanner availability step completed after the move began.
- `PUBLISHED_AFTER_MOVE`: source publication is after the move start.
- `PUBLICATION_TIME_UNKNOWN`: no reliable publication timestamp is available.

This avoids equating an old story discovered after a move with information available to the scanner before the move. A missing publication timestamp is not replaced with the event-occurrence time.

## Candidate tiers

`POTENTIAL_CATALYST` is intentionally strict. The complete evidence chain must be scanner-known before the move; the latest event must not be unconfirmed; its asset relationship must be DIRECT with HIGH confidence; and source confidence must be PRIMARY_CONFIRMED or INDEPENDENTLY_CORROBORATED. The specific lineage that establishes this confidence must itself have been available before the move: PRIMARY_CONFIRMED requires an OFFICIAL_PRIMARY, MACRO_OFFICIAL or HAZARD_OFFICIAL ORIGINATES observation that was scanner-known before the move. INDEPENDENTLY_CORROBORATED requires at least two distinct source IDs with ORIGINATES or INDEPENDENT_CORROBORATION lineage, each scanner-known before the move. An early syndicated copy cannot make a later official confirmation look predictive.

Other cases remain related context, not-ready evidence, post-move context, unknown timing, or retracted/superseded evidence. A potential-catalyst label remains a research candidate, not proof of causality.

The API always returns `causality: NOT_ESTABLISHED` and `directionalImpact: NOT_INFERRED`. It produces no upside/downside probability, event impact score, or trading recommendation.

## Rights and identity

The API reads through a repeatable-read snapshot and requires:
- a canonical asset with VERIFIED identity status;
- enabled source descriptors;
- current APPROVED source rights inside their effective/expiry/revocation window;
- current permission for derivation, title display, derived display and history retention for every source linked to the event version.

Evidence rows are restricted to observations that support the exact linked event version. A source that is disabled or whose current rights are insufficient makes the event invisible. The endpoint returns only allowed source metadata and timestamps; it does not return excerpts, raw article text, generated summaries or raw structured facts.

## API and UI

Authenticated endpoint:

`GET /fundamental/attribution?assetId=<verified-asset-id>&moveStartedAt=<ISO-8601-with-timezone>&limit=25`

The Fundamentals page includes a manual "Investigate a past move" panel. The user enters a local move-start time; the client converts it to an explicit ISO timestamp before making the request. The API rejects future move-start times so this retrospective endpoint cannot be used as a forward-looking forecast.

## Explicit exclusions

- No real crypto price/volume feed or automatic VIE surge trigger.
- No CEX announcement/news feed activation.
- No LLM extraction, sentiment scoring, causal model, prediction probabilities or alerting.
- No automatic coin identity inference or linking from ticker text.
- No live execution or changes to SYNODOS Observe + Paper scope.

## Validation

Pure tests cover all timing classes and ensure that qualifying primary or independent lineage evidence itself was scanner-known before the move; an early syndicated copy cannot substitute for later official confirmation, and independent corroboration requires distinct source IDs. PostgreSQL/API tests cover a strict potential-catalyst candidate, delayed processing, future-time rejection, unverified-asset refusal and current-rights suspension.

These are authored tests. They are not claimed passed until exact-head hosted CI and PostgreSQL migration/integration checks have run successfully. No migration is needed for Build 6, and no production migration or external feed activation is part of this build.
