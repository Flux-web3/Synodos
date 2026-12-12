-- 0017 — rights-aware crypto fundamental event foundation.
-- Additive only. No provider is enabled and no external feed is connected by this migration.
-- Runtime source/rights registry is SELECT-only; app can append evidence but cannot self-grant permissions.

CREATE TABLE intel_content_sources (
  source_id       text PRIMARY KEY CHECK (source_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{1,79}$'),
  display_name    text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 160),
  source_class    text NOT NULL CHECK (source_class IN (
    'OFFICIAL_PRIMARY', 'LICENSED_NEWS', 'AGGREGATOR', 'ONCHAIN_PROVIDER',
    'MACRO_OFFICIAL', 'HAZARD_OFFICIAL', 'USER_SUBMITTED', 'SYNTHETIC_FIXTURE')),
  homepage_url    text CHECK (homepage_url IS NULL OR homepage_url ~ '^https://'),
  enabled         boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE intel_source_rights (
  source_id                 text NOT NULL REFERENCES intel_content_sources (source_id),
  version                   integer NOT NULL CHECK (version > 0),
  status                    text NOT NULL CHECK (status IN ('APPROVED', 'SUSPENDED', 'REVOKED')),
  effective_at              timestamptz NOT NULL,
  expires_at                timestamptz NOT NULL,
  revoked_at                timestamptz,
  can_ingest                boolean NOT NULL DEFAULT false,
  can_store_metadata        boolean NOT NULL DEFAULT false,
  can_store_headline        boolean NOT NULL DEFAULT false,
  can_store_excerpt         boolean NOT NULL DEFAULT false,
  can_derive                boolean NOT NULL DEFAULT false,
  can_model_process         boolean NOT NULL DEFAULT false,
  can_display_title         boolean NOT NULL DEFAULT false,
  can_display_excerpt       boolean NOT NULL DEFAULT false,
  can_alert                 boolean NOT NULL DEFAULT false,
  can_export                boolean NOT NULL DEFAULT false,
  can_retain_history        boolean NOT NULL DEFAULT false,
  can_historical_replay     boolean NOT NULL DEFAULT false,
  attribution_text          text,
  max_excerpt_chars         integer NOT NULL DEFAULT 0 CHECK (max_excerpt_chars BETWEEN 0 AND 4000),
  terms_reference           text NOT NULL CHECK (length(btrim(terms_reference)) BETWEEN 1 AND 2048),
  terms_evidence_sha256     text NOT NULL CHECK (terms_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at               timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, version),
  CHECK (expires_at > effective_at),
  CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL)),
  CHECK (NOT can_store_headline OR can_store_metadata),
  CHECK (NOT can_store_excerpt OR can_store_metadata),
  CHECK (NOT can_derive OR (can_ingest AND can_store_metadata)),
  CHECK (NOT can_model_process OR can_derive),
  CHECK (NOT can_display_title OR (can_store_headline AND can_derive)),
  CHECK (NOT can_display_excerpt OR (can_display_title AND can_store_excerpt)),
  CHECK (NOT can_alert OR (can_display_title AND can_derive)),
  CHECK (NOT can_export OR can_display_title),
  CHECK (NOT can_retain_history OR can_store_metadata),
  CHECK (NOT can_historical_replay OR can_retain_history)
);
CREATE INDEX intel_source_rights_current_idx
  ON intel_source_rights (source_id, version DESC, effective_at, expires_at);

-- Rights-version insertion serialises with runtime checks. The app uses the same advisory lock before
-- reading the current grant, so revocation either precedes an action or commits after that action.
CREATE FUNCTION intel_source_rights_insert_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('intel-source-rights:' || NEW.source_id, 0));
  RETURN NEW;
END;
$$;
CREATE TRIGGER intel_source_rights_insert_lock
  BEFORE INSERT ON intel_source_rights FOR EACH ROW EXECUTE FUNCTION intel_source_rights_insert_lock();

