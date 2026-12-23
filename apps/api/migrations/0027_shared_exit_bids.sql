-- 0017: a bid of one order book is sold to once (ADR-007, fill model v2).
--
-- Fill model v1 filled every exit against the whole order book, so two exits on one snapshot could both be
-- filled by the same buyers. An exit is now allocated its own part of the bids in the transaction that
-- authorizes it, and can only be filled with that part. Enforced here too, below the application:
--   * new allocations never bring what is taken from a bid above the bid;
--   * a sell cannot be recorded without an allocation, whichever version of the application records it.
-- Existing orders, fills and reports are not changed. What v1 sold on a snapshot counts as taken.

CREATE TABLE exit_bid_allocations (
  order_id    uuid NOT NULL REFERENCES orders (id),
  snapshot_id text NOT NULL REFERENCES market_snapshots (snapshot_id),
  price       numeric(24, 10) NOT NULL CHECK (price > 0),
  quantity    numeric(24, 10) NOT NULL CHECK (quantity > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, price)
);
CREATE INDEX exit_bid_allocations_snapshot_idx ON exit_bid_allocations (snapshot_id);
CREATE INDEX fills_sold_on_snapshot_idx ON fills (book_snapshot_id) WHERE side = 'SELL';

-- What is no longer available on a snapshot: what was sold, and what is held for exits still to be executed.
-- An allocation is held exactly as long as its order is unfinished. Once the order is executed its fills
-- count instead; if it expires or fails nothing counts. No release step exists that could be missed or
-- done twice.
CREATE VIEW taken_bids WITH (security_invoker = true) AS
  SELECT book_snapshot_id AS snapshot_id, price, quantity, NULL::uuid AS held_for_portfolio_id
    FROM fills WHERE side = 'SELL'
  UNION ALL
  SELECT a.snapshot_id, a.price, a.quantity, o.portfolio_id
    FROM exit_bid_allocations a JOIN orders o ON o.id = a.order_id
   WHERE o.status IN ('AUTHORIZED', 'SUBMITTING', 'UNKNOWN');

CREATE FUNCTION exit_bid_allocations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  displayed numeric;
  taken numeric;
BEGIN
  -- The same lock as trading/sharedBids.ts: allocations on one snapshot are made one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('bids:' || NEW.snapshot_id, 0));
  SELECT SUM((b ->> 'quantity')::numeric) INTO displayed
    FROM market_snapshots s
    JOIN orders o ON o.id = NEW.order_id AND o.side = 'SELL' AND o.status = 'AUTHORIZED'
                 AND o.market_id = s.market_id AND o.outcome_id = s.outcome_id
   CROSS JOIN jsonb_array_elements(s.book -> 'bids') b
   WHERE s.snapshot_id = NEW.snapshot_id AND (b ->> 'price')::numeric = NEW.price;
  SELECT COALESCE(SUM(quantity), 0) INTO taken
    FROM taken_bids WHERE snapshot_id = NEW.snapshot_id AND price = NEW.price;
  IF displayed IS NULL OR taken + NEW.quantity > displayed THEN
    RAISE EXCEPTION 'bid % of snapshot % cannot be allocated: % displayed, % taken, % wanted',
      NEW.price, NEW.snapshot_id, displayed, taken, NEW.quantity USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER exit_bid_allocations_guard BEFORE INSERT ON exit_bid_allocations
  FOR EACH ROW EXECUTE FUNCTION exit_bid_allocations_guard();
CREATE TRIGGER exit_bid_allocations_append_only BEFORE UPDATE OR DELETE ON exit_bid_allocations
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER exit_bid_allocations_no_truncate BEFORE TRUNCATE ON exit_bid_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE FUNCTION fills_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity + (SELECT COALESCE(SUM(quantity), 0) FROM fills
                      WHERE order_id = NEW.order_id AND price = NEW.price)
     > COALESCE((SELECT quantity FROM exit_bid_allocations
                  WHERE order_id = NEW.order_id AND snapshot_id = NEW.book_snapshot_id
                    AND price = NEW.price), 0)
  THEN
    RAISE EXCEPTION 'order % was not allocated % at % on snapshot %',
      NEW.order_id, NEW.quantity, NEW.price, NEW.book_snapshot_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fills_allocation_guard BEFORE INSERT ON fills
  FOR EACH ROW WHEN (NEW.side = 'SELL') EXECUTE FUNCTION fills_allocation_guard();

