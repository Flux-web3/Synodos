-- 0011: shared rate-limit counters (serverless) and a reconciliation index.
--
-- Why: on serverless hosts (Vercel Functions) requests are served by several short-lived instances. The
-- in-memory rate-limit store is per instance, so brute-force limits multiplied with the number of
-- instances and reset on every cold start. Counters now live in PostgreSQL when RATE_LIMIT_STORE=postgres
-- (apps/api/src/db/rateLimitStore.ts).
--
-- Design (bounded, private, fail-safe):
--   - exactly 65,536 slots (slot = first 16 bits of the bucket hash): the table cannot grow without bound
--     whatever the number of client IPs, and no runtime DELETE is needed;
--   - bucket_key is SHA-256(route | client key): raw client IPs are never stored;
--   - one atomic INSERT ... ON CONFLICT DO UPDATE per request, with windows measured by the database clock,
--     so every instance sees the same counter;
--   - when two buckets collide in a slot during a live window they share the counter. That can only make
--     limiting stricter, never weaker. A collision is rare: 65,536 slots against a handful of keys per minute.
--
-- The runtime role gets SELECT, INSERT and UPDATE(bucket_key, hits, window_ends_at) through apply_app_grants()
-- (the body below is 0010's plus the rate_limit_slots entry). No DELETE or TRUNCATE.
-- Rollback: a new migration that drops the table and restores 0010's function body.

CREATE TABLE rate_limit_slots (
  slot integer PRIMARY KEY CHECK (slot >= 0 AND slot < 65536),
  bucket_key text NOT NULL CHECK (bucket_key ~ '^[0-9a-f]{64}$'),
  hits integer NOT NULL CHECK (hits >= 1),
  window_ends_at timestamptz NOT NULL
);

-- The reconciler's candidate query (status + age) without scanning every order.
CREATE INDEX orders_reconcile_idx ON orders (updated_at) WHERE status IN ('AUTHORIZED', 'UNKNOWN');

CREATE OR REPLACE FUNCTION apply_app_grants() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  append_only text[] := ARRAY[
    'audit_events', 'venue_data_rights_policies', 'capability_profiles', 'fee_schedules',
    'market_snapshots', 'strategy_versions', 'evidence_items', 'risk_policies', 'trade_decisions',
    'trade_report_versions', 'trade_report_events', 'order_events', 'fills', 'ledger_entries',
    'trade_report_exports', 'strategies'];
  -- Reference caches refreshed by upsert (no financial meaning; guarded by CHECK constraints).
  reference text[] := ARRAY['venues', 'markets'];
  -- table => columns the application updates. Everything else on these tables is immutable to the runtime.
  updatable jsonb := '{
    "users":                 ["display_name", "password_hash", "password_changed_at", "updated_at"],
    "sessions":              ["last_seen_at", "idle_expires_at", "revoked_at", "revoked_reason"],
    "password_reset_tokens": ["used_at"],
    "user_settings":         ["timezone", "default_time_in_force", "email_notifications", "updated_at"],
    "research_runs":         ["status", "completed_at"],
    "trade_reports":         ["status", "closed_at"],
    "orders":                ["status", "updated_at", "filled_quantity", "average_fill_price", "cancel_reason", "reserved_amount"],
    "positions":             ["quantity", "cost_basis", "realized_pnl", "fees_paid", "status", "closed_at", "updated_at"],
    "portfolios":            ["created_at"],
    "rate_limit_slots":      ["bucket_key", "hits", "window_ends_at"]
  }'::jsonb;
  t text;
  cols text;
  r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synodos_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO synodos_app';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM synodos_app';
    FOREACH t IN ARRAY append_only LOOP
      EXECUTE format('GRANT SELECT, INSERT ON %I TO synodos_app', t);
    END LOOP;
    FOREACH t IN ARRAY reference LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO synodos_app', t);
    END LOOP;
    FOR t IN SELECT jsonb_object_keys(updatable) LOOP
      SELECT string_agg(quote_ident(c), ', ') INTO cols FROM jsonb_array_elements_text(updatable -> t) c;
      EXECUTE format('GRANT SELECT, INSERT ON %I TO synodos_app', t);
      EXECUTE format('GRANT UPDATE (%s) ON %I TO synodos_app', cols, t);
    END LOOP;
    EXECUTE 'GRANT SELECT ON schema_migrations TO synodos_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO synodos_app';
  ELSE
    RAISE NOTICE 'role synodos_app does not exist; runtime grants not applied (see scripts/db/create-app-role.sql)';
  END IF;

  -- PostgreSQL 15+ ships schema public with USAGE granted to PUBLIC, so every role (including the
  -- Supabase Data API roles) could still resolve the schema after the per-role revokes below. SYNODOS
  -- needs exactly two roles in it: the owner (via ownership) and synodos_app (explicit grant above).
  EXECUTE 'REVOKE ALL ON SCHEMA public FROM PUBLIC';

  -- Supabase Data API roles. SYNODOS never uses the Data API (PostgREST/GraphQL): remove every path,
  -- including default privileges that would otherwise re-grant access on tables created later.
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
      EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', r);
    END IF;
  END LOOP;

  -- This function rewrites grants, so only the owner may run it. Re-asserted on every run because a
  -- logical restore with --no-privileges (scripts/db/restore-encrypted.sh) recreates functions with
  -- PostgreSQL's default EXECUTE for PUBLIC.
  EXECUTE 'REVOKE ALL ON FUNCTION apply_app_grants() FROM PUBLIC';
END;
$$;

REVOKE ALL ON FUNCTION apply_app_grants() FROM PUBLIC;

SELECT apply_app_grants();