-- No raw article body, HTML, image or arbitrary provider payload is retained in this model.
CREATE TABLE intel_source_observations (
  observation_id       uuid PRIMARY KEY,
  source_id            text NOT NULL,
  rights_version       integer NOT NULL,
  source_event_id      text NOT NULL CHECK (length(btrim(source_event_id)) BETWEEN 1 AND 240),
  canonical_url        text CHECK (canonical_url IS NULL OR canonical_url ~ '^https://'),
  publisher            text CHECK (publisher IS NULL OR length(publisher) <= 160),
  headline              text CHECK (headline IS NULL OR length(headline) <= 500),
  excerpt               text CHECK (excerpt IS NULL OR length(excerpt) <= 4000),
  content_sha256        text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  language              text CHECK (language IS NULL OR language ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  observed_category     text NOT NULL CHECK (observed_category IN (
    'CEX_LISTING', 'CEX_DELISTING', 'CEX_RESTRICTION', 'TOKEN_LAUNCH', 'TOKEN_UNLOCK',
    'TOKEN_EMISSION', 'TOKEN_BURN', 'TOKEN_BUYBACK', 'TREASURY_ACTIVITY', 'PROTOCOL_LAUNCH',
    'PROTOCOL_UPGRADE', 'INTEGRATION', 'GOVERNANCE', 'EXPLOIT', 'OUTAGE', 'REGULATORY',
    'MACRO', 'INSTITUTIONAL_FLOW', 'ONCHAIN_FLOW', 'DERIVATIVES_POSITIONING', 'GEOPOLITICAL',
    'NATURAL_HAZARD', 'OTHER')),
  published_at          timestamptz,
  event_occurred_at     timestamptz,
  source_updated_at     timestamptz,
  first_seen_at         timestamptz NOT NULL,
  ingested_at           timestamptz NOT NULL DEFAULT now(),
  data_class            text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'REPLAY', 'LICENSED_EXTERNAL', 'USER_SUBMITTED')),
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (source_id, rights_version) REFERENCES intel_source_rights (source_id, version),
  CHECK (published_at IS NULL OR published_at <= first_seen_at),
  CHECK (first_seen_at <= ingested_at)
);
CREATE UNIQUE INDEX intel_source_observations_dedupe_idx
  ON intel_source_observations (
    source_id, source_event_id, COALESCE(source_updated_at, '-infinity'::timestamptz), content_sha256
  );
CREATE INDEX intel_source_observations_first_seen_idx
  ON intel_source_observations (first_seen_at DESC, observation_id);
CREATE INDEX intel_source_observations_event_time_idx
  ON intel_source_observations (event_occurred_at, observed_category);

CREATE TABLE intel_events (
  event_id                uuid PRIMARY KEY,
  canonical_key           text NOT NULL CHECK (canonical_key ~ '^[a-f0-9]{64}$'),
  canonical_key_version   text NOT NULL CHECK (canonical_key_version = 'event-key-v1'),
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (canonical_key_version, canonical_key)
);

CREATE TABLE intel_event_versions (
  event_id              uuid NOT NULL REFERENCES intel_events (event_id),
  version               integer NOT NULL CHECK (version > 0),
  category              text NOT NULL CHECK (category IN (
    'CEX_LISTING', 'CEX_DELISTING', 'CEX_RESTRICTION', 'TOKEN_LAUNCH', 'TOKEN_UNLOCK',
    'TOKEN_EMISSION', 'TOKEN_BURN', 'TOKEN_BUYBACK', 'TREASURY_ACTIVITY', 'PROTOCOL_LAUNCH',
    'PROTOCOL_UPGRADE', 'INTEGRATION', 'GOVERNANCE', 'EXPLOIT', 'OUTAGE', 'REGULATORY',
    'MACRO', 'INSTITUTIONAL_FLOW', 'ONCHAIN_FLOW', 'DERIVATIVES_POSITIONING', 'GEOPOLITICAL',
    'NATURAL_HAZARD', 'OTHER')),
  status                text NOT NULL CHECK (status IN (
    'SCHEDULED', 'REPORTED_UNCONFIRMED', 'CORROBORATED', 'ESCALATED', 'UPDATED',
    'RESOLVED', 'RETRACTED', 'SUPERSEDED')),
  severity              text NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN')),
  source_confidence     text NOT NULL CHECK (source_confidence IN (
    'UNVERIFIED', 'SINGLE_SOURCE', 'INDEPENDENTLY_CORROBORATED', 'PRIMARY_CONFIRMED')),
  title                 text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 500),
  summary               text CHECK (summary IS NULL OR length(summary) <= 4000),
  event_occurred_at     timestamptz,
  time_precision        text NOT NULL CHECK (time_precision IN ('EXACT', 'DATE', 'ESTIMATED', 'UNKNOWN')),
  facts                 jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(facts) = 'array'),
  geographies           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(geographies) = 'array'),
  content_sha256        text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, version),
  UNIQUE (event_id, content_sha256)
);
CREATE INDEX intel_event_versions_category_idx ON intel_event_versions (category, status, recorded_at DESC);

CREATE TABLE intel_event_observations (
  event_id             uuid NOT NULL,
  event_version        integer NOT NULL,
  observation_id       uuid NOT NULL REFERENCES intel_source_observations (observation_id),
  lineage_type         text NOT NULL CHECK (lineage_type IN (
    'ORIGINATES', 'SYNDICATED_COPY', 'INDEPENDENT_CORROBORATION', 'UPDATES', 'CORRECTS', 'RETRACTS')),
  recorded_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, event_version, observation_id, lineage_type),
  FOREIGN KEY (event_id, event_version) REFERENCES intel_event_versions (event_id, version)
);

