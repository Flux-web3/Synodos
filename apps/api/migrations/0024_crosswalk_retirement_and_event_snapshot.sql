-- 0024: revocable owner-managed asset/instrument crosswalks and stable event-source snapshots.
-- Crosswalks and event-source evidence remain append-only; retirement is represented by a separate record.
CREATE TABLE intel_asset_instrument_crosswalk_retirements (
  retirement_id uuid PRIMARY KEY,
  crosswalk_id uuid NOT NULL UNIQUE REFERENCES intel_asset_instrument_crosswalk(crosswalk_id),
  retired_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 12 AND 1200),
  evidence_url text NOT NULL CHECK (evidence_url ~ '^https://'),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX intel_asset_instrument_crosswalk_retirements_time_idx
  ON intel_asset_instrument_crosswalk_retirements(retired_at DESC,crosswalk_id);
CREATE FUNCTION intel_asset_crosswalk_retirement_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('intel-asset-crosswalk:' || NEW.crosswalk_id::text,0));
  RETURN NEW;
END;
$$;
CREATE TRIGGER intel_asset_crosswalk_retirement_lock
  BEFORE INSERT ON intel_asset_instrument_crosswalk_retirements
  FOR EACH ROW EXECUTE FUNCTION intel_asset_crosswalk_retirement_lock();
CREATE TRIGGER intel_asset_crosswalk_retirements_append_only
  BEFORE UPDATE OR DELETE ON intel_asset_instrument_crosswalk_retirements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER intel_asset_crosswalk_retirements_no_truncate
  BEFORE TRUNCATE ON intel_asset_instrument_crosswalk_retirements
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Serialize source-lineage additions with event-study reads. The API takes the matching shared lock
-- before selecting event evidence, so the exact source set cannot change during the study.
CREATE FUNCTION intel_event_observation_insert_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('intel-event-version:' || NEW.event_id::text || ':' || NEW.event_version::text,0));
  RETURN NEW;
END;
$$;
CREATE TRIGGER intel_event_observation_insert_lock
  BEFORE INSERT ON intel_event_observations
  FOR EACH ROW EXECUTE FUNCTION intel_event_observation_insert_lock();

DO $$
DECLARE r text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='synodos_app') THEN
    EXECUTE 'GRANT SELECT ON intel_asset_instrument_crosswalk_retirements TO synodos_app';
  END IF;
  EXECUTE 'REVOKE ALL ON intel_asset_instrument_crosswalk_retirements FROM PUBLIC';
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON intel_asset_instrument_crosswalk_retirements FROM %I',r);
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION intel_event_asset_link_insert_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('intel-event-version:' || NEW.event_id::text || ':' || NEW.event_version::text,0));
  RETURN NEW;
END;
$$;
CREATE TRIGGER intel_event_asset_link_insert_lock
  BEFORE INSERT ON intel_event_asset_links
  FOR EACH ROW EXECUTE FUNCTION intel_event_asset_link_insert_lock();

CREATE FUNCTION intel_event_asset_link_evidence_insert_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE event_key record;
BEGIN
  SELECT event_id,event_version INTO event_key FROM intel_event_asset_links WHERE link_id=NEW.link_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'event asset link not found' USING ERRCODE='foreign_key_violation'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('intel-event-version:' || event_key.event_id::text || ':' || event_key.event_version::text,0));
  RETURN NEW;
END;
$$;
CREATE TRIGGER intel_event_asset_link_evidence_insert_lock
  BEFORE INSERT ON intel_event_asset_link_evidence
  FOR EACH ROW EXECUTE FUNCTION intel_event_asset_link_evidence_insert_lock();
