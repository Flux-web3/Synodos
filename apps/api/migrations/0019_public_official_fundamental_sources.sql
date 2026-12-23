-- Build 3: separate official public information from licensed provider content.
-- Source descriptors are disabled with no rights grants. An owner must review terms, insert a current
-- rights row and explicitly enable each source before the app can fetch or persist its observations.
ALTER TABLE intel_source_observations
  DROP CONSTRAINT intel_source_observations_data_class_check;
ALTER TABLE intel_source_observations
  ADD CONSTRAINT intel_source_observations_data_class_check
  CHECK (data_class IN ('SYNTHETIC', 'REPLAY', 'LICENSED_EXTERNAL', 'PUBLIC_EXTERNAL', 'USER_SUBMITTED'));

INSERT INTO intel_content_sources (source_id, display_name, source_class, homepage_url, enabled)
VALUES
  ('bls-release-calendar', 'U.S. Bureau of Labor Statistics — Release Calendar', 'MACRO_OFFICIAL', 'https://www.bls.gov/schedule/news_release/bls.ics', false),
  ('fed-board-monetary-policy', 'Federal Reserve Board — Monetary Policy RSS', 'MACRO_OFFICIAL', 'https://www.federalreserve.gov/feeds/press_monetary.xml', false),
  ('usgs-significant-earthquakes', 'U.S. Geological Survey — Significant Earthquakes', 'HAZARD_OFFICIAL', 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_day.geojson', false)
ON CONFLICT (source_id) DO NOTHING;
