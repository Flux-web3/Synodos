-- SYNODOS database lockdown verification (read-only; one probe table is created and ROLLED BACK).
-- Run as the MIGRATION OWNER (the role that ran pnpm db:migrate):
--   psql "$OWNER_URL" -v runtime_role=synodos_app -X -q -f scripts/db/verify-lockdown.sql
-- Output: one row per check, result PASS | FAIL | WARN | INFO. Any FAIL blocks staging traffic.
-- Works on vanilla PostgreSQL 16 and on Supabase. Checks for anon/authenticated/service_role are skipped
-- (INFO) when those roles do not exist. See docs/ops/supabase-security-verification.md.
\set ON_ERROR_STOP on
\if :{?runtime_role}
\else
  \set runtime_role synodos_app
\endif

BEGIN;
CREATE TEMP TABLE lockdown_results (id text, result text, detail text) ON COMMIT DROP;
CREATE TEMP TABLE api_roles AS
  SELECT r AS role FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
  WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);

-- L1  Data API roles: no table/view/sequence privileges in public
INSERT INTO lockdown_results
SELECT 'L1 api roles: no relation privileges',
       CASE WHEN NOT EXISTS (SELECT 1 FROM api_roles) THEN 'INFO' WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       CASE WHEN NOT EXISTS (SELECT 1 FROM api_roles) THEN 'anon/authenticated/service_role absent (not Supabase)'
            ELSE coalesce(string_agg(role || ':' || relname || ':' || priv, ', '), 'none') END
FROM (
  SELECT a.role, c.relname, p.priv
  FROM api_roles a
  CROSS JOIN pg_class c
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(priv)
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND has_table_privilege(a.role, c.oid, p.priv)
  UNION ALL
  SELECT a.role, c.relname, 'USAGE'
  FROM api_roles a CROSS JOIN pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
    AND has_sequence_privilege(a.role, c.oid, 'USAGE')
) x;

-- L2  Data API roles: no USAGE/CREATE on schema public
INSERT INTO lockdown_results
SELECT 'L2 api roles: no schema access',
       CASE WHEN NOT EXISTS (SELECT 1 FROM api_roles) THEN 'INFO' WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(role || ':' || priv, ', '), 'none')
FROM api_roles a CROSS JOIN unnest(ARRAY['USAGE', 'CREATE']) p(priv)
WHERE has_schema_privilege(a.role, 'public', p.priv);

-- L3  Default privileges of the CURRENT (owner) role in public grant nothing to the Data API roles
INSERT INTO lockdown_results
SELECT 'L3 owner default privileges: none to api roles',
       CASE WHEN NOT EXISTS (SELECT 1 FROM api_roles) THEN 'INFO' WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(pg_get_userbyid(d.defaclrole) || ' ' || d.defaclobjtype::text || ' ' || acl::text, ', '), 'none')
FROM pg_default_acl d, unnest(d.defaclacl) acl
WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
  AND (d.defaclnamespace = 'public'::regnamespace OR d.defaclnamespace = 0)
  AND acl::text ~ '^(anon|authenticated|service_role)=';

-- L4  Default privileges held by OTHER roles (e.g. supabase_admin) — cannot be changed by the owner;
--     harmless only while SYNODOS never creates objects as those roles (verified by L5).
INSERT INTO lockdown_results
SELECT 'L4 other roles'' default privileges to api roles',
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'WARN' END,
       coalesce(string_agg(DISTINCT pg_get_userbyid(d.defaclrole), ', '), 'none')
FROM pg_default_acl d, unnest(d.defaclacl) acl
WHERE d.defaclrole <> (SELECT oid FROM pg_roles WHERE rolname = current_user)
  AND (d.defaclnamespace = 'public'::regnamespace OR d.defaclnamespace = 0)
  AND acl::text ~ '^(anon|authenticated|service_role)=';

-- L5  Every SYNODOS table in public is owned by the current (migration) role
INSERT INTO lockdown_results
SELECT 'L5 all public tables owned by migration owner',
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(relname || '→' || pg_get_userbyid(relowner), ', '), 'none')
FROM pg_class
WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'S', 'v')
  AND relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user);

