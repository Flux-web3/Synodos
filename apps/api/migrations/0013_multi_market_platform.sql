-- 0013: multi-market universe, scalable job runtime, discovery indexes, alert delivery states and
-- full signal evaluation (stacked on PR #5). Rollback: a new migration dropping these objects and
-- restoring 0012's apply_app_grants() body. No applied migration is edited.

-- Propositions: binary events (no underlying model) alongside thresholds; discovery columns ----------
ALTER TABLE propositions DROP CONSTRAINT propositions_kind_check;
ALTER TABLE propositions ADD CONSTRAINT propositions_kind_check CHECK (kind IN ('THRESHOLD', 'BINARY_EVENT'));
ALTER TABLE propositions ADD COLUMN asset_id text GENERATED ALWAYS AS (terms ->> 'assetId') STORED;
ALTER TABLE propositions ADD COLUMN search_tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(category, '') || ' ' || coalesce(terms ->> 'assetId', ''))) STORED;
CREATE INDEX propositions_discovery_idx ON propositions (mode, observe_at, proposition_id);
CREATE INDEX propositions_category_idx ON propositions (mode, category, observe_at, proposition_id);
CREATE INDEX propositions_asset_idx ON propositions (asset_id, observe_at) WHERE asset_id IS NOT NULL;
-- No GIN index on search_tsv: every search also orders by observe_at with a LIMIT, and EXPLAIN at 2,500
-- propositions never chose it (docs/perf/README.md). Revisit with evidence at larger catalogue sizes.

-- Venue listings: versioned updates (a changed listing never mutates history) ---------------------
CREATE TABLE venue_listing_versions (
  listing_id  text NOT NULL REFERENCES venue_listings (listing_id),
  version     integer NOT NULL CHECK (version > 0),
  wording     text NOT NULL,
  terms       jsonb NOT NULL,
  terms_hash  text NOT NULL CHECK (terms_hash ~ '^[a-f0-9]{64}$'),
  status      text NOT NULL CHECK (status IN ('ACTIVE', 'DELISTED')),
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (listing_id, version),
  UNIQUE (listing_id, content_hash)
);
CREATE TRIGGER venue_listing_versions_append_only BEFORE UPDATE OR DELETE ON venue_listing_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE INDEX venue_listings_proposition_idx ON venue_listings (proposition_id, listing_id);
-- Latest-match lookups use the existing UNIQUE (listing_id, matcher_version, listing_terms_hash, …) key: one
-- row per listing version, so a dedicated index showed no benefit even in the worst case (docs/perf).
-- Backfill version 1 for listings catalogued before 0013.
INSERT INTO venue_listing_versions (listing_id, version, wording, terms, terms_hash, status, content_hash, recorded_at)
SELECT listing_id, 1, wording, terms, terms_hash, 'ACTIVE',
       encode(sha256(convert_to(wording || '|' || terms_hash || '|ACTIVE', 'UTF8')), 'hex'), created_at
  FROM venue_listings;

-- Current catalogue state per entity (status, stale/expired handling, per-item errors) -------------
CREATE TABLE catalog_entity_state (
  entity_kind         text NOT NULL CHECK (entity_kind IN ('PROPOSITION', 'LISTING')),
  entity_id           text NOT NULL,
  current_version     integer NOT NULL DEFAULT 1 CHECK (current_version > 0),
  status              text NOT NULL CHECK (status IN ('ACTIVE', 'STALE', 'EXPIRED', 'RESOLVED', 'DISPUTED', 'DELISTED', 'ERROR')),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  seen_in_run         text,
  last_error_category text,
  last_error          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_kind, entity_id)
);
CREATE INDEX catalog_entity_state_status_idx ON catalog_entity_state (entity_kind, status, entity_id);

-- Feature snapshots: features computed once per instrument per bar, reused by every proposition --------
CREATE TABLE feature_snapshots (
  instrument_id       text NOT NULL REFERENCES instruments (instrument_id),
  feature_set_version text NOT NULL,
  as_of               timestamptz NOT NULL,
  computed_at         timestamptz NOT NULL DEFAULT now(),
  bar_count           integer NOT NULL CHECK (bar_count >= 0),
  quality             jsonb NOT NULL,
  features            jsonb,
  source_id           text NOT NULL,
  policy_version      text,
  data_class          text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API')),
  PRIMARY KEY (instrument_id, feature_set_version, as_of)
);
CREATE TRIGGER feature_snapshots_append_only BEFORE UPDATE OR DELETE ON feature_snapshots
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
-- Latest-snapshot lookups use the primary key (instrument_id, feature_set_version, as_of) scanned backward.

