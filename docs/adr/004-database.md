# ADR-004 — Portable PostgreSQL system of record

**Status:** Proposed · **Depends on:** DEC-011 (Open) · **Traceability:** SYN-9; Notion 07; Supabase Workload Fit §6

## Context
Earlier architecture research mentioned Supabase Auth/RLS; the current proposed hosted system of record is Supabase PostgreSQL, while SYNODOS-owned sessions remain the implemented application identity model (Supabase Auth is not adopted). The brief also named Render PostgreSQL; DEC-011 remains open. Nothing may be provisioned without approval.

## Decision
* Target **PostgreSQL 16**, standard SQL only. No `auth.*` schema, no Supabase-only extensions. `pgcrypto` is not required (UUIDs via `gen_random_uuid()`, core since PG13).
* Money/price/quantity columns are `NUMERIC(24,10)`; all timestamps `timestamptz` in UTC.
* Migrations are ordered SQL files in `apps/api/migrations`, applied by a small runner that takes an advisory lock, runs each file in a transaction, and records a SHA-256 checksum; an edited, already-applied migration aborts startup.
* Append-only tables (`audit_events`, `order_events`, `fills`, `ledger_entries`, `trade_report_versions`, `trade_report_events`) are protected by triggers that reject `UPDATE`/`DELETE`/`TRUNCATE`.
* Tenant isolation is enforced in the service layer (every user-owned query is keyed by `user_id`) with cross-tenant negative tests. **RLS is deferred** until DEC-011: if Supabase is approved, add RLS policies as defence in depth using a session GUC rather than `auth.uid()` so the API path stays portable.
* Raw high-frequency books are not stored; only decision-time snapshots.

## Amendment — 22 Nov 2026 (post-Sprint 0 audit, finding D3)
* **Role split.** Migrations run with the owner credential (`DATABASE_MIGRATION_URL`); the application runs as
  `synodos_app` (NOSUPERUSER, NOBYPASSRLS) with grants applied by `apply_app_grants()` (migration 0007, re-run
  after every migration). Append-only tables: SELECT/INSERT only. Rationale: an owner connection can
  `DISABLE TRIGGER`, so trigger-based immutability is only a guarantee when the runtime is not the owner.
* Deployed startup **refuses** an over-privileged runtime role and any migration drift; `/health/ready` returns 503
  on drift.
* Supabase Data API roles `anon`/`authenticated` are revoked when present (unverified on Supabase until a project exists).
* TLS: `verify-full` mandatory in production, optional pinned CA (`DATABASE_SSL_CA_FILE`).

## Amendment — 22 Nov 2026 (PR #1 final review, R1–R3)
* Runtime UPDATE is column-level (migration 0008); order/position/portfolio guard triggers bind every role.
* The privilege check treats membership in the owner role as ownership (`pg_has_role … 'MEMBER'`).
* Supabase lockdown also covers `service_role`, default privileges and schema `USAGE`, re-applied after every migration.

## Amendment — 22 Nov 2026 (WP3)
* Migration 0009 revokes PUBLIC's default USAGE on schema `public`. Only the owner and `synodos_app` can resolve it. This was found by `scripts/db/verify-lockdown.sql` (L2). Test setup now recreates `public` exactly as PostgreSQL ships it, so privilege tests match real clusters.
* Executable verification: `scripts/db/verify-lockdown.sql` (owner) and `scripts/db/verify-runtime-negative.sql` (runtime). See docs/ops/supabase-security-verification.md.

## Connection guidance
Historical Render-worker connection guidance: Render → Supabase may use Supavisor **session** mode, port 5432, TLS (`DATABASE_SSL=verify-full` with the Supabase CA in `DATABASE_SSL_CA_FILE`). This is not the current staging topology; the current proposed in-process API runtime uses Supavisor transaction mode (:6543).

## Historical interim amendment — 23 Nov 2026 (Neon Free proposal; superseded later the same day by the revised ADR-014)
* The interim zero-cost proposal for internal staging used **Neon Free** (PostgreSQL 16); it was superseded by the later same-day decision to target Supabase PostgreSQL. No Neon project was provisioned for SYNODOS. The emulation and role-safety observations below are retained as engineering history. Its owner is not a superuser: it is a member of
  `neon_superuser` and holds CREATEROLE/CREATEDB directly. Verified in emulation by
  `scripts/db/neon-emulation-test.sh` (now `provider-emulation-test.sh PROVIDER=neon`), which runs in CI: migrations, lockdown and the full integration
  suite.
* The runtime role **must be created with SQL**. Roles created in the Neon console join `neon_superuser`,
  which can read and write every table. Such a role is refused by the startup check and by
  `verify-lockdown.sql` (tested).
* Migration 0010: `apply_app_grants()` revokes PUBLIC's EXECUTE on itself on every run. This was found in
  the encrypted backup/restore drill. Lockdown check R7 covers it.
* Backups for staging are logical and encrypted (`scripts/db/backup-encrypted.sh`). No managed backup or
  PITR is claimed.

## Amendment — 23 Nov 2026 (Vercel + Supabase reassessment, ADR-014 revised)
* Staging targets **Supabase PostgreSQL**. The runtime connects through **Supavisor transaction mode (:6543)**
  with `DATABASE_POOL_MODE=transaction`: no startup parameters, and the role carries `statement_timeout`
  (startup refuses otherwise). Migrations, verification and backups use a session connection.
* Supabase-shaped emulation (non-superuser `postgres`, Data API roles, legacy default privileges) runs in
  CI (`scripts/db/provider-emulation-test.sh`). The integration suite also runs through PgBouncer in
  transaction mode as a Supavisor stand-in. **Neither is a real-project verification.**
* Migration 0011: shared rate-limit slots (serverless) and an index for the reconciler's candidate query.
* The Data API is intended to remain disabled in the Supabase dashboard; migrations 0007–0012 apply database lockdown/grant controls independently. Real-project verification remains outstanding.

## Consequences
Switching between Neon, Supabase and a paid PostgreSQL is a connection-string change plus RLS work. Supabase Storage/backups policy is out of scope until provisioning.
