# ADR-004 — Portable PostgreSQL system of record

**Status:** Proposed · **Depends on:** DEC-011 (Open) · **Traceability:** SYN-9; Notion 07; Supabase Workload Fit §6

## Context
Docs recommend Supabase PostgreSQL/Auth/RLS; the brief named Render PostgreSQL; DEC-011 is open. Nothing may be provisioned without approval.

## Decision
* Target **PostgreSQL 16**, standard SQL only. No `auth.*` schema, no Supabase-only extensions. `pgcrypto` is not required (UUIDs via `gen_random_uuid()`, core since PG13).
* Money/price/quantity columns are `NUMERIC(24,10)`; all timestamps `timestamptz` in UTC.
* Migrations are ordered SQL files in `apps/api/migrations`, applied by a small runner that takes an advisory lock, runs each file in a transaction, and records a SHA-256 checksum; an edited, already-applied migration aborts startup.
* Append-only tables (`audit_events`, `order_events`, `fills`, `ledger_entries`, `trade_report_versions`, `trade_report_events`) are protected by triggers that reject `UPDATE`/`DELETE`/`TRUNCATE`.
* Tenant isolation is enforced in the service layer (every user-owned query is keyed by `user_id`) with cross-tenant negative tests. **RLS is deferred** until DEC-011: if Supabase is approved, add RLS policies as defence in depth using a session GUC rather than `auth.uid()` so the API path stays portable.
* Raw high-frequency books are not stored; only decision-time snapshots.

## Connection guidance
Render → Supabase: Supavisor **session** mode, port 5432, TLS (`DATABASE_SSL=require`). Do not use the shared transaction pooler for persistent workers.

## Consequences
Switching between Supabase and Render PG is a connection-string change plus RLS work. Supabase Storage/backups policy is out of scope until provisioning.