-- L6  A table created NOW (as a future migration would) is not reachable by any Data API role
CREATE TABLE public.lockdown_probe (id int);
INSERT INTO lockdown_results
SELECT 'L6 new table not exposed to api roles',
       CASE WHEN NOT EXISTS (SELECT 1 FROM api_roles) THEN 'INFO' WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(role, ', '), 'none')
FROM api_roles a
WHERE has_table_privilege(a.role, 'public.lockdown_probe', 'SELECT')
   OR has_table_privilege(a.role, 'public.lockdown_probe', 'INSERT');

-- R1  Runtime role attributes
INSERT INTO lockdown_results
SELECT 'R1 runtime role: login, not superuser/createrole/createdb/bypassrls',
       CASE WHEN r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls)
            THEN 'PASS' ELSE 'FAIL' END,
       format('login=%s super=%s createrole=%s createdb=%s bypassrls=%s',
              r.rolcanlogin, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls)
FROM pg_roles r WHERE r.rolname = :'runtime_role';

-- R2  Runtime role is not, and does not inherit, the owner (owner/runtime separation)
INSERT INTO lockdown_results
SELECT 'R2 runtime role separate from owner',
       CASE WHEN :'runtime_role' <> current_user
             AND NOT pg_has_role(:'runtime_role', current_user, 'MEMBER') THEN 'PASS' ELSE 'FAIL' END,
       format('owner=%s runtime=%s', current_user, :'runtime_role');

-- R3  Runtime role cannot create objects in public
INSERT INTO lockdown_results
SELECT 'R3 runtime role: no CREATE on public',
       CASE WHEN has_schema_privilege(:'runtime_role', 'public', 'CREATE') THEN 'FAIL' ELSE 'PASS' END, '';

-- R4  Runtime role holds no DELETE or TRUNCATE on any table. Single documented exception (0013): DELETE on
--     the operational `jobs` queue for the retention purge, valid ONLY while the row-level guard trigger
--     (SUCCEEDED and past retention) and the no-truncate trigger are present and enabled. Audit tables never.
INSERT INTO lockdown_results
SELECT 'R4 runtime role: no DELETE/TRUNCATE anywhere (jobs purge guarded)',
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(relname || ':' || priv, ', '), 'none')
FROM pg_class c CROSS JOIN unnest(ARRAY['DELETE', 'TRUNCATE']) p(priv)
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  AND has_table_privilege(:'runtime_role', c.oid, p.priv)
  AND NOT (c.relname = 'jobs' AND p.priv = 'DELETE'
           AND (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND t.tgenabled = 'O'
                  AND t.tgname IN ('jobs_delete_guard', 'jobs_no_truncate')) = 2);

