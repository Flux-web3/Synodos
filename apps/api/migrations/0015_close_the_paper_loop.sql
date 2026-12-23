-- 0015: Build 6 — close the paper loop (SYN-22, SYN-24, SYN-32, SYN-52, SYN-56).
--
--  * user_forecasts            immutable, user-owned forecasts captured at explicit boundaries (SYN-22)
--  * market_resolution_events  append-only, SYNTHETIC-only market resolution chain with corrections and
--                              disputes (SYN-32); a correction is a new event that supersedes the head
--  * market_settlements        append-only settlement and correction records, idempotent per report and
--                              resolution event (SYN-52)
--  * jobs                      EXECUTE_PAPER_ORDER / SETTLE_MARKET / RESOLVE_MARKETS on the existing outbox
--                              (SYN-56, ADR-005 amendment); no second scheduler
--  * trade_reports             RESOLUTION_REVIEW status and an immutable forecast reference
--
-- Paper only: nothing here can express live execution. data_class on resolutions is pinned to SYNTHETIC
-- (no external resolution provider exists; adding one requires a new ADR).

-- Forecasts ------------------------------------------------------------------------------------------
CREATE TABLE user_forecasts (
  id                 uuid PRIMARY KEY,
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  idempotency_key    uuid NOT NULL,
  market_id          text NOT NULL REFERENCES markets (market_id),
  -- The outcome the probability refers to. "YES" below means: this outcome is the winning outcome.
  outcome_id         text NOT NULL CHECK (length(outcome_id) BETWEEN 1 AND 200),
  -- numeric accepts 'NaN' and '±Infinity'; both fail these range checks (NaN sorts above every number).
  probability_yes    numeric(12, 8) NOT NULL CHECK (probability_yes >= 0 AND probability_yes <= 1),
  probability_no     numeric(12, 8) NOT NULL CHECK (probability_no >= 0 AND probability_no <= 1),
  uncertainty_low    numeric(12, 8),
  uncertainty_high   numeric(12, 8),
  -- Market-implied probability (decision-time book midpoint) kept as a scoring baseline; NULL if none.
  market_probability numeric(12, 8) CHECK (market_probability >= 0 AND market_probability <= 1),
  forecast_type      text NOT NULL CHECK (forecast_type IN ('USER_ESTIMATE', 'SIGNAL_MODEL_EXPERIMENTAL')),
  source             text NOT NULL CHECK (source IN ('PROBABILITY_WORKSPACE', 'PAPER_ENTRY', 'SIGNAL_ENTRY')),
  model_id           text NOT NULL CHECK (length(model_id) BETWEEN 1 AND 100),
  model_version      text NOT NULL CHECK (length(model_version) BETWEEN 1 AND 100),
  feature_version    text CHECK (length(feature_version) BETWEEN 1 AND 100),
  evidence_ids       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(evidence_ids) <= 50),
  market_snapshot_id text REFERENCES market_snapshots (snapshot_id),
  -- Provider and cost metadata (e.g. {"provider":"USER","costUsd":"0"}); never secrets.
  provider           jsonb NOT NULL DEFAULT '{}'::jsonb,
  strategy_ref       text CHECK (length(strategy_ref) BETWEEN 1 AND 200),
  -- sha256 of the canonical capture request: an idempotent replay must match it exactly (else 409).
  request_hash       text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  signal_id          uuid,
  signal_version     integer,
  category           text NOT NULL,
  horizon_seconds    bigint NOT NULL CHECK (horizon_seconds >= 0),
  data_class         text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API')),
  created_at         timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  recorded_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key),
  FOREIGN KEY (signal_id, signal_version) REFERENCES signal_versions (signal_id, version),
  -- Exact decimal complement: binary probabilities sum to exactly one.
  CHECK (probability_yes + probability_no = 1),
  CHECK (expires_at > created_at),
  CHECK ((uncertainty_low IS NULL) = (uncertainty_high IS NULL)),
  CHECK (uncertainty_low IS NULL OR (uncertainty_low >= 0 AND uncertainty_low <= probability_yes
                                     AND probability_yes <= uncertainty_high AND uncertainty_high <= 1)),
  CHECK ((signal_id IS NULL) = (signal_version IS NULL)),
  CHECK ((source = 'SIGNAL_ENTRY') = (signal_id IS NOT NULL))
);
CREATE INDEX user_forecasts_user_idx ON user_forecasts (user_id, created_at DESC, id DESC);
CREATE INDEX user_forecasts_market_idx ON user_forecasts (market_id);
CREATE TRIGGER user_forecasts_append_only BEFORE UPDATE OR DELETE ON user_forecasts
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- A report may reference the forecast that authorized it (immutable, like the rest of its identity).
ALTER TABLE trade_reports ADD COLUMN forecast_id uuid REFERENCES user_forecasts (id);
CREATE INDEX trade_reports_forecast_idx ON trade_reports (forecast_id) WHERE forecast_id IS NOT NULL;

