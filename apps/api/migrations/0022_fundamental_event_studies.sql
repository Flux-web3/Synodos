-- 0022: verified crypto-asset/instrument crosswalk and immutable event-study evidence.
-- No market provider is enabled. Existing synthetic observations remain explicitly SYNTHETIC.
CREATE TABLE intel_asset_instrument_crosswalk (
  crosswalk_id uuid PRIMARY KEY,
  asset_id text NOT NULL REFERENCES intel_assets(asset_id),
  instrument_id text NOT NULL REFERENCES instruments(instrument_id),
  relationship text NOT NULL CHECK (relationship IN ('SAME_ASSET_SPOT','SAME_ASSET_PERPETUAL','INDEX_REFERENCE')),
  verification_status text NOT NULL CHECK (verification_status IN ('VERIFIED','REJECTED','RETIRED')),
  evidence_url text NOT NULL CHECK (evidence_url ~ '^https://'),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  UNIQUE (asset_id,instrument_id,valid_from)
);

CREATE FUNCTION intel_asset_instrument_crosswalk_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  identity_status text;
  instrument_kind text;
BEGIN
  SELECT a.identity_status INTO identity_status
    FROM intel_assets a WHERE a.asset_id = NEW.asset_id;
  IF identity_status IS DISTINCT FROM 'VERIFIED' THEN
    RAISE EXCEPTION 'crosswalk requires a VERIFIED canonical asset'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT i.kind INTO instrument_kind
    FROM instruments i WHERE i.instrument_id = NEW.instrument_id;
  IF (NEW.relationship = 'SAME_ASSET_SPOT' AND instrument_kind <> 'SPOT')
     OR (NEW.relationship = 'SAME_ASSET_PERPETUAL' AND instrument_kind <> 'PERPETUAL')
     OR (NEW.relationship = 'INDEX_REFERENCE' AND instrument_kind <> 'INDEX') THEN
    RAISE EXCEPTION 'crosswalk relationship does not match instrument kind'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER intel_asset_instrument_crosswalk_guard
  BEFORE INSERT ON intel_asset_instrument_crosswalk
  FOR EACH ROW EXECUTE FUNCTION intel_asset_instrument_crosswalk_guard();

CREATE INDEX intel_asset_instrument_crosswalk_lookup_idx ON intel_asset_instrument_crosswalk(asset_id,verification_status,valid_from,instrument_id);
CREATE TRIGGER intel_asset_instrument_crosswalk_append_only BEFORE UPDATE OR DELETE ON intel_asset_instrument_crosswalk FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_asset_instrument_crosswalk_no_truncate BEFORE TRUNCATE ON intel_asset_instrument_crosswalk FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE TABLE intel_event_study_runs (
  study_id uuid PRIMARY KEY,
  methodology_version text NOT NULL,
  asset_id text NOT NULL REFERENCES intel_assets(asset_id),
  event_id uuid NOT NULL,
  event_version integer NOT NULL,
  instrument_id text NOT NULL REFERENCES instruments(instrument_id),
  crosswalk_id uuid NOT NULL REFERENCES intel_asset_instrument_crosswalk(crosswalk_id),
  source_id text NOT NULL,
  source_policy_version text,
  data_class text NOT NULL CHECK (data_class IN ('SYNTHETIC','VENUE_API')),
  timeframe_sec integer NOT NULL CHECK (timeframe_sec > 0),
  event_anchor_at timestamptz NOT NULL,
  anchor_basis text NOT NULL CHECK (anchor_basis IN ('EVENT_OCCURRED','FIRST_PUBLISHED','FIRST_SEEN')),
  computed_at timestamptz NOT NULL DEFAULT now(),
  window_spec jsonb NOT NULL CHECK (jsonb_typeof(window_spec)='object'),
  quality jsonb NOT NULL CHECK (jsonb_typeof(quality)='object'),
  FOREIGN KEY(event_id,event_version) REFERENCES intel_event_versions(event_id,version)
);
CREATE INDEX intel_event_study_runs_asset_idx ON intel_event_study_runs(asset_id,computed_at DESC,study_id);

CREATE TABLE intel_event_study_results (
  study_id uuid NOT NULL REFERENCES intel_event_study_runs(study_id),
  horizon_sec integer NOT NULL CHECK (horizon_sec > 0),
  pre_return numeric(24,12),
  post_return numeric(24,12),
  abnormal_return numeric(24,12),
  pre_quote_turnover numeric(30,10),
  post_quote_turnover numeric(30,10),
  turnover_ratio numeric(24,12),
  pre_realized_vol numeric(24,12),
  post_realized_vol numeric(24,12),
  realized_vol_ratio numeric(24,12),
  max_favourable_excursion numeric(24,12),
  max_adverse_excursion numeric(24,12),
  pre_bar_count integer NOT NULL CHECK (pre_bar_count>=0),
  post_bar_count integer NOT NULL CHECK (post_bar_count>=0),
  quality_status text NOT NULL CHECK (quality_status IN ('VALID','INSUFFICIENT','GAP','RIGHTS_BLOCKED','IDENTITY_UNVERIFIED')),
  reason_codes text[] NOT NULL DEFAULT '{}',
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(study_id,horizon_sec)
);
CREATE INDEX intel_event_study_results_quality_idx ON intel_event_study_results(quality_status,study_id);
CREATE TRIGGER intel_event_study_runs_append_only BEFORE UPDATE OR DELETE ON intel_event_study_runs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_event_study_results_append_only BEFORE UPDATE OR DELETE ON intel_event_study_results FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_event_study_runs_no_truncate BEFORE TRUNCATE ON intel_event_study_runs FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_event_study_results_no_truncate BEFORE TRUNCATE ON intel_event_study_results FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE r text;
BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='synodos_app') THEN
  EXECUTE 'REVOKE ALL ON intel_asset_instrument_crosswalk FROM synodos_app';
  EXECUTE 'GRANT SELECT ON intel_asset_instrument_crosswalk TO synodos_app';
  EXECUTE 'GRANT SELECT, INSERT ON intel_event_study_runs TO synodos_app';
  EXECUTE 'GRANT SELECT, INSERT ON intel_event_study_results TO synodos_app';
 END IF;
 EXECUTE 'REVOKE ALL ON intel_asset_instrument_crosswalk,intel_event_study_runs,intel_event_study_results FROM PUBLIC';
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON intel_asset_instrument_crosswalk,intel_event_study_runs,intel_event_study_results FROM %I',r);
  END IF;
 END LOOP;
END;
$$;