-- R5  Runtime UPDATE is limited to the documented column allowlist (migration 0008)
WITH allowed(t, col) AS (
  VALUES ('users', 'display_name'), ('users', 'password_hash'), ('users', 'password_changed_at'),
         ('users', 'updated_at'), ('sessions', 'last_seen_at'), ('sessions', 'idle_expires_at'),
         ('sessions', 'revoked_at'), ('sessions', 'revoked_reason'), ('password_reset_tokens', 'used_at'),
         ('user_settings', 'timezone'), ('user_settings', 'default_time_in_force'),
         ('user_settings', 'email_notifications'), ('user_settings', 'updated_at'),
         ('research_runs', 'status'), ('research_runs', 'completed_at'), ('trade_reports', 'status'),
         ('trade_reports', 'closed_at'), ('orders', 'status'), ('orders', 'updated_at'),
         ('orders', 'filled_quantity'), ('orders', 'average_fill_price'), ('orders', 'cancel_reason'),
         ('orders', 'reserved_amount'), ('positions', 'quantity'), ('positions', 'cost_basis'),
         ('positions', 'realized_pnl'), ('positions', 'fees_paid'), ('positions', 'status'),
         ('positions', 'closed_at'), ('positions', 'updated_at'), ('portfolios', 'created_at'),
         ('rate_limit_slots', 'bucket_key'), ('rate_limit_slots', 'hits'),
         ('rate_limit_slots', 'window_ends_at'),
         -- 0012
         ('signals', 'state'), ('signals', 'current_version'), ('signals', 'state_changed_at'),
         ('signals', 'updated_at'), ('watchlist_items', 'active'), ('watchlist_items', 'updated_at'),
         ('alert_preferences', 'enabled'), ('alert_preferences', 'entry_triggered'),
         ('alert_preferences', 'exit_triggered'), ('alert_preferences', 'invalidated'),
         ('alert_preferences', 'expired'), ('alert_preferences', 'browser_permission'),
         ('alert_preferences', 'updated_at'), ('alerts', 'read_at'), ('jobs', 'status'),
         ('jobs', 'attempts'), ('jobs', 'run_after'), ('jobs', 'locked_until'), ('jobs', 'locked_by'),
         ('jobs', 'last_error_category'), ('jobs', 'last_error'), ('jobs', 'updated_at'),
         ('jobs', 'completed_at'), ('system_controls', 'engaged'), ('system_controls', 'reason'),
         ('system_controls', 'updated_at'),
         -- 0013: lease protocol, worker/queue state and checkpoints (operational, not audit records)
         ('jobs', 'lease_token'), ('jobs', 'heartbeat_at'), ('jobs', 'started_at'), ('jobs', 'priority'),
         ('jobs', 'last_duration_ms'), ('jobs', 'total_duration_ms'), ('jobs', 'defer_count'),
         ('jobs', 'requeue_count'), ('jobs', 'error_class'),
         ('alerts', 'browser_status'), ('alerts', 'browser_updated_at'),
         ('alert_preferences', 'quiet_start_minute'), ('alert_preferences', 'quiet_end_minute'),
         ('scoring_runs', 'finished_at'), ('scoring_runs', 'evaluated'), ('scoring_runs', 'skipped'),
         ('scoring_runs', 'state'),
         ('job_kind_stats', 'runs'), ('job_kind_stats', 'failures'), ('job_kind_stats', 'total_ms'),
         ('job_kind_stats', 'max_ms'), ('job_kind_stats', 'updated_at'),
         ('worker_heartbeats', 'last_seen_at'), ('worker_heartbeats', 'state'), ('worker_heartbeats', 'in_flight'),
         ('worker_heartbeats', 'processed'), ('worker_heartbeats', 'failed'), ('worker_heartbeats', 'stopped_at'),
         ('catalog_entity_state', 'current_version'), ('catalog_entity_state', 'status'),
         ('catalog_entity_state', 'last_seen_at'), ('catalog_entity_state', 'seen_in_run'),
         ('catalog_entity_state', 'last_error_category'), ('catalog_entity_state', 'last_error'),
         ('catalog_entity_state', 'updated_at'),
         ('pipeline_checkpoints', 'run_id'), ('pipeline_checkpoints', 'cursor'), ('pipeline_checkpoints', 'batch'),
         ('pipeline_checkpoints', 'completed'), ('pipeline_checkpoints', 'failed'), ('pipeline_checkpoints', 'state'),
         ('pipeline_checkpoints', 'last_success_at'), ('pipeline_checkpoints', 'last_error_category'),
         ('pipeline_checkpoints', 'details'), ('pipeline_checkpoints', 'updated_at'),
         ('market_processing_state', 'last_bucket'), ('market_processing_state', 'last_status'),
         ('market_processing_state', 'consecutive_failures'), ('market_processing_state', 'last_error_category'),
         ('market_processing_state', 'last_success_at'), ('market_processing_state', 'updated_at'),
         -- 0014: shared per-queue running limits (changed only through the audited admin:jobs set-limit)
         ('queue_limits', 'max_running'), ('queue_limits', 'updated_at')),
reference(t) AS (VALUES ('venues'), ('markets'), ('underlying_assets'), ('instruments')),
granted AS (
  SELECT c.relname AS t, a.attname AS col
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> 'lockdown_probe'
    AND has_column_privilege(:'runtime_role', c.oid, a.attnum, 'UPDATE'))
INSERT INTO lockdown_results
SELECT 'R5 runtime UPDATE only on allowlisted columns',
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(t || '.' || col, ', '), 'none')
FROM granted g
WHERE NOT EXISTS (SELECT 1 FROM allowed x WHERE x.t = g.t AND x.col = g.col)
  AND NOT EXISTS (SELECT 1 FROM reference r WHERE r.t = g.t);

