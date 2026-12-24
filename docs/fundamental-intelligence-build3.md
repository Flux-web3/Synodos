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

### How a scan ends

| Outcome | Meaning | Job |
| --- | --- | --- |
| `PROCESSED` | every entry was read | succeeded |
| `PARTIAL` | some entries could not be read; the others are stored | succeeded, with a warning |
| `EMPTY` | a complete feed without entries | succeeded |
| `UNAVAILABLE` | no connection, no answer within 15 seconds, or an HTTP error | retried |
| `INVALID` | an answer that is not a complete feed, or of which no entry can be read | retried |
| `FAILED` | not the fault of the source: the database, a missing permission, a source that is switched off | retried, or dead if it can never succeed |

An entry that cannot be read is named in one structured warning per scan (`fundamentalScan`: source, job, number of entries, and for at most 20 of them the position, a shortened ID and the reason: `INCOMPLETE_ENTRY`, `MISSING_ID`, `MISSING_TITLE`, `MISSING_DATE`, `INVALID_DATE`, `FUTURE_DATE`, `INVALID_LINK`, `INVALID_FIELD`). Its content is not logged; of an ID that is a link only host and path are, without user, password and query. Dates that do not exist (30 February, 25 o'clock, an unknown time zone) count as unreadable; before, they were moved to another day.

`admin:jobs status` and the internal operations status list the last scan of each source under `fundamentalSources`: outcome, readable and unreadable entries, failed attempts in a row, last success. It is kept in `pipeline_checkpoints` as `fundamental:<source>`; no migration is needed.

### Outages

One job tries five times with growing pauses (5, 10, 20, 40 seconds). Until December 2026 the chain of scans ended there, after about 75 seconds, until an operator started it again. Now every scheduler tick (API and worker) also starts the latest failed scan of a source again, after 5, 10, 20, 40 and then every 60 minutes:

- in the same row (`requeue_count`), so an outage of any length adds no jobs, and only while no other scan of that source waits or runs;
- from the beginning of the feed, because it may have changed; what is already stored is recognised and not stored twice;
- never for a job that failed permanently (unknown source, wrong payload) and never for a source that is switched off. These stay dead for `admin:jobs dead`. A source that is switched on again continues by itself;
- never for a source that nobody has started. There is still no automatic activation.

Between two rounds the job is dead and visible as such. If a second chain appears for one source (a scan started by hand, a dead job retried by an operator), it ends as soon as another scan is waiting. The queues of the sources are separate, so one that fails does not delay the others.

## Queue scheduling correction

Dedupe keys now include a scan ID. Cursor pages in the same scan share that ID; each completed polling cycle receives a new scan ID based on its next scheduled run time. This fixes the original permanent dedupe behavior that would otherwise stop a source from being polled again after its first scan. Poll intervals are validated between one minute and one day.

## Explicit exclusions

No CEX listing source, commercial news API, social source, tokenomics vendor, derivatives/flows vendor, LLM extraction, forecast model, surge attribution, public event API, alerts or user-facing fundamentals dashboard is included. Bybit API terms contain restrictions on replication/repackaging/commercial exploitation; Binance announcement content permissions remain unresolved. Do not connect these without written approval.

SYNODOS remains Observe + Paper only. No live execution is introduced.

## Validation

Parser and PostgreSQL integration tests are authored with offline fixtures, but have not been executed. Exact-head CI, typecheck, migration and least-privilege integration validation remain required. No production migration has been applied.


## Operator entry point

After legal/source review, an owner must create a current rights row with only permitted purposes and enable the selected source. Then an operator can run `pnpm --filter @synodos/api fundamental:scan <source-id> [batch-size]`. The CLI checks the source's current enabled state and ingest grant before enqueuing. The worker checks again before any fetch and before each persistence action. No automatic source activation or initial scan occurs at deploy time.
