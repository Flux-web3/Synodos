-- 0025: append-only bridge for upstream VIE-compatible market surge events to CFIE context.
-- No VIE provider, credential, source, or scheduled sender is activated by this migration.
CREATE TABLE intel_vie_surge_attributions (
  run_id uuid PRIMARY KEY,
  source_system text NOT NULL CHECK (source_system = 'VIE'),
  surge_id text NOT NULL CHECK (length(btrim(surge_id)) BETWEEN 1 AND 160),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  instrument_id text NOT NULL REFERENCES instruments(instrument_id),
  crosswalk_id uuid NOT NULL REFERENCES intel_asset_instrument_crosswalk(crosswalk_id),
  asset_id text NOT NULL REFERENCES intel_assets(asset_id),
  anomaly_type text NOT NULL CHECK (anomaly_type IN (
    'VOLUME_SURGE', 'PRICE_VOLUME_SURGE', 'OPEN_INTEREST_SURGE',
    'FUNDING_SPIKE', 'LIQUIDITY_SHIFT'
  )),
  timeframe_sec integer NOT NULL CHECK (timeframe_sec BETWEEN 60 AND 86400),
  move_started_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL,
  market_source_id text NOT NULL,
  market_policy_version text NOT NULL,
  data_class text NOT NULL CHECK (data_class IN ('SYNTHETIC','VENUE_API')),
  input_metrics jsonb NOT NULL CHECK (jsonb_typeof(input_metrics) = 'object'),
  event_source_policy_versions jsonb NOT NULL CHECK (jsonb_typeof(event_source_policy_versions) = 'array'),
  attribution_as_of timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN (
    'POTENTIAL_CATALYST_CANDIDATE', 'RELATED_CONTEXT_ONLY', 'NO_MATCHING_EVENT_CONTEXT'
  )),
  event_count integer NOT NULL CHECK (event_count >= 0),
  potential_catalyst_count integer NOT NULL CHECK (potential_catalyst_count BETWEEN 0 AND event_count),
  attribution_hash text NOT NULL CHECK (attribution_hash ~ '^[a-f0-9]{64}
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_system, surge_id),
  CHECK (observed_at >= move_started_at),
  CHECK (attribution_as_of >= observed_at)
);
CREATE INDEX intel_vie_surge_attributions_asset_idx
  ON intel_vie_surge_attributions(asset_id, move_started_at DESC, run_id);
CREATE INDEX intel_vie_surge_attributions_status_idx
  ON intel_vie_surge_attributions(status, created_at DESC);

CREATE TRIGGER intel_vie_surge_attributions_append_only
  BEFORE UPDATE OR DELETE ON intel_vie_surge_attributions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_vie_surge_attributions_no_truncate
  BEFORE TRUNCATE ON intel_vie_surge_attributions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='synodos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT ON intel_vie_surge_attributions TO synodos_app';
  END IF;
  EXECUTE 'REVOKE ALL ON intel_vie_surge_attributions FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON intel_vie_surge_attributions FROM %I',r);
    END IF;
  END LOOP;
END;
$$;
),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_system, surge_id),
  CHECK (observed_at >= move_started_at),
  CHECK (attribution_as_of >= observed_at)
);
CREATE INDEX intel_vie_surge_attributions_asset_idx
  ON intel_vie_surge_attributions(asset_id, move_started_at DESC, run_id);
CREATE INDEX intel_vie_surge_attributions_status_idx
  ON intel_vie_surge_attributions(status, created_at DESC);

CREATE TRIGGER intel_vie_surge_attributions_append_only
  BEFORE UPDATE OR DELETE ON intel_vie_surge_attributions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_vie_surge_attributions_no_truncate
  BEFORE TRUNCATE ON intel_vie_surge_attributions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='synodos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT ON intel_vie_surge_attributions TO synodos_app';
  END IF;
  EXECUTE 'REVOKE ALL ON intel_vie_surge_attributions FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON intel_vie_surge_attributions FROM %I',r);
    END IF;
  END LOOP;
END;
$$;
