-- 0010: apply_app_grants() re-asserts that only the owner can execute it (WP3 zero-cost backup drill).
--
-- Finding: restoring a logical backup with pg_restore --no-privileges (the portable path, because the
-- target need not have the Supabase emulation roles) recreated apply_app_grants() with PostgreSQL's
-- default EXECUTE for PUBLIC. The runtime role could then call it. It is SECURITY INVOKER, so the call
-- granted nothing (it only raised "no privileges were granted" warnings), but the runtime negative suite
-- (verify-runtime-negative.sql) correctly failed. The owner-side lockdown script had no check for it; it
-- now has R7. Fix at the root: the function revokes PUBLIC's EXECUTE on itself every time it runs, and the
-- restore script runs it after restoring.
--
-- The body is 0009's plus the final REVOKE. Rollback: re-run 0009's definition in a new migration.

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
    "portfolios":            ["created_at"]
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