-- R6  Runtime role cannot update append-only tables at all
INSERT INTO lockdown_results
SELECT 'R6 runtime role: no UPDATE on append-only tables',
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(t, ', '), 'none')
FROM unnest(ARRAY['audit_events', 'trade_decisions', 'trade_report_versions', 'trade_report_events',
                  'order_events', 'fills', 'ledger_entries', 'risk_policies', 'market_snapshots',
                  'evidence_items', 'trade_report_exports',
                  -- 0013
                  'venue_listing_versions', 'feature_snapshots', 'alert_suppressions', 'signal_evaluations',
                  -- 0014
                  'queue_limit_events',
                  -- 0015
                  'user_forecasts', 'market_resolution_events', 'market_settlements']
            -- Every table whose own trigger forbids UPDATE, so a new append-only table needs no entry here.
            -- Except portfolios: a row lock needs an UPDATE right on some column. R5 limits it to created_at.
            || ARRAY(SELECT c.relname::text
                       FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
                      WHERE c.relnamespace = 'public'::regnamespace AND NOT g.tgisinternal
                        AND g.tgfoid = 'forbid_mutation'::regproc AND g.tgtype & 16 > 0
                        AND c.relname <> 'portfolios')) t
WHERE to_regclass('public.' || t) IS NOT NULL
  AND (has_any_column_privilege(:'runtime_role', ('public.' || t)::regclass, 'UPDATE')
       OR has_table_privilege(:'runtime_role', ('public.' || t)::regclass, 'UPDATE'));

-- R7  Runtime role cannot execute administrative (non-trigger) functions such as apply_app_grants()
INSERT INTO lockdown_results
SELECT 'R7 runtime role: no EXECUTE on administrative functions',
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
       coalesce(string_agg(p.oid::regprocedure::text, ', '), 'none')
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prorettype <> 'trigger'::regtype
  AND has_function_privilege(:'runtime_role', p.oid, 'EXECUTE');

-- I1  Integrity triggers present and ENABLED (cannot be bypassed by the runtime role, see R2/R3)
INSERT INTO lockdown_results
SELECT 'I1 integrity triggers enabled',
       CASE WHEN count(*) FILTER (WHERE tgenabled <> 'O') = 0 AND count(*) >= 20 THEN 'PASS' ELSE 'FAIL' END,
       format('%s guard triggers, %s not enabled', count(*), count(*) FILTER (WHERE tgenabled <> 'O'))
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
  AND (t.tgname LIKE '%append_only%' OR t.tgname LIKE '%truncate%' OR t.tgname LIKE '%guard%'
       OR t.tgname = 'portfolios_immutable');

-- I2  PAPER-only constraints present
INSERT INTO lockdown_results
SELECT 'I2 PAPER-only CHECK constraints present',
       CASE WHEN count(*) >= 3 THEN 'PASS' ELSE 'FAIL' END,
       string_agg(conrelid::regclass::text, ', ')
FROM pg_constraint WHERE contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%mode%''PAPER''%';

-- I3  Migration history complete (compare with apps/api/migrations)
INSERT INTO lockdown_results
SELECT 'I3 migrations applied', 'INFO', count(*)::text || ' applied; latest ' || max(name)
FROM schema_migrations;

-- I4  This session is encrypted (informational; enforce verify-full in the application)
INSERT INTO lockdown_results
SELECT 'I4 current connection TLS', CASE WHEN ssl THEN 'PASS' ELSE 'WARN' END,
       coalesce(version, 'no TLS') FROM pg_stat_ssl WHERE pid = pg_backend_pid();

-- I5  RLS status (informational: SYNODOS relies on grants; with L1/L2 PASS the Data API has no access)
INSERT INTO lockdown_results
SELECT 'I5 tables without RLS', 'INFO', count(*)::text || ' of ' ||
       (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r')::text
FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity;

SELECT result, id, detail FROM lockdown_results ORDER BY id;
SELECT CASE WHEN count(*) FILTER (WHERE result = 'FAIL') = 0 THEN 'OVERALL: PASS' ELSE 'OVERALL: FAIL' END AS summary,
       count(*) FILTER (WHERE result = 'FAIL') AS failures, count(*) FILTER (WHERE result = 'WARN') AS warnings
FROM lockdown_results;
ROLLBACK; -- removes the probe table; nothing is changed