-- Asset identity is not ticker identity. Contract/network identifiers are preferred; tickers may collide.
CREATE TABLE intel_assets (
  asset_id              text PRIMARY KEY CHECK (length(btrim(asset_id)) BETWEEN 1 AND 160),
  symbol                text NOT NULL CHECK (symbol = upper(symbol) AND length(symbol) BETWEEN 1 AND 32),
  name                  text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  chain_id              text,
  contract_address      text,
  identity_status       text NOT NULL CHECK (identity_status IN ('VERIFIED', 'AMBIGUOUS', 'UNVERIFIED')),
  identity_evidence     text NOT NULL CHECK (length(btrim(identity_evidence)) BETWEEN 1 AND 1000),
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (contract_address IS NULL OR chain_id IS NOT NULL)
);
CREATE UNIQUE INDEX intel_assets_contract_uq
  ON intel_assets (lower(chain_id), lower(contract_address))
  WHERE chain_id IS NOT NULL AND contract_address IS NOT NULL;

CREATE TABLE intel_asset_aliases (
  alias_id             uuid PRIMARY KEY,
  asset_id             text NOT NULL REFERENCES intel_assets (asset_id),
  alias                text NOT NULL CHECK (length(btrim(alias)) BETWEEN 1 AND 160),
  alias_type           text NOT NULL CHECK (alias_type IN ('TICKER', 'NAME', 'EXCHANGE_SYMBOL', 'CONTRACT', 'LEGACY_SYMBOL')),
  source_id            text REFERENCES intel_content_sources (source_id),
  valid_from           timestamptz,
  valid_to             timestamptz,
  recorded_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to > valid_from)
);
CREATE INDEX intel_asset_aliases_lookup_idx ON intel_asset_aliases (lower(alias), alias_type);

CREATE TABLE intel_event_asset_links (
  link_id              uuid PRIMARY KEY,
  link_fingerprint     text NOT NULL UNIQUE CHECK (link_fingerprint ~ '^[a-f0-9]{64}$'),
  event_id             uuid NOT NULL,
  event_version        integer NOT NULL,
  asset_id             text NOT NULL REFERENCES intel_assets (asset_id),
  relationship         text NOT NULL CHECK (relationship IN ('DIRECT', 'INDIRECT', 'SPECULATIVE')),
  mechanism            text NOT NULL CHECK (length(btrim(mechanism)) BETWEEN 12 AND 1200),
  confidence           text NOT NULL CHECK (confidence IN ('HIGH', 'MEDIUM', 'LOW')),
  recorded_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, event_version) REFERENCES intel_event_versions (event_id, version)
);
CREATE INDEX intel_event_asset_links_asset_idx ON intel_event_asset_links (asset_id, recorded_at DESC);
CREATE INDEX intel_event_asset_links_event_idx ON intel_event_asset_links (event_id, event_version);

CREATE TABLE intel_event_asset_link_evidence (
  link_id               uuid NOT NULL REFERENCES intel_event_asset_links (link_id),
  observation_id        uuid NOT NULL REFERENCES intel_source_observations (observation_id),
  PRIMARY KEY (link_id, observation_id)
);

-- The source descriptor is owner-editable configuration; all provider permissions remain append-only.
CREATE FUNCTION intel_content_source_update_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_id <> OLD.source_id OR NEW.source_class <> OLD.source_class
     OR NEW.homepage_url IS DISTINCT FROM OLD.homepage_url THEN
    RAISE EXCEPTION 'source identity fields are immutable; create a new source record' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('intel-source-rights:' || OLD.source_id, 0));
  RETURN NEW;
END;
$$;
CREATE TRIGGER intel_content_sources_update_guard BEFORE UPDATE ON intel_content_sources
  FOR EACH ROW EXECUTE FUNCTION intel_content_source_update_guard();
CREATE TRIGGER intel_content_sources_no_delete BEFORE DELETE ON intel_content_sources
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_content_sources_no_truncate BEFORE TRUNCATE ON intel_content_sources
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'intel_source_rights', 'intel_source_observations', 'intel_events', 'intel_event_versions',
    'intel_event_observations', 'intel_assets', 'intel_asset_aliases',
    'intel_event_asset_links', 'intel_event_asset_link_evidence'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_mutation()',
      t || '_append_only', t
    );
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation()',
      t || '_no_truncate', t
    );
  END LOOP;
END;
$$;