-- Per-market processing progress (one failing market never blocks the others) ----------------------
CREATE TABLE market_processing_state (
  proposition_id       text PRIMARY KEY REFERENCES propositions (proposition_id),
  last_bucket          bigint,
  last_status          text NOT NULL CHECK (last_status IN ('OK', 'ERROR', 'SKIPPED')),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_error_category  text,
  last_success_at      timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Resumable long-running work (catalogue sync, evaluation planning, scoring) ------------------------
CREATE TABLE pipeline_checkpoints (
  name                text PRIMARY KEY,
  run_id              text,
  cursor              text,
  batch               integer NOT NULL DEFAULT 0,
  completed           integer NOT NULL DEFAULT 0,
  failed              integer NOT NULL DEFAULT 0,
  state               text NOT NULL CHECK (state IN ('IDLE', 'RUNNING', 'COMPLETED', 'FAILED')),
  last_success_at     timestamptz,
  last_error_category text,
  details             jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Jobs: lease tokens + heartbeat, priority/queue fairness, durations, defer/requeue counters -----------
ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN (
  'INGEST_OBSERVATIONS', 'GENERATE_SIGNALS', 'EVALUATE_SIGNALS', 'DELIVER_ALERTS', 'MONITOR_PAPER_EXITS',
  'SETTLE_PROPOSITIONS', 'SYNC_CATALOG', 'INGEST_INSTRUMENT', 'COMPUTE_FEATURES', 'PLAN_EVALUATION',
  'EVALUATE_PROPOSITION', 'LIFECYCLE_CHECK', 'SCORE_SIGNALS', 'PURGE_JOBS'));
ALTER TABLE jobs ADD COLUMN lease_token uuid;
ALTER TABLE jobs ADD COLUMN heartbeat_at timestamptz;
ALTER TABLE jobs ADD COLUMN started_at timestamptz;
ALTER TABLE jobs ADD COLUMN priority integer NOT NULL DEFAULT 50 CHECK (priority BETWEEN 0 AND 1000);
ALTER TABLE jobs ADD COLUMN queue text NOT NULL DEFAULT 'default' CHECK (length(queue) BETWEEN 1 AND 200);
ALTER TABLE jobs ADD COLUMN correlation_id text;
ALTER TABLE jobs ADD COLUMN last_duration_ms integer;
ALTER TABLE jobs ADD COLUMN total_duration_ms bigint NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN defer_count integer NOT NULL DEFAULT 0 CHECK (defer_count >= 0);
ALTER TABLE jobs ADD COLUMN requeue_count integer NOT NULL DEFAULT 0 CHECK (requeue_count >= 0);
ALTER TABLE jobs ADD COLUMN error_class text CHECK (error_class IN ('RETRYABLE', 'PERMANENT', 'LEASE_EXPIRED'));
DROP INDEX jobs_claim_idx;
CREATE INDEX jobs_claim_idx ON jobs (status, priority, run_after, id) WHERE status IN ('QUEUED', 'RUNNING');
CREATE INDEX jobs_queue_running_idx ON jobs (queue) WHERE status = 'RUNNING';
CREATE INDEX jobs_kind_status_idx ON jobs (kind, status);
CREATE INDEX jobs_completed_idx ON jobs (completed_at) WHERE status = 'SUCCEEDED';

-- The runtime may delete only SUCCEEDED jobs whose completion is older than one hour (retention purge).
CREATE FUNCTION jobs_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'SUCCEEDED' OR OLD.completed_at IS NULL OR OLD.completed_at > now() - interval '1 hour' THEN
    RAISE EXCEPTION 'only succeeded jobs past retention may be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER jobs_delete_guard BEFORE DELETE ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_delete_guard();
CREATE TRIGGER jobs_no_truncate BEFORE TRUNCATE ON jobs FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE TABLE worker_heartbeats (
  worker_id    text PRIMARY KEY CHECK (length(worker_id) BETWEEN 1 AND 200),
  started_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  state        text NOT NULL CHECK (state IN ('RUNNING', 'DRAINING', 'STOPPED')),
  in_flight    integer NOT NULL DEFAULT 0 CHECK (in_flight >= 0),
  processed    bigint NOT NULL DEFAULT 0,
  failed       bigint NOT NULL DEFAULT 0,
  stopped_at   timestamptz,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- Per-kind processing volume and durations per UTC day (bounded size; no external metrics service).
CREATE TABLE job_kind_stats (
  kind       text NOT NULL,
  day        date NOT NULL,
  runs       bigint NOT NULL DEFAULT 0,
  failures   bigint NOT NULL DEFAULT 0,
  total_ms   bigint NOT NULL DEFAULT 0,
  max_ms     integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, day)
);

-- Signals: denormalised expiry of the CURRENT version (live-feed filter). The guard derives it from the
-- current signal_versions row on every update, so the application cannot set a misleading value.
ALTER TABLE signals ADD COLUMN expires_at timestamptz;
UPDATE signals s SET expires_at = (v.content ->> 'expiresAt')::timestamptz
  FROM signal_versions v WHERE v.signal_id = s.signal_id AND v.version = 1;
CREATE OR REPLACE FUNCTION signals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'signals cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state NOT IN ('WATCH', 'NO_TRADE') THEN
      RAISE EXCEPTION 'a signal must start in WATCH or NO_TRADE, not %', NEW.state USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.signal_id <> OLD.signal_id OR NEW.strategy <> OLD.strategy OR NEW.proposition_id <> OLD.proposition_id
     OR NEW.outcome_id <> OLD.outcome_id OR NEW.dedupe_key <> OLD.dedupe_key OR NEW.mode <> OLD.mode
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'signal identity is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.current_version < OLD.current_version THEN
    RAISE EXCEPTION 'signal version cannot go backwards' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'WATCH' AND NEW.state IN ('ENTRY_TRIGGERED', 'INVALIDATED', 'EXPIRED', 'CANCELLED'))
    OR (OLD.state = 'ENTRY_TRIGGERED' AND NEW.state IN ('EXIT_TRIGGERED', 'INVALIDATED', 'EXPIRED', 'CANCELLED'))
    OR (OLD.state = 'EXIT_TRIGGERED' AND NEW.state IN ('EXPIRED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'invalid signal transition % -> %', OLD.state, NEW.state USING ERRCODE = 'check_violation';
  END IF;
  NEW.expires_at := COALESCE((SELECT (v.content ->> 'expiresAt')::timestamptz FROM signal_versions v
                                WHERE v.signal_id = NEW.signal_id AND v.version = NEW.current_version), OLD.expires_at);
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE INDEX signals_feed_idx ON signals (
  (CASE state WHEN 'ENTRY_TRIGGERED' THEN 0 WHEN 'EXIT_TRIGGERED' THEN 1 WHEN 'WATCH' THEN 2 ELSE 3 END),
  state_changed_at DESC, signal_id);
CREATE INDEX signals_proposition_idx ON signals (proposition_id, created_at DESC);
CREATE INDEX signals_live_idx ON signals (expires_at) WHERE state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED');
CREATE INDEX signal_venue_actions_version_idx ON signal_venue_actions (signal_id, version, venue_id);

-- Alerts: delivery states, safe deep links, quiet hours, suppression log -----------------------------
ALTER TABLE alerts ADD COLUMN status text NOT NULL DEFAULT 'DELIVERED' CHECK (status IN ('DELIVERED', 'QUIET'));
ALTER TABLE alerts ADD COLUMN browser_status text NOT NULL DEFAULT 'NOT_ATTEMPTED'
  CHECK (browser_status IN ('NOT_ATTEMPTED', 'SHOWN', 'PERMISSION_DENIED', 'UNSUPPORTED', 'FAILED', 'SKIPPED_QUIET', 'SKIPPED_EXPIRED'));
ALTER TABLE alerts ADD COLUMN browser_updated_at timestamptz;
ALTER TABLE alerts ADD COLUMN link_path text NOT NULL DEFAULT '/signals' CHECK (link_path ~ '^/signals/[0-9a-f-]{36}\?v=[0-9]+$' OR link_path = '/signals');
ALTER TABLE alert_preferences ADD COLUMN quiet_start_minute integer CHECK (quiet_start_minute BETWEEN 0 AND 1439);
ALTER TABLE alert_preferences ADD COLUMN quiet_end_minute integer CHECK (quiet_end_minute BETWEEN 0 AND 1439);
ALTER TABLE alert_preferences ADD CONSTRAINT alert_preferences_quiet_pair CHECK ((quiet_start_minute IS NULL) = (quiet_end_minute IS NULL));
CREATE INDEX alerts_user_unread_idx ON alerts (user_id, created_at DESC) WHERE read_at IS NULL;

CREATE TABLE alert_suppressions (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  signal_id    uuid NOT NULL,
  version      integer NOT NULL,
  kind         text NOT NULL,
  reason       text NOT NULL,
  reason_codes text[] NOT NULL DEFAULT '{}',
  recipients   integer NOT NULL DEFAULT 0,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (signal_id, version) REFERENCES signal_versions (signal_id, version)
);
CREATE TRIGGER alert_suppressions_append_only BEFORE UPDATE OR DELETE ON alert_suppressions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Forecast provenance for segmentation (REPLAY forecasts have no signal to join) ---------------------
ALTER TABLE forecasts ADD COLUMN category text;
ALTER TABLE forecasts ADD COLUMN asset_id text;
ALTER TABLE forecasts ADD COLUMN feature_set_version text;
ALTER TABLE forecasts ADD COLUMN data_class text NOT NULL DEFAULT 'SYNTHETIC' CHECK (data_class IN ('SYNTHETIC', 'VENUE_API'));
CREATE INDEX forecasts_proposition_idx ON forecasts (proposition_id);

-- Signal evaluation (ALL eligible signals, not only traded ones) --------------------------------------
CREATE TABLE scoring_runs (
  run_id              text PRIMARY KEY,
  methodology_version text NOT NULL,
  mode                text NOT NULL CHECK (mode IN ('LIVE_SYNTHETIC', 'REPLAY')),
  as_of               timestamptz NOT NULL,
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  evaluated           integer NOT NULL DEFAULT 0,
  skipped             integer NOT NULL DEFAULT 0,
  state               text NOT NULL CHECK (state IN ('RUNNING', 'COMPLETED', 'FAILED'))
);
CREATE TABLE signal_evaluations (
  signal_id           uuid NOT NULL,
  version             integer NOT NULL,
  methodology_version text NOT NULL,
  run_id              text NOT NULL REFERENCES scoring_runs (run_id),
  strategy            text NOT NULL,
  strategy_version    text NOT NULL,
  model_version       text NOT NULL,
  feature_set_version text NOT NULL,
  proposition_id      text NOT NULL,
  category            text NOT NULL,
  asset_id            text,
  anchor_venue        text,
  match_grade         text,
  horizon_seconds     integer NOT NULL CHECK (horizon_seconds > 0),
  generated_at        timestamptz NOT NULL,
  evaluated_at        timestamptz NOT NULL,
  final_state         text NOT NULL,
  triggered           boolean NOT NULL,
  outcome             jsonb NOT NULL,
  benchmark           jsonb NOT NULL,
  data_class          text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API')),
  mode                text NOT NULL CHECK (mode IN ('LIVE_SYNTHETIC', 'REPLAY')),
  PRIMARY KEY (signal_id, version, methodology_version),
  FOREIGN KEY (signal_id, version) REFERENCES signal_versions (signal_id, version)
);
CREATE TRIGGER signal_evaluations_append_only BEFORE UPDATE OR DELETE ON signal_evaluations
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE INDEX signal_evaluations_segment_idx ON signal_evaluations (methodology_version, data_class, mode, strategy, category);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['venue_listing_versions', 'feature_snapshots', 'signal_evaluations', 'alert_suppressions'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation()',
                   t || '_no_truncate', t);
  END LOOP;
END;
$$;

-- Runtime grants: 0012's body plus the 0013 tables and columns.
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
    'venue_listing_versions', 'feature_snapshots', 'signal_evaluations', 'alert_suppressions'];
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
    "scoring_runs":          ["finished_at", "evaluated", "skipped", "state"]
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
