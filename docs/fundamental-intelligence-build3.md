# Fundamental Intelligence — Build 3

## Scope

Build 3 adds parsers and adapters for three official public-information sources. They are injected into the API and worker adapter registries, but remain operationally dormant until owner-controlled source rights are recorded and each source is explicitly enabled.

## Sources

| Source | Use | Class and data class | Poll interval | Caveats |
| --- | --- | --- | --- | --- |
| U.S. Bureau of Labor Statistics release calendar (iCalendar) | Upcoming U.S. economic release times | `MACRO_OFFICIAL` / `PUBLIC_EXTERNAL` | 6 hours | Covers most BLS national-office releases; schedule revisions are possible. It does not provide a directional forecast. |
| Federal Reserve Board monetary-policy RSS | Board/FOMC statements, minutes and related releases | `MACRO_OFFICIAL` / `PUBLIC_EXTERNAL` | 15 minutes | Parses title, link and publication time only; no RSS description is stored. Excludes third-party material. |
| U.S. Geological Survey significant-earthquake GeoJSON | Earthquake metadata and geospatial measurements | `HAZARD_OFFICIAL` / `PUBLIC_EXTERNAL` | 5 minutes | Event significance or proximity does not prove any crypto-market transmission mechanism or coin impact. |

## Rights and activation

Migration 0019:
- Adds `PUBLIC_EXTERNAL` as a distinct observation data class.
- Seeds three source descriptors as disabled.
- Creates no rights records and enables no source.

The durable handler checks the owner-enabled source and current ingestion rights before invoking an adapter. An absent grant or disabled source therefore blocks the HTTP fetch. Owner approval must reflect the actual terms and each intended purpose. Do not assume public availability means unrestricted retention, model processing, display, alerting, export or replay.

Attribution / handling:
- BLS-derived outputs must include retrieval date and the BLS disclaimer that BLS cannot vouch for retrieved data or subsequent analysis. Do not use the BLS logo.
- Federal Reserve Board material must cite the Board. Do not copy third-party protected materials or Board logos/seals.
- USGS information must be credited, for example “courtesy of the U.S. Geological Survey”; do not ingest third-party images.

## Event semantics

- BLS calendar items are scheduled macro events. Local date-times with TZID are converted to UTC; date-only entries retain DATE precision. No directional forecast is assigned.
- Federal Reserve RSS entries store an official title, URL and publication time. They describe information releases, not the direction of the next policy decision.
- USGS earthquake origin time and record update time are distinct. Magnitude, location, depth, significance, alert level, tsunami flag and felt count remain structured facts. Market severity is UNKNOWN and no coin asset link is inferred.

All feed responses are byte-bounded, parsed into an allowlisted structure and paginated in batches of at most 50 items. Raw calendar, RSS, GeoJSON documents, RSS descriptions, arbitrary payloads and external imagery are not persisted.

An answer that is not a complete feed, or whose entries can all not be read, is a failed scan: it is retried and then stays in the queue as a dead job with its reason. It never counts as a source without news. A single entry without a usable title, address or date is still left out without a message, as long as others can be read.

## Queue scheduling correction

Dedupe keys now include a scan ID. Cursor pages in the same scan share that ID; each completed polling cycle receives a new scan ID based on its next scheduled run time. This fixes the original permanent dedupe behavior that would otherwise stop a source from being polled again after its first scan. Poll intervals are validated between one minute and one day.

## Explicit exclusions

No CEX listing source, commercial news API, social source, tokenomics vendor, derivatives/flows vendor, LLM extraction, forecast model, surge attribution, public event API, alerts or user-facing fundamentals dashboard is included. Bybit API terms contain restrictions on replication/repackaging/commercial exploitation; Binance announcement content permissions remain unresolved. Do not connect these without written approval.

SYNODOS remains Observe + Paper only. No live execution is introduced.

## Validation

Parser and PostgreSQL integration tests are authored with offline fixtures, but have not been executed. Exact-head CI, typecheck, migration and least-privilege integration validation remain required. No production migration has been applied.


## Operator entry point

After legal/source review, an owner must create a current rights row with only permitted purposes and enable the selected source. Then an operator can run `pnpm --filter @synodos/api fundamental:scan <source-id> [batch-size]`. The CLI checks the source's current enabled state and ingest grant before enqueuing. The worker checks again before any fetch and before each persistence action. No automatic source activation or initial scan occurs at deploy time.
