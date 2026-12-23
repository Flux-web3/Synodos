# Architecture Decision Records

Status values: **Proposed** (awaiting owner approval), **Accepted**, **Superseded**.
Numbering follows the ADR list in Notion doc 03 ("ADRs required"); ADR-011+ are additions.

| ADR | Title | Status |
| --- | --- | --- |
| [001](001-service-boundaries.md) | Modular monolith, package boundaries and trust planes | Proposed |
| [004](004-database.md) | Portable PostgreSQL system of record | Proposed (depends on DEC-011) |
| [005](005-execution-placement-and-jobs.md) | Execution placement and durable jobs | **Accepted** (22 Dec 2026) |
| [007](007-paper-fill-model.md) | Deterministic paper fill model and decimal arithmetic | Proposed |
| [010](010-live-trading-gate.md) | Live trading is structurally absent | Proposed |
| [012](012-identity-and-sessions.md) | Identity and session management | Proposed (depends on DEC-011) |
| [013](013-trade-decision-report-persistence.md) | Trade Decision Report persistence and immutability | Proposed |
| [014](014-zero-cost-staging-topology.md) | Staging topology: one Vercel project (web + in-process API) + Supabase + GitHub | Proposed; hosting blocked at $0 (input to DEC-011) |
| [015](015-signal-registry-and-postgres-jobs.md) | Signal Registry, venue-isolated actions and a PostgreSQL job outbox | Proposed (stacked on PR #4) |
| [016](016-job-lease-protocol-and-fan-out.md) | Job lease protocol, fenced writes and per-proposition fan-out | Proposed (stacked on PR #5) |
| [017](017-pwa-and-offline-policy.md) | Installable PWA with a static-only service worker; no offline trading | Proposed — implemented behind `PWA_ENABLED` (default off); not MVP scope (DEC-016) |