-- Preserve existing least-privilege grants. Runtime may append event evidence but cannot grant source
-- permissions or insert/alter canonical asset identities.
CREATE OR REPLACE FUNCTION apply_app_grants() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  append_only text[] := ARRAY[
    'audit_events', 'venue_data_rights_policies', 'capability_profiles', 'fee_schedules',
    'market_snapshots', 'strategy_versions', 'evidence_items', 'risk_policies', 'trade_decisions',
    'trade_report_versions', 'trade_report_events', 'order_events', 'fills', 'ledger_entries',
    'trade_report_exports', 'strategies',
    'data_source_policies', 'market_observations', 'propositions', 'venue_listings', 'contract_matches',
    'signal_versions', 'signal_state_events', 'signal_venue_actions', 'signal_paper_links', 'forecasts',
    'proposition_resolutions', 'paper_settlements',
    'venue_listing_versions', 'feature_snapshots', 'signal_evaluations', 'alert_suppressions',
    'queue_limit_events', 'user_forecasts', 'market_resolution_events', 'market_settlements',
    'intel_source_observations', 'intel_events', 'intel_event_versions', 'intel_event_observations',
    'intel_event_asset_links', 'intel_event_asset_link_evidence'
  ];
  read_only text[] := ARRAY[
    'intel_content_sources', 'intel_source_rights', 'intel_assets', 'intel_asset_aliases'
  ];
  reference text[] := ARRAY['venues', 'markets', 'underlying_assets', 'instruments'];
  updatable jsonb := '{
    "users": ["display_name", "password_hash", "password_changed_at", "updated_at"],
    "sessions": ["last_seen_at", "idle_expires_at", "revoked_at", "revoked_reason"],
    "password_reset_tokens": ["used_at"],
    "user_settings": ["timezone", "default_time_in_force", "email_notifications", "updated_at"],
    "research_runs": ["status", "completed_at"],
    "trade_reports": ["status", "closed_at"],
    "orders": ["status", "updated_at", "filled_quantity", "average_fill_price", "cancel_reason", "reserved_amount"],
    "positions": ["quantity", "cost_basis", "realized_pnl", "fees_paid", "status", "closed_at", "updated_at"],
    "portfolios": ["created_at"],
    "rate_limit_slots": ["bucket_key", "hits", "window_ends_at"],
    "signals": ["state", "current_version", "state_changed_at", "updated_at"],
    "watchlist_items": ["active", "updated_at"],
    "alert_preferences": ["enabled", "entry_triggered", "exit_triggered", "invalidated", "expired", "browser_permission", "updated_at", "quiet_start_minute", "quiet_end_minute"],
    "alerts": ["read_at", "browser_status", "browser_updated_at"],
    "jobs": ["status", "attempts", "run_after", "locked_until", "locked_by", "last_error_category", "last_error", "updated_at", "completed_at",
             "lease_token", "heartbeat_at", "started_at", "last_duration_ms", "total_duration_ms", "defer_count", "requeue_count", "error_class", "priority"],
    "system_controls": ["engaged", "reason", "updated_at"],
    "catalog_entity_state": ["current_version", "status", "last_seen_at", "last_error_category", "last_error", "updated_at", "seen_in_run"],
    "market_processing_state": ["last_bucket", "last_status", "consecutive_failures", "last_error_category", "last_success_at", "updated_at"],
    "pipeline_checkpoints": ["run_id", "cursor", "batch", "completed", "failed", "state", "last_success_at", "last_error_category", "updated_at", "details"],
    "worker_heartbeats": ["last_seen_at", "state", "in_flight", "processed", "failed", "stopped_at"],
    "job_kind_stats": ["runs", "failures", "total_ms", "max_ms", "updated_at"],
    "scoring_runs": ["finished_at", "evaluated", "skipped", "state"],
    "queue_limits": ["max_running", "updated_at"]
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
    FOREACH t IN ARRAY read_only LOOP
      EXECUTE format('GRANT SELECT ON %I TO synodos_app', t);
    END LOOP;
    FOREACH t IN ARRAY reference LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO synodos_app', t);
    END LOOP;
    FOR t IN SELECT jsonb_object_keys(updatable) LOOP
      SELECT string_agg(quote_ident(c), ', ') INTO cols FROM jsonb_array_elements_text(updatable -> t) c;
      EXECUTE format('GRANT SELECT, INSERT ON %I TO synodos_app', t);
      EXECUTE format('GRANT UPDATE (%s) ON %I TO synodos_app', cols, t);
    END LOOP;
    EXECUTE 'GRANT DELETE ON jobs TO synodos_app';
    EXECUTE 'GRANT SELECT ON schema_migrations TO synodos_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO synodos_app';
  ELSE
    RAISE NOTICE 'role synodos_app does not exist; runtime grants not applied (see scripts/db/create-app-role.sql)';
  END IF;

  EXECUTE 'REVOKE ALL ON SCHEMA public FROM PUBLIC';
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
  EXECUTE 'REVOKE ALL ON FUNCTION apply_app_grants() FROM PUBLIC';
END;
$$;
REVOKE ALL ON FUNCTION apply_app_grants() FROM PUBLIC;
SELECT apply_app_grants();
