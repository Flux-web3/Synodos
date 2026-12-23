-- Build 2: add the rights-aware fundamental-event ingestion job to the durable worker queue.
-- No source is inserted or enabled here. A source adapter must be explicitly registered and the source
-- must have an owner-managed, current rights grant before it can be read.
ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN (
  'INGEST_OBSERVATIONS', 'GENERATE_SIGNALS', 'EVALUATE_SIGNALS', 'DELIVER_ALERTS', 'MONITOR_PAPER_EXITS',
  'SETTLE_PROPOSITIONS', 'SYNC_CATALOG', 'INGEST_INSTRUMENT', 'COMPUTE_FEATURES', 'PLAN_EVALUATION',
  'EVALUATE_PROPOSITION', 'LIFECYCLE_CHECK', 'SCORE_SIGNALS', 'PURGE_JOBS',
  'EXECUTE_PAPER_ORDER', 'SETTLE_MARKET', 'RESOLVE_MARKETS', 'INGEST_FUNDAMENTAL_EVENTS'
));

-- Keep this job's source queue independently observable without changing global queue limits.
CREATE INDEX jobs_fundamental_ingestion_due_idx
  ON jobs (queue, priority, run_after, id)
  WHERE kind = 'INGEST_FUNDAMENTAL_EVENTS' AND status IN ('QUEUED', 'RUNNING');
