-- 0026: out-of-sample crypto forecast research evaluation; no user-facing forecasts are released.
-- Persisted artifacts are aggregate research metrics and provenance, not raw news or market payloads.
CREATE TABLE intel_forecast_research_runs (
  run_id uuid PRIMARY KEY,
  fingerprint text NOT NULL UNIQUE CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  model_version text NOT NULL CHECK (length(btrim(model_version)) BETWEEN 1 AND 120),
  methodology_version text NOT NULL CHECK (length(btrim(methodology_version)) BETWEEN 1 AND 120),
  data_class text NOT NULL CHECK (data_class IN ('SYNTHETIC','VENUE_API','MIXED')),
  evaluated_at timestamptz NOT NULL,
  holdout_started_at timestamptz NOT NULL,
  holdout_ended_at timestamptz NOT NULL,
  sample_count integer NOT NULL CHECK (sample_count > 0),
  independent_event_clusters integer NOT NULL CHECK (independent_event_clusters >= 0),
  source_policy_versions jsonb NOT NULL CHECK (jsonb_typeof(source_policy_versions) = 'array'),
  release_status text NOT NULL DEFAULT 'NOT_RELEASED' CHECK (release_status = 'NOT_RELEASED'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (holdout_ended_at > holdout_started_at)
);
CREATE INDEX intel_forecast_research_runs_model_idx
  ON intel_forecast_research_runs(model_version, evaluated_at DESC, run_id);

CREATE TABLE intel_forecast_research_target_metrics (
  run_id uuid NOT NULL REFERENCES intel_forecast_research_runs(run_id),
  target text NOT NULL CHECK (target IN ('UPSIDE','DOWNSIDE','VOLATILITY_EXPANSION')),
  sample_count integer NOT NULL CHECK (sample_count >= 0),
  positives integer NOT NULL CHECK (positives >= 0),
  negatives integer NOT NULL CHECK (negatives >= 0),
  independent_event_clusters integer NOT NULL CHECK (independent_event_clusters >= 0),
  brier_score numeric(16,12),
  log_loss numeric(16,12),
  expected_calibration_error numeric(16,12),
  brier_skill_score numeric(16,12),
  roc_auc numeric(16,12),
  calibration_bins jsonb NOT NULL CHECK (jsonb_typeof(calibration_bins) = 'array'),
  review_status text NOT NULL CHECK (review_status IN (
    'INSUFFICIENT_OUT_OF_SAMPLE_DATA',
    'SYNTHETIC_ONLY_NOT_ELIGIBLE',
    'MIXED_DATA_CLASS_NOT_ELIGIBLE',
    'CALIBRATION_NOT_ACCEPTABLE',
    'REVIEW_ELIGIBLE_NOT_RELEASED'
  )),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, target),
  CHECK (positives + negatives = sample_count),
  CHECK (brier_score IS NULL OR brier_score BETWEEN 0 AND 1),
  CHECK (expected_calibration_error IS NULL OR expected_calibration_error BETWEEN 0 AND 1),
  CHECK (roc_auc IS NULL OR roc_auc BETWEEN 0 AND 1)
);

CREATE TRIGGER intel_forecast_research_runs_append_only
  BEFORE UPDATE OR DELETE ON intel_forecast_research_runs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_forecast_research_runs_no_truncate
  BEFORE TRUNCATE ON intel_forecast_research_runs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_forecast_research_target_metrics_append_only
  BEFORE UPDATE OR DELETE ON intel_forecast_research_target_metrics
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_forecast_research_target_metrics_no_truncate
  BEFORE TRUNCATE ON intel_forecast_research_target_metrics
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='synodos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT ON intel_forecast_research_runs TO synodos_app';
    EXECUTE 'GRANT SELECT, INSERT ON intel_forecast_research_target_metrics TO synodos_app';
  END IF;
  EXECUTE 'REVOKE ALL ON intel_forecast_research_runs,intel_forecast_research_target_metrics FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON intel_forecast_research_runs,intel_forecast_research_target_metrics FROM %I',r);
    END IF;
  END LOOP;
END;
$$;