-- Runtime grants: 0015 plus the new table and view.
CREATE OR REPLACE FUNCTION apply_app_grants() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  append_only text[] := ARRAY[
    'audit_events', 'venue_data_rights_policies', 'capability_profiles', 'fee_schedules',
    'market_snapshots', 'strategy_versions', 'evidence_items', 'risk_policies', 'trade_decisions',
    'trade_report_versions', 'trade_report_events', 'order_events', 'fills', 'ledger_entries',
    'trade_report_exports', 'strategies',
    -- 0012: intelligence, signal registry, forecasts and settlements (history is never rewritten).
    'data_source_policies', 'market_observations', 'propositions', 'venue_listings', 'contract_matches',
    'signal_versions', 'signal_state_events', 'signal_venue_actions', 'signal_paper_links', 'forecasts',
    'proposition_resolutions', 'paper_settlements',
    -- 0013: listing versions, feature snapshots, signal evaluations, alert suppressions.
    'venue_listing_versions', 'feature_snapshots', 'signal_evaluations', 'alert_suppressions',
    -- 0014: queue-limit change history.
    'queue_limit_events',
    -- 0015: user forecasts, market resolution events and settlement records (corrections are new rows).
    'user_forecasts', 'market_resolution_events', 'market_settlements',
    -- 0017: which bids an exit was given.
    'exit_bid_allocations'];
  -- Reference caches refreshed by upsert (no financial meaning; guarded by CHECK constraints).
  reference text[] := ARRAY['venues', 'markets', 'underlying_assets', 'instruments'];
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
    "rate_limit_slots":      ["bucket_key", "hits", "window_ends_at"],
    "signals":               ["state", "current_version", "state_changed_at", "updated_at"],
    "watchlist_items":       ["active", "updated_at"],
    "alert_preferences":     ["enabled", "entry_triggered", "exit_triggered", "invalidated", "expired", "browser_permission", "updated_at", "quiet_start_minute", "quiet_end_minute"],
    "alerts":                ["read_at", "browser_status", "browser_updated_at"],
    "jobs":                  ["status", "attempts", "run_after", "locked_until", "locked_by", "last_error_category", "last_error", "updated_at", "completed_at",
                              "lease_token", "heartbeat_at", "started_at", "last_duration_ms", "total_duration_ms", "defer_count", "requeue_count", "error_class", "priority"],
    "system_controls":       ["engaged", "reason", "updated_at"],
    "catalog_entity_state":  ["current_version", "status", "last_seen_at", "last_error_category", "last_error", "updated_at", "seen_in_run"],
    "market_processing_state": ["last_bucket", "last_status", "consecutive_failures", "last_error_category", "last_success_at", "updated_at"],
    "pipeline_checkpoints":  ["run_id", "cursor", "batch", "completed", "failed", "state", "last_success_at", "last_error_category", "updated_at", "details"],
    "worker_heartbeats":     ["last_seen_at", "state", "in_flight", "processed", "failed", "stopped_at"],
    "job_kind_stats":        ["runs", "failures", "total_ms", "max_ms", "updated_at"],
    "scoring_runs":          ["finished_at", "evaluated", "skipped", "state"],
    "queue_limits":          ["max_running", "updated_at"]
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
    -- Operational rows the runtime may delete (guarded by triggers: only finished jobs past retention).
    EXECUTE 'GRANT DELETE ON jobs TO synodos_app';
    EXECUTE 'GRANT SELECT ON schema_migrations, taken_bids TO synodos_app';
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
