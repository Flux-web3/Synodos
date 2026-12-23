# Crypto Fundamental Intelligence — Build 1

**Branch:** `feat/crypto-fundamental-event-foundation`  
**Base:** `feat/build6-close-paper-loop`  
**Build:** rights-aware source observations and canonical event foundation  
**Status:** implementation candidate; external providers are disabled and no real feed is connected.

## Scope

This build creates the first persistence and domain-contract layer for SYNODOS's crypto-focused Fundamental Intelligence capability. It is a crypto implementation slice of the already approved staged Event Intelligence Engine (EIE), not a separate event platform.

Included:
- owner-controlled content-source registry and versioned source rights;
- operation-specific permissions for ingest, metadata/headline/excerpt storage, derivation, model processing, display, alerts, export and history/replay;
- append-only source observations with distinct publication, event, source-update, first-seen and ingestion times;
- canonical event identity, immutable event versions, source lineage and calculated source-confidence classification;
- owner-controlled canonical asset identity and aliases;
- evidence-backed event-to-asset links with direct/indirect/speculative relationship types;
- deterministic timing classification so post-move information is not attributed to the initial impulse.

Not included:
- real external feed adapters or scraping;
- provider credentials, procurement or commercial permissions;
- scheduled worker jobs or a news scanner;
- LLM extraction/model-provider processing;
- tokenomics fundamentals snapshots, macro surprise models or on-chain aggregation;
- market-anomaly detection, catalyst attribution, forecasts or calibration;
- customer-facing API/UI routes, alerts or dashboards.

## Rights boundary

The runtime role can read the source registry and source rights, but cannot insert/update/delete these records. A source must be owner-enabled and have a current approved permission version before observation ingestion. Derivation checks the current rights again, so rights that expire or are suspended after ingestion block subsequent derived-event creation. A rights record never grants itself permission.

The permission flags are deliberately independent. In particular:
- ingesting metadata does not grant headline or excerpt storage;
- storing content does not grant derivation;
- derivation does not grant model-provider processing;
- derived analytics do not automatically grant display, alerts, export or historical replay.

Raw article bodies, HTML, images and arbitrary provider payloads are not stored by this build. Headline and excerpt values are accepted only within the current source grant. External sources remain disabled by default.

## Event integrity

A source observation records:
- source/publisher identifiers and a canonical HTTPS URL when permitted;
- a content hash and only explicitly permitted title/excerpt metadata;
- event, publication, source-update, first-seen and ingestion timestamps;
- source rights version and data class.

A canonical event is versioned. Source observations are linked to each version with lineage labels such as origin, syndicated copy, independent corroboration, update, correction or retraction. Syndicated copies do not increase the independent-source count. A statement of an official source (OFFICIAL_PRIMARY, MACRO_OFFICIAL, HAZARD_OFFICIAL) about its own event, whether its first one, an update, a correction or a retraction, yields PRIMARY_CONFIRMED; otherwise at least two distinct origin/independent source IDs are required for independently corroborated classification.

The canonical key is versioned and combines normalized title, event category, UTC event day and verified canonical asset IDs. It is a deterministic grouping key, not a claim that semantic duplicate detection is solved. Ambiguous cases must be reviewed rather than automatically merged.

The key finds an event the first time it is reported. After that, an entry of an **official** source is recognised by the ID the source gives it, so a corrected title or date is a new version of the same event and not a second event. See [Build 3, corrections](fundamental-intelligence-build3.md#corrections-by-the-source).

Coin identity uses a canonical asset ID and, where available, chain/network plus contract address. Ticker matches alone are insufficient for a high-confidence asset link. Only assets whose identity status is VERIFIED can receive event-to-asset links. Each link records a mechanism and source observations supporting the exact event version.

## Causal-time rule

The helper `classifyCatalystTiming` returns:
- `PRE_MOVE_EVIDENCE` when both publication and first-seen timestamps precede or equal the move start;
- `POST_MOVE_CONTEXT_ONLY` when either timestamp is later;
- `UNKNOWN_TIMING` when either timestamp is missing.

This only determines temporal eligibility; it does not prove causal impact. Attribution still needs market benchmarks, alternative explanations and review.

## Database and security

Migration `0017_crypto_fundamental_event_foundation.sql` adds the registry, rights, source-observation, event, asset and link tables. Append-only update/delete and truncate guards protect evidence. The migration preserves the existing `apply_app_grants()` least-privilege model and adds the new tables:
- source registry and rights: runtime SELECT only;
- canonical asset identity and aliases: runtime SELECT only;
- observation/event/version/lineage/link evidence: runtime SELECT + INSERT.

Only an owner-controlled process can onboard or enable a source, approve its terms or create/verify canonical coin identities. The runtime has no path to approve its own providers.

## Synthetic test coverage

The test suite covers rights expiry/suspension and operation-specific permission checks; strict input validation; deterministic canonical event keys; causal-time classification; idempotent source observation writes; disabled-source rejection; runtime inability to administer rights; primary-source confidence; event-version idempotency; source-rights recheck at derivation time; idempotent event-to-asset links; and rejection of ambiguous asset identities.

All fixtures use synthetic data and `example.org`. No real market or news source is queried.

## Release status and next builds

This is infrastructure, not a user-visible news scanner. The next safe implementation sequence is:
1. add source registry/admin governance and read-only API inspection endpoints;
2. build deterministic adapters for approved official primary sources, with no real feed enabled until rights records exist;
3. add tokenomic and event-calendar snapshot contracts;
4. integrate event-to-VIE anomaly attribution;
5. add reviewable event/fact extraction;
6. build market-response event studies and calibrated up/down/volatility forecasts;
7. deliver Catalyst Radar, Coin Fundamental Dossier and Surge Explained UI.

SYNODOS remains Observe + Paper. Nothing in this build creates live orders, account connections, signing, custody or crypto Spot/perpetual execution.
