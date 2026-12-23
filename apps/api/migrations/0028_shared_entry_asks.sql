-- 0028: an ask of one order book is bought from once (ADR-007, fill model v3). The buying side of 0017.
--
-- Up to fill model v2 every entry was filled against the whole order book, so entries of any number of
-- portfolios on one snapshot could all be filled by the same sellers. An entry is now allocated its own
-- part of the asks in the transaction that authorizes it, and can only be filled with that part. Enforced
-- here too, below the application:
--   * new allocations never bring what is taken from an ask above the ask;
--   * a buy cannot be recorded without an allocation, whichever version of the application records it.
-- Existing orders, fills and reports are not changed. What was bought on a snapshot before counts as taken.
--
-- Number: 0017-0026 are used by an open pull request, and 0027 is kept free (docs/next-build-plan.md, 7).

CREATE TABLE entry_ask_allocations (
  order_id    uuid NOT NULL REFERENCES orders (id),
  snapshot_id text NOT NULL REFERENCES market_snapshots (snapshot_id),
  price       numeric(24, 10) NOT NULL CHECK (price > 0),
  quantity    numeric(24, 10) NOT NULL CHECK (quantity > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, price)
);
CREATE INDEX entry_ask_allocations_snapshot_idx ON entry_ask_allocations (snapshot_id);
CREATE INDEX fills_bought_on_snapshot_idx ON fills (book_snapshot_id) WHERE side = 'BUY';

-- What is no longer available on a snapshot: what was bought, and what is held for entries still to be
-- executed. As in taken_bids, the status of the order alone decides, so there is no release step.
CREATE VIEW taken_asks WITH (security_invoker = true) AS
  SELECT book_snapshot_id AS snapshot_id, price, quantity
    FROM fills WHERE side = 'BUY'
  UNION ALL
  SELECT a.snapshot_id, a.price, a.quantity
    FROM entry_ask_allocations a JOIN orders o ON o.id = a.order_id
   WHERE o.status IN ('AUTHORIZED', 'SUBMITTING', 'UNKNOWN');

CREATE FUNCTION entry_ask_allocations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  displayed numeric;
  taken numeric;
BEGIN
  -- The same lock as trading/sharedBook.ts: allocations on one snapshot are made one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('asks:' || NEW.snapshot_id, 0));
  SELECT SUM((a ->> 'quantity')::numeric) INTO displayed
    FROM market_snapshots s
    JOIN orders o ON o.id = NEW.order_id AND o.side = 'BUY' AND o.status = 'AUTHORIZED'
                 AND o.market_id = s.market_id AND o.outcome_id = s.outcome_id
                 AND o.limit_price >= NEW.price
   CROSS JOIN jsonb_array_elements(s.book -> 'asks') a
   WHERE s.snapshot_id = NEW.snapshot_id AND (a ->> 'price')::numeric = NEW.price;
  SELECT COALESCE(SUM(quantity), 0) INTO taken
    FROM taken_asks WHERE snapshot_id = NEW.snapshot_id AND price = NEW.price;
  IF displayed IS NULL OR taken + NEW.quantity > displayed THEN
    RAISE EXCEPTION 'ask % of snapshot % cannot be allocated: % displayed, % taken, % wanted',
      NEW.price, NEW.snapshot_id, displayed, taken, NEW.quantity USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER entry_ask_allocations_guard BEFORE INSERT ON entry_ask_allocations
  FOR EACH ROW EXECUTE FUNCTION entry_ask_allocations_guard();
CREATE TRIGGER entry_ask_allocations_append_only BEFORE UPDATE OR DELETE ON entry_ask_allocations
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER entry_ask_allocations_no_truncate BEFORE TRUNCATE ON entry_ask_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE FUNCTION fills_ask_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity + (SELECT COALESCE(SUM(quantity), 0) FROM fills
                      WHERE order_id = NEW.order_id AND price = NEW.price)
     > COALESCE((SELECT quantity FROM entry_ask_allocations
                  WHERE order_id = NEW.order_id AND snapshot_id = NEW.book_snapshot_id
                    AND price = NEW.price), 0)
  THEN
    RAISE EXCEPTION 'order % was not allocated % at % on snapshot %',
      NEW.order_id, NEW.quantity, NEW.price, NEW.book_snapshot_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fills_ask_allocation_guard BEFORE INSERT ON fills
  FOR EACH ROW WHEN (NEW.side = 'BUY') EXECUTE FUNCTION fills_ask_allocation_guard();

-- Runtime grants: 0017 plus the new table and view.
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
    -- 0017: which bids an exit was given. 0028: which asks an entry was given.
    'exit_bid_allocations', 'entry_ask_allocations'];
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
    EXECUTE 'GRANT SELECT ON schema_migrations, taken_bids, taken_asks TO synodos_app';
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
