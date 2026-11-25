-- 0014 — Build 4: hard per-queue concurrency limits and an honest browser-alert delivery state model.
-- Additive only. No applied migration is edited. apply_app_grants() is redefined with 0013's body plus the
-- two new tables.

-- Per-queue running-job limits shared by every worker (ADR-016 amendment) -----------------------------
-- The effective limit for a queue is its own row, else the '*' default row. A worker process may be
-- configured stricter (WORKER_QUEUE_RUNNING_CAP), never looser. Claims serialise per queue on a
-- transaction-scoped advisory lock and re-count running jobs under it (intel/jobs.ts: claimJobs), so
-- independent workers cannot jointly exceed the limit.
CREATE TABLE queue_limits (
  queue       text PRIMARY KEY CHECK (queue = '*' OR queue ~ '^[a-z_]+:[A-Za-z0-9_.:-]{1,120}$' OR queue = 'default'),
  max_running integer NOT NULL CHECK (max_running BETWEEN 0 AND 1000),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO queue_limits (queue, max_running) VALUES ('*', 8);
CREATE TRIGGER queue_limits_no_truncate BEFORE TRUNCATE ON queue_limits
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
-- The default row can never be removed (no DELETE is granted to the runtime; the owner is warned here).
CREATE TABLE queue_limit_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  queue         text NOT NULL,
  old_limit     integer,
  new_limit     integer NOT NULL,
  correlation_id uuid NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER queue_limit_events_append_only BEFORE UPDATE OR DELETE ON queue_limit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER queue_limit_events_no_truncate BEFORE TRUNCATE ON queue_limit_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
-- Counting running jobs per queue under the claim lock.
CREATE INDEX jobs_running_queue_idx ON jobs (queue, locked_until) WHERE status = 'RUNNING';

-- Browser alert channel: states that never overstate what the browser did --------------------------
--   NOT_ATTEMPTED          no browser attempt yet (outcome unknown)
--   ATTEMPTING             one client claimed the attempt (dedupes tabs); outcome unknown until reported
--   API_INVOKED            the Notification API accepted the call; whether the user saw it is unknown
--   PERMISSION_DENIED / PERMISSION_NOT_GRANTED / UNSUPPORTED / FAILED
--   SKIPPED_EXPIRED / SKIPPED_QUIET / SKIPPED_OPTED_OUT / SKIPPED_RIGHTS / SKIPPED_SUPERSEDED
-- 'SHOWN' (0013) claimed visibility the app cannot know; existing rows become API_INVOKED.
ALTER TABLE alerts DROP CONSTRAINT alerts_browser_status_check;
UPDATE alerts SET browser_status = 'API_INVOKED' WHERE browser_status = 'SHOWN';
ALTER TABLE alerts ADD CONSTRAINT alerts_browser_status_check CHECK (browser_status IN (
  'NOT_ATTEMPTED', 'ATTEMPTING', 'API_INVOKED', 'PERMISSION_DENIED', 'PERMISSION_NOT_GRANTED', 'UNSUPPORTED',
  'FAILED', 'SKIPPED_EXPIRED', 'SKIPPED_QUIET', 'SKIPPED_OPTED_OUT', 'SKIPPED_RIGHTS', 'SKIPPED_SUPERSEDED'));
-- Forward-only transitions, enforced by the database whatever the application sends.
CREATE FUNCTION alerts_browser_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.browser_status IS DISTINCT FROM OLD.browser_status AND NOT (
       OLD.browser_status = 'NOT_ATTEMPTED'
    OR (OLD.browser_status = 'ATTEMPTING' AND NEW.browser_status IN ('API_INVOKED', 'FAILED'))) THEN
    RAISE EXCEPTION 'invalid browser status transition % -> %', OLD.browser_status, NEW.browser_status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER alerts_browser_status_guard BEFORE UPDATE OF browser_status ON alerts
  FOR EACH ROW EXECUTE FUNCTION alerts_browser_status_guard();

-- Grants ---------------------------------------------------------------------------------------------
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
    'queue_limit_events'];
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
