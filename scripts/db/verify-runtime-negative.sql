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
    'DELETE FROM jobs WHERE false',
    'SET ROLE ' || (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.trade_reports'::regclass)
  ];
BEGIN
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

SELECT result, sqlstate, attempt FROM neg_results ORDER BY attempt;
SELECT CASE WHEN count(*) FILTER (WHERE result <> 'PASS') = 0 THEN 'OVERALL: PASS' ELSE 'OVERALL: FAIL' END AS summary,
       count(*) AS attempts FROM neg_results;
ROLLBACK;