ALTER TABLE trade_reports DROP CONSTRAINT trade_reports_status_check;
ALTER TABLE trade_reports ADD CONSTRAINT trade_reports_status_check CHECK (status IN (
  'PENDING_EXECUTION', 'OPEN', 'CLOSING', 'CLOSED', 'SETTLED', 'UNFILLED', 'CANCELLED', 'FAILED',
  'RECONCILIATION_REQUIRED', 'RESOLUTION_REVIEW'));

CREATE OR REPLACE FUNCTION trade_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'trade_reports rows cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.portfolio_id <> OLD.portfolio_id
     OR NEW.decision_id <> OLD.decision_id OR NEW.mode <> OLD.mode OR NEW.engine <> OLD.engine
     OR NEW.trade_type <> OLD.trade_type OR NEW.market_id <> OLD.market_id
     OR NEW.outcome_id <> OLD.outcome_id OR NEW.snapshot_hash <> OLD.snapshot_hash
     OR NEW.created_at <> OLD.created_at OR NEW.forecast_id IS DISTINCT FROM OLD.forecast_id THEN
    RAISE EXCEPTION 'trade report identity and frozen snapshot are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status IN ('CLOSED', 'SETTLED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'finalised trade report status cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

ALTER TABLE trade_report_events DROP CONSTRAINT trade_report_events_event_type_check;
ALTER TABLE trade_report_events ADD CONSTRAINT trade_report_events_event_type_check CHECK (event_type IN (
  'TradeReportCreated', 'TradeReportEntrySnapshotFrozen', 'TradeReportOrderUpdated',
  'TradeReportFirstFill', 'TradeReportPartialFill', 'TradeReportUnfilled',
  'TradeReportRiskEvent', 'TradeReportThesisUpdated', 'TradeReportExitRequested',
  'TradeReportPartialExit', 'TradeReportClosed', 'TradeReportSettled',
  'TradeReportReconciliationRequired', 'TradeReportReconciled', 'TradeReportExported',
  'TradeReportResolutionReview', 'TradeReportSettlementCorrected'));

-- Market resolution events (SYNTHETIC only) ----------------------------------------------------------
CREATE TABLE market_resolution_events (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id            uuid NOT NULL UNIQUE,
  market_id           text NOT NULL REFERENCES markets (market_id),
  status              text NOT NULL CHECK (status IN ('RESOLVED', 'VOID', 'DISPUTED')),
  outcome_id          text CHECK (length(outcome_id) BETWEEN 1 AND 200),
  source              text NOT NULL CHECK (source IN ('SYNTHETIC_FIXTURE', 'SYNTHETIC_PROVIDER')),
  data_class          text NOT NULL CHECK (data_class = 'SYNTHETIC'),
  evidence_ref        text NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 500),
  evidence            jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- A correction (or dispute, or dispute resolution) supersedes exactly the current head of the chain.
  supersedes_event_id uuid UNIQUE REFERENCES market_resolution_events (event_id),
  dedupe_key          text NOT NULL UNIQUE CHECK (length(dedupe_key) BETWEEN 1 AND 300),
  recorded_by         text NOT NULL CHECK (length(recorded_by) BETWEEN 1 AND 200),
  resolved_at         timestamptz NOT NULL,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'RESOLVED') = (outcome_id IS NOT NULL))
);
-- Exactly one chain per market: one first event, and each event superseded at most once (UNIQUE above).
CREATE UNIQUE INDEX market_resolution_events_first_uq ON market_resolution_events (market_id)
  WHERE supersedes_event_id IS NULL;
CREATE INDEX market_resolution_events_head_idx ON market_resolution_events (market_id, id DESC);
CREATE TRIGGER market_resolution_events_append_only BEFORE UPDATE OR DELETE ON market_resolution_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- A new event must supersede the CURRENT head of its own market's chain (no forks, no cross-market links).
CREATE FUNCTION market_resolution_chain_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  head uuid;
BEGIN
  SELECT event_id INTO head FROM market_resolution_events
   WHERE market_id = NEW.market_id ORDER BY id DESC LIMIT 1;
  IF NEW.supersedes_event_id IS DISTINCT FROM head THEN
    RAISE EXCEPTION 'a resolution event must supersede the current head of its market chain'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER market_resolution_events_chain_guard BEFORE INSERT ON market_resolution_events
  FOR EACH ROW EXECUTE FUNCTION market_resolution_chain_guard();

