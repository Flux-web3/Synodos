-- 0023: event-study execution provenance and idempotency.
-- The event-study runner persists only after identity, event-source and market-data rights checks.
ALTER TABLE intel_event_study_runs
  ADD COLUMN study_fingerprint text,
  ADD COLUMN event_source_policy_versions jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(event_source_policy_versions) = 'array');

-- Existing Build 7 rows predate fingerprints; preserve them without fabricating a fingerprint.
CREATE UNIQUE INDEX intel_event_study_runs_fingerprint_uq
  ON intel_event_study_runs(study_fingerprint) WHERE study_fingerprint IS NOT NULL;

ALTER TABLE intel_event_study_runs
  ADD CONSTRAINT intel_event_study_runs_fingerprint_check
  CHECK (study_fingerprint IS NULL OR study_fingerprint ~ '^[a-f0-9]{64}$');

COMMENT ON COLUMN intel_event_study_runs.study_fingerprint IS
  'SHA-256 of immutable event, crosswalk, policy, timeframe, anchor and window inputs; prevents duplicate execution.';
COMMENT ON COLUMN intel_event_study_runs.event_source_policy_versions IS
  'Exact current CFIE source-rights versions checked when the event anchor was resolved.';
