import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveMigrationsDir } from '../src/db/migrate';
import { createPool, type Db } from '../src/db/pool';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';

/**
 * The intended access of the runtime role to every relation, written down independently of the migration
 * that grants it. A new table fails here until somebody decides what the application may do with it.
 * This file is the same on both branches that redefine the grants (0029, 0030), and after merging them.
 */
const words = (s: string) => s.trim().split(/\s+/);

/** Read and add; never changed. */
const APPEND_ONLY = words(`
  audit_events capability_profiles contract_matches data_source_policies evidence_items feature_snapshots
  fee_schedules fills forecasts ledger_entries market_observations market_resolution_events market_settlements
  market_snapshots order_events paper_settlements proposition_resolutions propositions queue_limit_events
  risk_policies signal_evaluations signal_paper_links signal_state_events signal_venue_actions signal_versions
  strategies strategy_versions alert_suppressions trade_decisions trade_report_events trade_report_exports
  trade_report_versions user_forecasts venue_data_rights_policies venue_listing_versions venue_listings`);
/** Reference caches, refreshed by upsert. */
const REFERENCE = words('instruments markets underlying_assets venues');
/** Read and add; only these columns are ever changed. */
const UPDATABLE: Record<string, string> = {
  alert_preferences:
    'browser_permission enabled entry_triggered exit_triggered expired invalidated quiet_end_minute quiet_start_minute updated_at',
  alerts: 'browser_status browser_updated_at read_at',
  catalog_entity_state:
    'current_version last_error last_error_category last_seen_at seen_in_run status updated_at',
  job_kind_stats: 'failures max_ms runs total_ms updated_at',
  jobs: 'attempts completed_at defer_count error_class heartbeat_at last_duration_ms last_error last_error_category lease_token locked_by locked_until priority requeue_count run_after started_at status total_duration_ms updated_at',
  market_processing_state:
    'consecutive_failures last_bucket last_error_category last_status last_success_at updated_at',
  orders: 'average_fill_price cancel_reason filled_quantity reserved_amount status updated_at',
  password_reset_tokens: 'used_at',
  pipeline_checkpoints:
    'batch completed cursor details failed last_error_category last_success_at run_id state updated_at',
  portfolios: 'created_at',
  positions: 'closed_at cost_basis fees_paid quantity realized_pnl status updated_at',
  queue_limits: 'max_running updated_at',
  rate_limit_slots: 'bucket_key hits window_ends_at',
  research_runs: 'completed_at status',
  scoring_runs: 'evaluated finished_at skipped state',
  sessions: 'idle_expires_at last_seen_at revoked_at revoked_reason',
  signals: 'current_version state state_changed_at updated_at',
  system_controls: 'engaged reason updated_at',
  trade_reports: 'closed_at status',
  user_settings: 'default_time_in_force email_notifications timezone updated_at',
  users: 'display_name password_changed_at password_hash updated_at',
  watchlist_items: 'active updated_at',
  worker_heartbeats: 'failed in_flight last_seen_at processed state stopped_at',
};
/** Relations of the two branches: all of a group, or none of it. */
const GROUPS = {
  shared_exit_bids: {
    read: words('taken_asks taken_bids'),
    append: words('entry_ask_allocations exit_bid_allocations'),
  },
  crypto_fundamental_event_foundation: {
    read: words(`
      intel_asset_alias_retirements intel_asset_aliases intel_asset_instrument_crosswalk
      intel_asset_instrument_crosswalk_retirements intel_assets intel_content_sources intel_source_rights`),
    append: words(`
      intel_event_asset_link_evidence intel_event_asset_links intel_event_observations intel_event_study_results
      intel_event_study_runs intel_event_versions intel_events intel_forecast_research_runs
      intel_forecast_research_target_metrics intel_source_observations intel_vie_surge_attributions`),
  },
};

