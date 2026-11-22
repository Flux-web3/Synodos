-- 0007: least-privilege runtime role, Data-API exposure guard, missing index.
--
-- Until now the API connected as the schema OWNER, which can ALTER TABLE ... DISABLE TRIGGER and
-- defeat the append-only guarantees. From this migration on, deployed environments connect at runtime
-- as `synodos_app`, which is NOT an owner and holds only the privileges below:
--   * append-only tables: SELECT, INSERT (no UPDATE/DELETE/TRUNCATE, cannot disable triggers);
--   * lifecycle tables:   SELECT, INSERT, UPDATE where the application legitimately updates rows
--                         (guard triggers still apply);
--   * no DELETE or TRUNCATE anywhere; no DDL.
-- Migrations run with a separate owner credential (DATABASE_MIGRATION_URL).
--
-- The role itself is created by an administrator (scripts/db/create-app-role.sql); creating roles is
-- outside a migration's authority on managed PostgreSQL. apply_app_grants() is idempotent and is
-- re-run by the migration runner after every run, so a role created later receives its grants then.

CREATE OR REPLACE FUNCTION apply_app_grants() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  append_only text[] := ARRAY[
    'audit_events', 'venue_data_rights_policies', 'capability_profiles', 'fee_schedules',
    'market_snapshots', 'strategy_versions', 'evidence_items', 'risk_policies', 'trade_decisions',
    'trade_report_versions', 'trade_report_events', 'order_events', 'fills', 'ledger_entries',
    'trade_report_exports', 'strategies'];
  lifecycle text[] := ARRAY[
    'users', 'sessions', 'password_reset_tokens', 'user_settings', 'venues', 'markets',
    'research_runs', 'portfolios', 'trade_reports', 'orders', 'positions'];
  t text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synodos_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO synodos_app';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM synodos_app';
    FOREACH t IN ARRAY append_only LOOP
      EXECUTE format('GRANT SELECT, INSERT ON %I TO synodos_app', t);
    END LOOP;
    FOREACH t IN ARRAY lifecycle LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO synodos_app', t);
    END LOOP;
    -- Readiness checks compare applied migrations; read-only.
    EXECUTE 'GRANT SELECT ON schema_migrations TO synodos_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO synodos_app';
  ELSE
    RAISE NOTICE 'role synodos_app does not exist; runtime grants not applied (see scripts/db/create-app-role.sql)';
  END IF;

  -- Supabase exposes the public schema through its Data API to the anon/authenticated roles and grants
  -- them table privileges by default. SYNODOS never uses the Data API: remove that access path.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM authenticated';
  END IF;
END;
$$;

-- Only the owner (migration role) may (re)apply grants.
REVOKE ALL ON FUNCTION apply_app_grants() FROM PUBLIC;

SELECT apply_app_grants();

-- Exposure / reservation queries filter positions by portfolio and market.
CREATE INDEX positions_portfolio_market_open_idx ON positions (portfolio_id, market_id) WHERE status = 'OPEN';
