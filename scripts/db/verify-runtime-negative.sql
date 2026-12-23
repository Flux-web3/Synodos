-- Negative tests run AS THE RUNTIME ROLE: every statement must be refused. Nothing is changed (each
-- attempt runs inside a sub-transaction that is rolled back, and the whole script ends in ROLLBACK).
--   psql "$RUNTIME_URL" -X -q -f scripts/db/verify-runtime-negative.sql
-- Output: one PASS/FAIL row per attempt. Any FAIL blocks staging traffic.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE neg_results (attempt text, result text, sqlstate text) ON COMMIT DROP;

DO $$
DECLARE
  stmt text;
  attempts text[] := ARRAY[
    'DELETE FROM fills WHERE false',
    'TRUNCATE ledger_entries',
    'UPDATE trade_report_versions SET schema_version = schema_version WHERE false',
    'UPDATE orders SET quantity = quantity WHERE false',
    'UPDATE orders SET limit_price = limit_price WHERE false',
    'UPDATE positions SET user_id = user_id WHERE false',
    'UPDATE portfolios SET starting_cash = starting_cash WHERE false',
    'UPDATE users SET email = email WHERE false',
    'ALTER TABLE fills DISABLE TRIGGER ALL',
    'DROP TRIGGER fills_append_only ON fills',
    'CREATE TABLE public.sneaky (id int)',
    'SELECT apply_app_grants()',
    'UPDATE schema_migrations SET checksum = checksum WHERE false',
    'INSERT INTO portfolios (user_id, mode, starting_cash) VALUES (gen_random_uuid(), ''LIVE'', 0)',
    -- 0012: signal registry, observations, outcomes and controls (history is never rewritten).
    'UPDATE signal_versions SET content = content WHERE false',
    'DELETE FROM signal_venue_actions WHERE false',
    'UPDATE signals SET proposition_id = proposition_id WHERE false',
    'DELETE FROM signals WHERE false',
    'UPDATE market_observations SET close = close WHERE false',
    'UPDATE forecasts SET probability_yes = probability_yes WHERE false',
    'UPDATE proposition_resolutions SET outcome = outcome WHERE false',
    'TRUNCATE paper_settlements',
    'DELETE FROM signal_paper_links WHERE false',
    'UPDATE alerts SET user_id = user_id WHERE false',
    'UPDATE system_controls SET key = key WHERE false',
    -- 0013: DELETE on jobs is granted for the retention purge only; the row guard is probed below.
    'TRUNCATE jobs',
    'UPDATE jobs SET kind = kind WHERE false',
    'UPDATE jobs SET payload = payload WHERE false',
    'UPDATE jobs SET dedupe_key = dedupe_key WHERE false',
    'UPDATE jobs SET correlation_id = correlation_id WHERE false',
    'UPDATE venue_listing_versions SET terms = terms WHERE false',
    'DELETE FROM venue_listing_versions WHERE false',
    'UPDATE feature_snapshots SET quality = quality WHERE false',
    'DELETE FROM feature_snapshots WHERE false',
    'UPDATE alert_suppressions SET reason = reason WHERE false',
    'UPDATE signal_evaluations SET strategy = strategy WHERE false',
    'DELETE FROM signal_evaluations WHERE false',
    'UPDATE scoring_runs SET methodology_version = methodology_version WHERE false',
    'UPDATE signals SET expires_at = expires_at WHERE false',
    'UPDATE alerts SET link_path = link_path WHERE false',
    'UPDATE forecasts SET data_class = data_class WHERE false',
    'DELETE FROM catalog_entity_state WHERE false',
    'DELETE FROM pipeline_checkpoints WHERE false',
    'DELETE FROM worker_heartbeats WHERE false',
    'DELETE FROM market_processing_state WHERE false',
    'DELETE FROM job_kind_stats WHERE false',
    -- 0014: shared queue limits (no deletion, no history rewrite)
    'DELETE FROM queue_limits WHERE false',
    'TRUNCATE queue_limits',
    'UPDATE queue_limits SET queue = queue WHERE false',
    'UPDATE queue_limit_events SET new_limit = new_limit WHERE false',
    'DELETE FROM queue_limit_events WHERE false',
    'INSERT INTO queue_limits (queue, max_running) VALUES (''q:neg'', -1)',
    'INSERT INTO queue_limits (queue, max_running) VALUES (''q:neg'', 5000)',
    -- 0015: forecasts, resolution events and settlement records are append-only; the forecast link on a
    -- report is immutable; resolutions are SYNTHETIC-only and probabilities must be exact and in range.
    'UPDATE user_forecasts SET probability_yes = probability_yes WHERE false',
    'DELETE FROM user_forecasts WHERE false',
    'TRUNCATE user_forecasts',
    'UPDATE market_resolution_events SET outcome_id = outcome_id WHERE false',
    'DELETE FROM market_resolution_events WHERE false',
    'TRUNCATE market_resolution_events',
    'UPDATE market_settlements SET payout_delta = payout_delta WHERE false',
    'DELETE FROM market_settlements WHERE false',
    'TRUNCATE market_settlements',
    'UPDATE trade_reports SET forecast_id = forecast_id WHERE false',
    'UPDATE positions SET report_id = report_id WHERE false',
    'INSERT INTO market_resolution_events (event_id, market_id, status, outcome_id, source, data_class, evidence_ref, dedupe_key, recorded_by, resolved_at) VALUES (gen_random_uuid(), ''neg'', ''VOID'', NULL, ''VENUE'', ''VENUE_API'', ''x'', ''neg-probe'', ''x'', now())',
    'INSERT INTO user_forecasts (id, user_id, idempotency_key, market_id, outcome_id, probability_yes, probability_no, forecast_type, source, model_id, model_version, request_hash, category, horizon_seconds, data_class, created_at, expires_at) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ''neg'', ''yes'', ''NaN'', 0, ''USER_ESTIMATE'', ''PAPER_ENTRY'', ''m'', ''1'', repeat(''a'', 64), ''x'', 1, ''SYNTHETIC'', now(), now() + interval ''1 hour'')',
    'INSERT INTO user_forecasts (id, user_id, idempotency_key, market_id, outcome_id, probability_yes, probability_no, forecast_type, source, model_id, model_version, request_hash, category, horizon_seconds, data_class, created_at, expires_at) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ''neg'', ''yes'', 0.3, 0.6, ''USER_ESTIMATE'', ''PAPER_ENTRY'', ''m'', ''1'', repeat(''a'', 64), ''x'', 1, ''SYNTHETIC'', now(), now() + interval ''1 hour'')',
    'SET ROLE ' || (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.trade_reports'::regclass)
  ];
BEGIN
  -- Every change that a table's own forbid_mutation() trigger rules out must already be refused by privilege,
  -- so a new append-only table is probed without an entry above.
  attempts := attempts || ARRAY(
    SELECT CASE op.name
             WHEN 'UPDATE' THEN format('UPDATE %I SET %2$I = %2$I WHERE false', c.relname,
               -- Not an identity column: PostgreSQL refuses that before it looks at the privilege.
               (SELECT attname FROM pg_attribute
                 WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped
                   AND attidentity = '' AND attgenerated = '' ORDER BY attnum LIMIT 1))
             WHEN 'DELETE' THEN format('DELETE FROM %I WHERE false', c.relname)
             ELSE format('TRUNCATE %I', c.relname) END
      FROM pg_class c
      CROSS JOIN (VALUES ('UPDATE', 16), ('DELETE', 8), ('TRUNCATE', 32)) op(name, bit)
     WHERE c.relnamespace = 'public'::regnamespace
       AND EXISTS (SELECT 1 FROM pg_trigger g
                    WHERE g.tgrelid = c.oid AND NOT g.tgisinternal
                      AND g.tgfoid = 'forbid_mutation'::regproc AND g.tgtype & op.bit > 0));
  IF NOT 'TRUNCATE fills' = ANY (attempts) THEN
    RAISE EXCEPTION 'append-only tables were not found: the probes would be incomplete';
  END IF;
  FOREACH stmt IN ARRAY attempts LOOP
    BEGIN
      EXECUTE stmt;
      INSERT INTO neg_results VALUES (stmt, 'FAIL', 'allowed');
    EXCEPTION WHEN OTHERS THEN
      -- Only a privilege refusal (42501) or a CHECK violation (23514) counts; any other error (typo,
      -- missing object) is reported as UNEXPECTED so a broken check cannot masquerade as a pass.
      INSERT INTO neg_results VALUES (
        stmt, CASE WHEN SQLSTATE IN ('42501', '23514') THEN 'PASS' ELSE 'UNEXPECTED' END, SQLSTATE);
    END;
  END LOOP;
END $$;

-- 0013 jobs retention guard: the runtime may DELETE only SUCCEEDED jobs past retention. Each probe inserts a
-- real row inside a rolled-back sub-transaction and must be refused by the row trigger (restrict_violation).
DO $$
DECLARE
  st text;
  jid bigint;
  code text;
BEGIN
  FOREACH st IN ARRAY ARRAY['QUEUED', 'RUNNING', 'DEAD', 'SUCCEEDED_RECENT'] LOOP
    BEGIN
      INSERT INTO jobs (kind, status, completed_at, dedupe_key)
        VALUES ('PURGE_JOBS', CASE WHEN st = 'SUCCEEDED_RECENT' THEN 'SUCCEEDED' ELSE st END,
                CASE WHEN st = 'SUCCEEDED_RECENT' THEN now() END, 'neg-probe-' || st)
        RETURNING id INTO jid;
      DELETE FROM jobs WHERE id = jid;
      -- Reaching here means the delete was allowed: abort the sub-transaction with a marker code.
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'probe delete allowed';
    EXCEPTION WHEN OTHERS THEN
      code := SQLSTATE; -- the sub-transaction (probe row included) is rolled back here
    END;
    INSERT INTO neg_results VALUES ('DELETE ' || st || ' job (row guard)',
      CASE WHEN code = '23001' THEN 'PASS' WHEN code = 'P0001' THEN 'FAIL' ELSE 'UNEXPECTED' END,
      CASE WHEN code = 'P0001' THEN 'allowed' ELSE code END);
  END LOOP;
END $$;

-- The 0014 alert browser-status guard needs real alert rows: it is probed in apps/api/test/alerts-browser.test.ts.

SELECT result, sqlstate, attempt FROM neg_results ORDER BY attempt;
SELECT CASE WHEN count(*) FILTER (WHERE result <> 'PASS') = 0 THEN 'OVERALL: PASS' ELSE 'OVERALL: FAIL' END AS summary,
       count(*) AS attempts FROM neg_results;
ROLLBACK;