const dir = resolveMigrationsDir();
const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
const intended = (): Record<string, string> => {
  const out: Record<string, string> = { schema_migrations: 'SELECT' };
  for (const t of APPEND_ONLY) out[t] = 'SELECT INSERT';
  for (const t of REFERENCE) out[t] = 'SELECT INSERT UPDATE';
  for (const [t, cols] of Object.entries(UPDATABLE)) out[t] = `SELECT INSERT UPDATE(${cols})`;
  out.jobs = out.jobs!.replace('INSERT ', 'INSERT DELETE '); // finished jobs past retention; row guard
  for (const [migration, g] of Object.entries(GROUPS)) {
    if (!files.some((f) => f.endsWith(`_${migration}.sql`))) continue;
    for (const t of g.read) out[t] = 'SELECT';
    for (const t of g.append) out[t] = 'SELECT INSERT';
  }
  return out;
};

let admin: Db;
beforeAll(() => {
  admin = createPool(testConfig({ DATABASE_URL: TEST_ADMIN_DATABASE_URL }));
});
afterAll(() => admin.end());

describe('runtime grants', () => {
  it('every table and view has exactly the access intended for it', async () => {
    const { rows } = await admin.query<{ t: string; access: string }>(
      `SELECT c.relname AS t, concat_ws(' ',
          (SELECT string_agg(p, ' ' ORDER BY n) FROM unnest(ARRAY['SELECT','INSERT','DELETE','TRUNCATE','REFERENCES','TRIGGER','UPDATE'])
             WITH ORDINALITY x(p, n) WHERE has_table_privilege('synodos_app', c.oid, p)),
          CASE WHEN NOT has_table_privilege('synodos_app', c.oid, 'UPDATE') THEN
            (SELECT 'UPDATE(' || string_agg(attname::text, ' ' ORDER BY attname::text COLLATE "C") || ')' FROM pg_attribute a
              WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                AND has_column_privilege('synodos_app', c.oid, a.attnum, 'UPDATE')) END) AS access
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        ORDER BY 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.t, r.access]))).toEqual(intended());
  });

  it('nobody but the owner and the runtime role has any access', async () => {
    const { rows } = await admin.query(
      `WITH acl AS (
         SELECT relname::text AS what, relowner AS owner, relacl AS acl FROM pg_class
          WHERE relnamespace = 'public'::regnamespace
         UNION ALL
         SELECT c.relname || '.' || attname, c.relowner, attacl FROM pg_attribute a JOIN pg_class c ON c.oid = attrelid
          WHERE c.relnamespace = 'public'::regnamespace
         UNION ALL
         SELECT 'apply_app_grants()', proowner, coalesce(proacl, acldefault('f', proowner)) FROM pg_proc
          WHERE proname = 'apply_app_grants')
       SELECT what, coalesce(r.rolname, 'PUBLIC') AS role, x.privilege_type
         FROM acl, aclexplode(acl.acl) x LEFT JOIN pg_roles r ON r.oid = x.grantee
        WHERE x.grantee <> acl.owner AND (r.rolname IS DISTINCT FROM 'synodos_app' OR what = 'apply_app_grants()')`,
    );
    expect(rows).toEqual([]);
  });

  // The release checks themselves. They find append-only tables on their own, so a new one can break them.
  it.each([
    ['verify-lockdown.sql', TEST_ADMIN_DATABASE_URL],
    ['verify-runtime-negative.sql', TEST_DATABASE_URL],
  ])('scripts/db/%s passes on this schema', (script, url) => {
    const out = execFileSync(
      'psql',
      [
        url,
        '-X',
        '-q',
        '-v',
        'runtime_role=synodos_app',
        '-f',
        join(dir, '../../../scripts/db', script),
      ],
      { encoding: 'utf8' },
    );
    // Its two warnings are about the server, not the schema: no TLS (as in CI), and the provider's own roles.
    expect(out.split('\n').filter((l) => /^ *(FAIL|UNEXPECTED) /.test(l))).toEqual([]);
    expect(out).toContain('OVERALL: PASS');
  });

  it('0029 and 0030 end with the same function, the one checked here', () => {
    const own = files.filter((f) => /^00(29|30)_runtime_grants_/.test(f));
    expect(own.length).toBeGreaterThan(0);
    for (const f of own) {
      const sql = readFileSync(join(dir, f), 'utf8');
      const fn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION apply_app_grants'));
      expect(createHash('sha256').update(fn).digest('hex'), f).toBe(
        'a78d3d87579437e28d555ab1e70b217f967dec18f2e7472b5be2da8901543c36',
      );
    }
  });
});
