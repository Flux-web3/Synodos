-- 0008: column-level runtime privileges, lifecycle guards, Supabase Data API lockdown (PR #1 review R1/R3).
--
-- 0007 granted the runtime role table-wide UPDATE on lifecycle tables. That still let a compromised or
-- buggy runtime rewrite an order's price/quantity/side/owner, re-point a position to another user or
-- change a portfolio's owner or starting cash — history-bearing data. From here on the runtime may
-- UPDATE only the columns the application actually maintains, and the database refuses lifecycle
-- regressions (terminal orders, closed positions) for every role.
--
-- 0007 also removed Supabase anon/authenticated table grants only for objects that already existed;
-- Supabase's default privileges would re-grant them on every new table. apply_app_grants() now also
-- revokes those default privileges, schema USAGE and service_role access, and is re-run after every
-- migration by the runner.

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
END;
$$;

REVOKE ALL ON FUNCTION apply_app_grants() FROM PUBLIC;

-- Orders: identity and economics are immutable; terminal states are final; fills only accumulate.
CREATE FUNCTION orders_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'orders rows cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.user_id, NEW.portfolio_id, NEW.report_id, NEW.decision_id, NEW.idempotency_key,
      NEW.mode, NEW.purpose, NEW.market_id, NEW.outcome_id, NEW.side, NEW.order_type, NEW.time_in_force,
      NEW.limit_price, NEW.quantity, NEW.capability_profile_id, NEW.capability_version,
      NEW.fee_schedule_id, NEW.fee_schedule_version, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.portfolio_id, OLD.report_id, OLD.decision_id, OLD.idempotency_key,
      OLD.mode, OLD.purpose, OLD.market_id, OLD.outcome_id, OLD.side, OLD.order_type, OLD.time_in_force,
      OLD.limit_price, OLD.quantity, OLD.capability_profile_id, OLD.capability_version,
      OLD.fee_schedule_id, OLD.fee_schedule_version, OLD.created_at) THEN
    RAISE EXCEPTION 'order identity and terms are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status IN ('REJECTED', 'FILLED', 'CANCELLED', 'EXPIRED', 'FAILED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'terminal order status cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.filled_quantity < OLD.filled_quantity THEN
    RAISE EXCEPTION 'filled quantity cannot decrease' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER orders_guard BEFORE UPDATE OR DELETE ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_guard();

-- Positions: ownership and instrument are immutable; a closed position cannot reopen or change.
CREATE FUNCTION positions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'positions rows cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.user_id, NEW.portfolio_id, NEW.report_id, NEW.market_id, NEW.outcome_id, NEW.opened_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.portfolio_id, OLD.report_id, OLD.market_id, OLD.outcome_id, OLD.opened_at) THEN
    RAISE EXCEPTION 'position identity is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'closed positions are final' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER positions_guard BEFORE UPDATE OR DELETE ON positions
  FOR EACH ROW EXECUTE FUNCTION positions_guard();

-- Portfolios are immutable after creation (owner and starting capital). The runtime keeps a single
-- column UPDATE grant only because SELECT ... FOR UPDATE (the per-portfolio risk lock) requires one.
CREATE TRIGGER portfolios_immutable BEFORE UPDATE OR DELETE ON portfolios
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

SELECT apply_app_grants();
