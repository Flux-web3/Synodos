-- Build 5: append-only retirement of aliases without mutating canonical identity history.
CREATE TABLE intel_asset_alias_retirements (
  alias_id          uuid PRIMARY KEY REFERENCES intel_asset_aliases (alias_id),
  retired_at        timestamptz NOT NULL,
  reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 500),
  evidence_url      text NOT NULL CHECK (evidence_url ~ '^https://'),
  recorded_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER intel_asset_alias_retirements_append_only
  BEFORE UPDATE OR DELETE ON intel_asset_alias_retirements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER intel_asset_alias_retirements_no_truncate
  BEFORE TRUNCATE ON intel_asset_alias_retirements
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE
  r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synodos_app') THEN
    EXECUTE 'REVOKE ALL ON intel_asset_alias_retirements FROM synodos_app';
    EXECUTE 'GRANT SELECT ON intel_asset_alias_retirements TO synodos_app';
  END IF;
  EXECUTE 'REVOKE ALL ON intel_asset_alias_retirements FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON intel_asset_alias_retirements FROM %I', r);
    END IF;
  END LOOP;
END;
$$;
