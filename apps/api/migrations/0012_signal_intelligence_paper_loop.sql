-- 0012: signal intelligence and the complete paper loop (Notion 17; SYN-78 and related backlog).
--
--   * underlying assets, instruments (Spot / Perpetual / Index kept distinct) and normalized observations
--     with provenance, units, timeframe, quality and transform version;
--   * underlying-source rights policies (append-only; unknown rights are never permission);
--   * propositions (canonical research terms) and venue listings (each venue's own wording/terms) with
--     append-only contract matches (EXACT / EQUIVALENT / RELATED / UNVERIFIED);
--   * the immutable Signal Registry: signals (lifecycle state guarded by a trigger), append-only versions,
--     state events and per-venue SignalVenueActions;
--   * links from paper Trade Decision Reports to the exact signal version and venue action;
--   * watchlists, opt-in alert preferences and deduplicated alerts;
--   * a PostgreSQL job/outbox table (no external queue);
--   * immutable forecasts, proposition resolutions and per-report paper settlements (double settlement is
--     impossible by primary key);
--   * a system kill switch.
-- All new user-owned rows carry user_id. Rollback: a new migration that drops these objects and restores
-- 0011's apply_app_grants() body.

CREATE TABLE underlying_assets (
  asset_id   text PRIMARY KEY,
  symbol     text NOT NULL,
  name       text NOT NULL,
  data_class text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API'))
);

CREATE TABLE instruments (
  instrument_id text PRIMARY KEY,
  asset_id      text NOT NULL REFERENCES underlying_assets (asset_id),
  kind          text NOT NULL CHECK (kind IN ('SPOT', 'PERPETUAL', 'INDEX')),
  exchange      text NOT NULL,
  price_unit    text NOT NULL,
  base_unit     text NOT NULL,
  quote_unit    text NOT NULL,
  source_id     text NOT NULL,
  data_class    text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API'))
);

CREATE TABLE data_source_policies (
  source_id   text NOT NULL,
  version     text NOT NULL,
  status      text NOT NULL CHECK (status IN ('GRANTED', 'UNKNOWN', 'WRITTEN_AGREEMENT_REQUIRED', 'BLOCKED_BY_TERMS')),
  policy      jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, version)
);
CREATE TRIGGER data_source_policies_append_only BEFORE UPDATE OR DELETE ON data_source_policies
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE market_observations (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instrument_id     text NOT NULL REFERENCES instruments (instrument_id),
  timeframe_sec     integer NOT NULL CHECK (timeframe_sec > 0),
  observed_at       timestamptz NOT NULL,
  received_at       timestamptz NOT NULL,
  open              numeric(30, 10) NOT NULL CHECK (open > 0),
  high              numeric(30, 10) NOT NULL,
  low               numeric(30, 10) NOT NULL CHECK (low > 0),
  close             numeric(30, 10) NOT NULL,
  base_volume       numeric(30, 10) NOT NULL CHECK (base_volume >= 0),
  quote_turnover    numeric(30, 10) NOT NULL CHECK (quote_turnover >= 0),
  trade_count       integer NOT NULL CHECK (trade_count >= 0),
  taker_buy_base    numeric(30, 10),
  taker_sell_base   numeric(30, 10),
  open_interest_base numeric(30, 10),
  funding_rate      numeric(20, 12),
  units             jsonb NOT NULL,
  source_id         text NOT NULL,
  data_class        text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API')),
  transform_version text NOT NULL,
  ingested_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (high >= low AND close BETWEEN low AND high AND open BETWEEN low AND high),
  UNIQUE (instrument_id, timeframe_sec, observed_at)
);
CREATE TRIGGER market_observations_append_only BEFORE UPDATE OR DELETE ON market_observations
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE propositions (
  proposition_id text PRIMARY KEY,
  kind           text NOT NULL CHECK (kind = 'THRESHOLD'),
  title          text NOT NULL,
  category       text NOT NULL,
  terms          jsonb NOT NULL,
  terms_hash     text NOT NULL CHECK (terms_hash ~ '^[a-f0-9]{64}$'),
  feature_instruments text[] NOT NULL,
  observe_at     timestamptz NOT NULL,
  mode           text NOT NULL CHECK (mode IN ('LIVE_SYNTHETIC', 'REPLAY')),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER propositions_append_only BEFORE UPDATE OR DELETE ON propositions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE venue_listings (
  listing_id     text PRIMARY KEY,
  venue_id       text NOT NULL REFERENCES venues (venue_id),
  market_id      text NOT NULL REFERENCES markets (market_id),
  proposition_id text NOT NULL REFERENCES propositions (proposition_id),
  yes_outcome_id text NOT NULL,
  wording        text NOT NULL,
  terms          jsonb NOT NULL,
  terms_hash     text NOT NULL CHECK (terms_hash ~ '^[a-f0-9]{64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, market_id, proposition_id)
);
CREATE TRIGGER venue_listings_append_only BEFORE UPDATE OR DELETE ON venue_listings
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE contract_matches (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  listing_id           text NOT NULL REFERENCES venue_listings (listing_id),
  proposition_id       text NOT NULL REFERENCES propositions (proposition_id),
  grade                text NOT NULL CHECK (grade IN ('EXACT', 'EQUIVALENT', 'RELATED', 'UNVERIFIED')),
  actionable           boolean NOT NULL,
  result               jsonb NOT NULL,
  matcher_version      text NOT NULL,
  listing_terms_hash   text NOT NULL,
  proposition_terms_hash text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  -- RELATED and UNVERIFIED can never be actionable, whatever the application sends.
  CHECK (NOT actionable OR grade IN ('EXACT', 'EQUIVALENT')),
  UNIQUE (listing_id, matcher_version, listing_terms_hash, proposition_terms_hash)
);
CREATE TRIGGER contract_matches_append_only BEFORE UPDATE OR DELETE ON contract_matches
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Signal Registry ------------------------------------------------------------------------------------

CREATE TABLE signals (
  signal_id        uuid PRIMARY KEY,
  strategy         text NOT NULL CHECK (strategy IN ('PROBABILITY_VALUE', 'PRICE_SCALP')),
  proposition_id   text NOT NULL REFERENCES propositions (proposition_id),
  outcome_id       text NOT NULL,
  dedupe_key       text NOT NULL UNIQUE CHECK (dedupe_key ~ '^[a-f0-9]{64}$'),
  mode             text NOT NULL CHECK (mode = 'LIVE_SYNTHETIC'),
  -- Signal-scope states only: ACTIVE_PAPER / CLOSED_PAPER are per-user (signal_paper_links + positions).
  state            text NOT NULL CHECK (state IN ('WATCH', 'ENTRY_TRIGGERED', 'EXIT_TRIGGERED', 'INVALIDATED', 'EXPIRED', 'CANCELLED', 'NO_TRADE')),
  current_version  integer NOT NULL CHECK (current_version > 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signals_state_idx ON signals (state, updated_at DESC);

-- Database-level copy of the domain transition table (packages/domain/src/intel/signals.ts).
CREATE FUNCTION signals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER signals_guard BEFORE INSERT OR UPDATE OR DELETE ON signals
  FOR EACH ROW EXECUTE FUNCTION signals_guard();

CREATE TABLE signal_versions (
  signal_id    uuid NOT NULL REFERENCES signals (signal_id),
  version      integer NOT NULL CHECK (version > 0),
  content      jsonb NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  actionable   boolean NOT NULL,
  publication  jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (signal_id, version)
);
CREATE TRIGGER signal_versions_append_only BEFORE UPDATE OR DELETE ON signal_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE signal_state_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  signal_id    uuid NOT NULL REFERENCES signals (signal_id),
  version      integer NOT NULL,
  from_state   text,
  to_state     text NOT NULL,
  reason_codes text[] NOT NULL DEFAULT '{}',
  actor        text NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (signal_id, version) REFERENCES signal_versions (signal_id, version)
);
CREATE INDEX signal_state_events_signal_idx ON signal_state_events (signal_id, id);
CREATE TRIGGER signal_state_events_append_only BEFORE UPDATE OR DELETE ON signal_state_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE signal_venue_actions (
  action_id      uuid PRIMARY KEY,
  signal_id      uuid NOT NULL,
  version        integer NOT NULL,
  listing_id     text NOT NULL REFERENCES venue_listings (listing_id),
  venue_id       text NOT NULL REFERENCES venues (venue_id),
  market_id      text NOT NULL REFERENCES markets (market_id),
  outcome_id     text NOT NULL,
  status         text NOT NULL CHECK (status IN ('ACTIONABLE', 'NO_TRADE')),
  match_grade    text NOT NULL CHECK (match_grade IN ('EXACT', 'EQUIVALENT', 'RELATED', 'UNVERIFIED')),
  plan           jsonb NOT NULL,
  plan_hash      text NOT NULL CHECK (plan_hash ~ '^[a-f0-9]{64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (signal_id, version) REFERENCES signal_versions (signal_id, version),
  -- Only EXACT and (reviewed) EQUIVALENT matches can carry an actionable plan.
  CHECK (status = 'NO_TRADE' OR match_grade IN ('EXACT', 'EQUIVALENT')),
  UNIQUE (signal_id, version, listing_id)
);
CREATE TRIGGER signal_venue_actions_append_only BEFORE UPDATE OR DELETE ON signal_venue_actions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- A paper Trade Decision Report opened against a signal version + venue action (one per user per action).
CREATE TABLE signal_paper_links (
  report_id  uuid PRIMARY KEY REFERENCES trade_reports (id),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  signal_id  uuid NOT NULL,
  version    integer NOT NULL,
  action_id  uuid NOT NULL REFERENCES signal_venue_actions (action_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (signal_id, version) REFERENCES signal_versions (signal_id, version),
  UNIQUE (user_id, action_id)
);
CREATE INDEX signal_paper_links_user_idx ON signal_paper_links (user_id, created_at DESC);
CREATE TRIGGER signal_paper_links_append_only BEFORE UPDATE OR DELETE ON signal_paper_links
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Watchlists and alerts ------------------------------------------------------------------------------

-- Users watch a PROPOSITION (signals are short-lived windows on it); alerts fire for its signals.
CREATE TABLE watchlist_items (
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  proposition_id text NOT NULL REFERENCES propositions (proposition_id),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, proposition_id)
);
CREATE INDEX watchlist_items_prop_idx ON watchlist_items (proposition_id) WHERE active;

CREATE TABLE alert_preferences (
  user_id            uuid PRIMARY KEY REFERENCES users (id) ON DELETE RESTRICT,
  enabled            boolean NOT NULL DEFAULT false,
  entry_triggered    boolean NOT NULL DEFAULT true,
  exit_triggered     boolean NOT NULL DEFAULT true,
  invalidated        boolean NOT NULL DEFAULT true,
  expired            boolean NOT NULL DEFAULT false,
  -- Browser/PWA notification permission as reported by the user's browser (consent is the user's).
  browser_permission text NOT NULL DEFAULT 'default' CHECK (browser_permission IN ('default', 'granted', 'denied')),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alerts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  signal_id  uuid NOT NULL,
  version    integer NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('ENTRY_TRIGGERED', 'EXIT_TRIGGERED', 'INVALIDATED', 'EXPIRED')),
  dedupe_key text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz,
  FOREIGN KEY (signal_id, version) REFERENCES signal_versions (signal_id, version),
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX alerts_user_idx ON alerts (user_id, created_at DESC);

-- Durable jobs (PostgreSQL outbox; FOR UPDATE SKIP LOCKED claims) ----------------------------------------

CREATE TABLE jobs (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind                text NOT NULL CHECK (kind IN ('INGEST_OBSERVATIONS', 'GENERATE_SIGNALS', 'EVALUATE_SIGNALS', 'DELIVER_ALERTS', 'MONITOR_PAPER_EXITS', 'SETTLE_PROPOSITIONS')),
  dedupe_key          text UNIQUE,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  status              text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'DEAD')),
  attempts            integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts        integer NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  run_after           timestamptz NOT NULL DEFAULT now(),
  locked_until        timestamptz,
  locked_by           text,
  last_error_category text,
  last_error          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  CHECK (attempts <= max_attempts)
);
CREATE INDEX jobs_claim_idx ON jobs (run_after) WHERE status IN ('QUEUED', 'RUNNING');

CREATE TABLE system_controls (
  key        text PRIMARY KEY CHECK (key IN ('KILL_SWITCH')),
  engaged    boolean NOT NULL,
  reason     text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO system_controls (key, engaged, reason) VALUES ('KILL_SWITCH', false, '');

-- Forecasts, resolutions and settlement --------------------------------------------------------------

CREATE TABLE forecasts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode             text NOT NULL CHECK (mode IN ('LIVE_SYNTHETIC', 'REPLAY')),
  run_id           text,
  signal_id        uuid,
  signal_version   integer,
  proposition_id   text NOT NULL REFERENCES propositions (proposition_id),
  probability_yes  numeric(12, 8) NOT NULL CHECK (probability_yes BETWEEN 0 AND 1),
  probability_low  numeric(12, 8) NOT NULL CHECK (probability_low BETWEEN 0 AND 1),
  probability_high numeric(12, 8) NOT NULL CHECK (probability_high BETWEEN 0 AND 1),
  model_version    text NOT NULL,
  horizon_seconds  integer NOT NULL CHECK (horizon_seconds > 0),
  as_of            timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (signal_id, signal_version) REFERENCES signal_versions (signal_id, version),
  CHECK ((mode = 'REPLAY') = (run_id IS NOT NULL)),
  CHECK (mode = 'REPLAY' OR signal_id IS NOT NULL),
  CHECK (probability_low <= probability_yes AND probability_yes <= probability_high)
);
CREATE UNIQUE INDEX forecasts_signal_version_uq ON forecasts (signal_id, signal_version) WHERE signal_id IS NOT NULL;
CREATE UNIQUE INDEX forecasts_replay_uq ON forecasts (run_id, proposition_id, as_of) WHERE mode = 'REPLAY';
CREATE TRIGGER forecasts_append_only BEFORE UPDATE OR DELETE ON forecasts
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- One resolution per proposition, ever (corrections would be a new, explicitly modelled event).
CREATE TABLE proposition_resolutions (
  proposition_id  text PRIMARY KEY REFERENCES propositions (proposition_id),
  outcome         text NOT NULL CHECK (outcome IN ('YES', 'NO', 'VOID', 'UNRESOLVABLE')),
  observed_value  numeric(30, 10),
  compared_value  numeric(30, 10),
  method          text NOT NULL,
  source          text NOT NULL,
  data_class      text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API')),
  resolved_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER proposition_resolutions_append_only BEFORE UPDATE OR DELETE ON proposition_resolutions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- One settlement per paper report: a retried job cannot settle (or pay out) twice.
CREATE TABLE paper_settlements (
  report_id      uuid PRIMARY KEY REFERENCES trade_reports (id),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  proposition_id text NOT NULL REFERENCES proposition_resolutions (proposition_id),
  outcome        text NOT NULL,
  quantity       numeric(24, 10) NOT NULL,
  payout         numeric(24, 10) NOT NULL CHECK (payout >= 0),
  realized_pnl   numeric(24, 10) NOT NULL,
  settled_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER paper_settlements_append_only BEFORE UPDATE OR DELETE ON paper_settlements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- TRUNCATE guards for the new append-only tables (row triggers do not fire on TRUNCATE; see 0006).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'data_source_policies', 'market_observations', 'propositions', 'venue_listings', 'contract_matches',
    'signals', 'signal_versions', 'signal_state_events', 'signal_venue_actions', 'signal_paper_links',
    'forecasts', 'proposition_resolutions', 'paper_settlements'
  ] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation()',
                   t || '_no_truncate', t);
  END LOOP;
END;
$$;

-- Runtime grants: 0011's body plus the 0012 tables (append-only, reference and column allowlists).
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
    'proposition_resolutions', 'paper_settlements'];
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
    "alert_preferences":     ["enabled", "entry_triggered", "exit_triggered", "invalidated", "expired", "browser_permission", "updated_at"],
    "alerts":                ["read_at"],
    "jobs":                  ["status", "attempts", "run_after", "locked_until", "locked_by", "last_error_category", "last_error", "updated_at", "completed_at"],
    "system_controls":       ["engaged", "reason", "updated_at"]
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
