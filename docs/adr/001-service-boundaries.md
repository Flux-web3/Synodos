# ADR-001 — Modular monolith, package boundaries and trust planes

**Status:** Proposed · **Date:** 2026-11-22 · **Traceability:** SYN-3; Notion 03 §Logical components

## Context
Repository was empty. Docs 03 recommend a modular monolith plus isolated workers; splitting only when scale and ownership justify it.

## Decision
pnpm monorepo:

| Package | Plane | May depend on | Must not |
| --- | --- | --- | --- |
| `packages/domain` | Pure deterministic logic: decimal math, EV/fees, sizing, order state machine, paper fill simulator, position accounting, risk checks, data-rights evaluator, capability validation, report snapshot hashing, zod contracts | `decimal.js`, `zod` | Perform I/O, read env, call LLMs |
| `packages/venues` | Market-data provider port (`MarketDataProvider`), mock provider, venue registry | `domain` | Submit orders. The port has **no** order methods. |
| `apps/api` | Identity, authorization, HTTP boundary, persistence, orchestration of paper trades | `domain`, `venues`, `pg`, `fastify` | Expose secrets; call any live venue endpoint |
| `apps/web` | Next.js UI; talks to API only through same-origin `/api/*` proxy | — | Hold secrets, compute authoritative finance |

The intelligence plane (research/LLM) does not exist yet; when added it emits evidence/probability snapshots only and receives no DB write access to orders, reports or ledger.

## Consequences
* Business logic is shared by both engines through `domain` (EV, fees, fills, risk) — no duplication between Probability and Scalp.
* The paper engine's pure domain logic can be placed behind a separate worker in a future deployment only if a new ADR and explicit hosting approval justify that split. A Render worker is not part of the current Vercel + Supabase target.