-- Settlement records ---------------------------------------------------------------------------------
CREATE TABLE market_settlements (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id           uuid NOT NULL REFERENCES trade_reports (id),
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  portfolio_id        uuid NOT NULL REFERENCES portfolios (id),
  market_id           text NOT NULL REFERENCES markets (market_id),
  resolution_event_id uuid NOT NULL REFERENCES market_resolution_events (event_id),
  kind                text NOT NULL CHECK (kind IN ('SETTLEMENT', 'CORRECTION', 'REVIEW')),
  basis               text NOT NULL CHECK (basis IN ('WON', 'LOST', 'VOID', 'DISPUTED')),
  -- Position at the moment of first settlement (the basis every later correction is computed from).
  quantity            numeric(24, 10) NOT NULL CHECK (quantity > 0),
  cost_basis          numeric(24, 10) NOT NULL CHECK (cost_basis >= 0),
  payout_target       numeric(24, 10) CHECK (payout_target >= 0),
  payout_delta        numeric(24, 10) NOT NULL,
  realized_pnl_delta  numeric(24, 10) NOT NULL,
  ledger_entry_id     bigint REFERENCES ledger_entries (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, resolution_event_id),
  -- First settlement realizes payout − cost basis; the basis is then fixed, so every later correction's
  -- cash change is realized P&L one-for-one (see packages/domain/src/settlement/market.ts).
  CHECK (kind <> 'SETTLEMENT' OR realized_pnl_delta = payout_delta - cost_basis),
  CHECK (kind = 'SETTLEMENT' OR realized_pnl_delta = payout_delta),
  -- A dispute after settlement moves no money; it is a recorded review only.
  CHECK ((kind = 'REVIEW') = (basis = 'DISPUTED')),
  CHECK (kind <> 'REVIEW' OR (payout_delta = 0 AND payout_target IS NULL)),
  CHECK (kind = 'REVIEW' OR payout_target IS NOT NULL),
  -- A first settlement always posts a ledger row (a losing settlement posts 0 cash but realizes the loss,
  -- which feeds the daily realized-loss limit); a correction posts one only when cash moves.
  CHECK (CASE kind WHEN 'SETTLEMENT' THEN ledger_entry_id IS NOT NULL
                   WHEN 'REVIEW' THEN ledger_entry_id IS NULL
                   ELSE (payout_delta = 0) = (ledger_entry_id IS NULL) END)
);
CREATE UNIQUE INDEX market_settlements_once_uq ON market_settlements (report_id) WHERE kind = 'SETTLEMENT';
CREATE INDEX market_settlements_user_idx ON market_settlements (user_id, created_at DESC);
CREATE INDEX market_settlements_market_idx ON market_settlements (market_id, report_id);
-- Settlement scans open positions per market.
CREATE INDEX positions_market_open_idx ON positions (market_id) WHERE status = 'OPEN';
CREATE TRIGGER market_settlements_append_only BEFORE UPDATE OR DELETE ON market_settlements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- One settlement path per report: a report settled through the proposition (signal) path can never be
-- settled again through the market path, and vice versa (no double payout across paths).
CREATE FUNCTION market_settlements_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM paper_settlements WHERE report_id = NEW.report_id) THEN
    RAISE EXCEPTION 'report % was already settled through the proposition path', NEW.report_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER market_settlements_path_guard BEFORE INSERT ON market_settlements
  FOR EACH ROW EXECUTE FUNCTION market_settlements_guard();

CREATE FUNCTION paper_settlements_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM market_settlements WHERE report_id = NEW.report_id) THEN
    RAISE EXCEPTION 'report % was already settled through the market path', NEW.report_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER paper_settlements_path_guard BEFORE INSERT ON paper_settlements
  FOR EACH ROW EXECUTE FUNCTION paper_settlements_guard();

-- TRUNCATE guards (row triggers do not fire on TRUNCATE; see 0006).
CREATE TRIGGER user_forecasts_no_truncate BEFORE TRUNCATE ON user_forecasts
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER market_resolution_events_no_truncate BEFORE TRUNCATE ON market_resolution_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER market_settlements_no_truncate BEFORE TRUNCATE ON market_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Jobs: durable paper execution, market settlement and the synthetic resolver ------------------------
ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN (
  'INGEST_OBSERVATIONS', 'GENERATE_SIGNALS', 'EVALUATE_SIGNALS', 'DELIVER_ALERTS', 'MONITOR_PAPER_EXITS',
  'SETTLE_PROPOSITIONS', 'SYNC_CATALOG', 'INGEST_INSTRUMENT', 'COMPUTE_FEATURES', 'PLAN_EVALUATION',
  'EVALUATE_PROPOSITION', 'LIFECYCLE_CHECK', 'SCORE_SIGNALS', 'PURGE_JOBS',
  'EXECUTE_PAPER_ORDER', 'SETTLE_MARKET', 'RESOLVE_MARKETS'));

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
    'queue_limit_events',
    -- 0015: user forecasts, market resolution events and settlement records (corrections are new rows).
    'user_forecasts', 'market_resolution_events', 'market_settlements'];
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
