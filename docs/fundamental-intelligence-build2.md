# Fundamental Intelligence — Build 2

## Scope

Build 2 adds the first executable, rights-aware event ingestion and normalization path for SYNODOS Fundamental Intelligence. It uses the existing PostgreSQL job queue, lease protocol, retries, queue isolation and job fencing. The adapter contract is dependency-injected and tested only with controlled synthetic fixtures.

## Pipeline

1. An operator or future scheduler enqueues an ingestion job for a specific source with `enqueueFundamentalSource`.
2. Before an adapter is called, SYNODOS checks that the source is owner-enabled, that the latest rights grant is effective and approved, and that the source class matches the adapter mode.
3. The adapter returns a bounded page of normalized event envelopes. Every envelope is schema-validated; raw article bodies, HTML, arbitrary payloads and model prompts are not accepted.
4. Each observation is stored with the existing separate published/event/source-update/first-seen/ingested timestamps and current source-rights version.
5. The normalizer writes an immutable canonical event version, attaches observation lineage, and optionally creates evidence-backed links to verified assets.
6. The next cursor is enqueued only after the page is processed. Cursor state is size-limited and rejects URLs and obvious credential patterns.
7. Each data write and cursor continuation is fenced by the job's active lease. Observation and event writes remain idempotent across retries and duplicate delivery.

## Rights and source classes

- `SYNTHETIC_FIXTURE` adapters may only read owner-enabled sources whose registry class is `SYNTHETIC_FIXTURE`; every observation must have data class `SYNTHETIC`.
- `LICENSED_EXTERNAL` adapters are designed for later source integration, but no external adapter is registered or enabled in this build. Their source classes and per-purpose rights must pass the same owner-managed checks; observations must be marked `LICENSED_EXTERNAL`.
- `REPLAY` observations require both history-retention and historical-replay permission.
- User-submitted observations must use a `USER_SUBMITTED` source class.
- The source registry and rights table remain owner-managed and read-only to the runtime role. Migration 0018 inserts no source or grant.

## Explicit exclusions

No RSS/news API, CEX listing API, economic calendar, macro feed, hazard feed, on-chain provider, social stream, LLM extraction, forecast, surge attribution, public event endpoint or alert delivery is connected. No source adapters are registered by the production worker by default. There is no continuous scan until a reviewed adapter is explicitly injected and a source is activated with documented rights.

SYNODOS remains Observe + Paper only. This build does not add live trading, exchange account connections, wallets, signing, custody or direct crypto spot/perpetual execution.

## Validation

The added PostgreSQL integration coverage uses only synthetic fixtures and the isolated `fundamental` test database. Exact-head CI and database migration execution are still required before merge. No migration has been applied to production.


## Scan scheduling correction

Ingestion deduplication keys include a scan ID. Cursor pages within one scan share an ID; a later polling cycle receives a new ID derived from the next run time. Repeated enqueue operations within one scan remain idempotent, while later polls are not permanently suppressed.
