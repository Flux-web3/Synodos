import { cp, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, migrationStatus, resolveMigrationsDir } from '../src/db/migrate';
import { runtimePrivilegeProblems } from '../src/db/startupChecks';
import { OWNER_MEMBER_LOCAL_PASSWORD } from '../scripts/ensure-app-role';
import { createPool } from '../src/db/pool';
import { TEST_ADMIN_DATABASE_URL, testConfig } from './env';
import {
  adminPool,
  count,
  exitRequest,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

let t: TestContext;
let reportId: string;
beforeAll(async () => {
  t = await makeApp();
  const { client } = await registeredClient(t.app);
  const res = await client.post('/paper/entries', probabilityEntry());
  expect(res.statusCode).toBe(201);
  reportId = res.json().reportId;
});
afterAll(() => t.close());

describe('migrations', () => {
  it('are idempotent (owner credential)', async () => {
    const admin = adminPool();
    try {
      const r = await migrate(admin, resolveMigrationsDir());
      expect(r.applied).toEqual([]);
      expect(r.alreadyApplied).toEqual(
        (await readdir(resolveMigrationsDir())).filter((f) => f.endsWith('.sql')).sort(),
      );
    } finally {
      await admin.end();
    }
  });
  it('report in sync to the runtime role (read-only status)', async () => {
    expect(await migrationStatus(t.db, resolveMigrationsDir())).toEqual({
      upToDate: true,
      pending: [],
      modified: [],
      unknownApplied: [],
    });
  });
  it('have one number each', async () => {
    // The runner tells files apart by their full name: two files with one number would both be applied.
    const numbers = (await readdir(resolveMigrationsDir()))
      .filter((f) => f.endsWith('.sql'))
      .map((f) => /^(\d{4})_[a-z0-9_]+\.sql$/.exec(f)?.[1]);
    expect(numbers).not.toContain(undefined);
    expect(new Set(numbers).size).toBe(numbers.length);
  });
  it('refuse to run when an applied migration was edited', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'synodos-mig-'));
    await cp(resolveMigrationsDir(), dir, { recursive: true });
    const f = join(dir, '0002_identity.sql');
    await writeFile(f, (await readFile(f, 'utf8')) + '\n-- tampered\n');
    const admin = adminPool();
    try {
      await expect(migrate(admin, dir)).rejects.toThrow(/checksum mismatch/);
    } finally {
      await admin.end();
    }
    // Readiness sees the same divergence, so such a deployment is never reported healthy.
    expect((await migrationStatus(t.db, dir)).modified).toEqual(['0002_identity.sql']);
  });
  it('the runtime role cannot run migrations at all', async () => {
    await expect(migrate(t.db, resolveMigrationsDir())).rejects.toThrow(/permission denied/);
  });
});

describe('database-level invariants', () => {
  const rejects = (sql: string, params: unknown[] = []) =>
    expect(t.db.query(sql, params)).rejects.toThrow();

  it('append-only tables reject UPDATE, DELETE and TRUNCATE', async () => {
    await rejects(`UPDATE fills SET price = 0.99 WHERE report_id = $1`, [reportId]);
    await rejects(`DELETE FROM ledger_entries`);
    await rejects(`UPDATE trade_report_versions SET snapshot = '{}'::jsonb WHERE report_id = $1`, [
      reportId,
    ]);
    await rejects(`DELETE FROM trade_report_events WHERE report_id = $1`, [reportId]);
    await rejects(`UPDATE audit_events SET action = 'x'`);
    await rejects(`TRUNCATE fills CASCADE`);
    await rejects(`TRUNCATE trade_report_versions CASCADE`);
    expect(
      await count(t.db, 'SELECT COUNT(*) AS n FROM fills WHERE report_id = $1', [reportId]),
    ).toBeGreaterThan(0);
  });

  it('trade report identity and frozen hash cannot change; reports cannot be deleted', async () => {
    await rejects(`UPDATE trade_reports SET snapshot_hash = repeat('0', 64) WHERE id = $1`, [
      reportId,
    ]);
    await rejects(
      `UPDATE trade_reports SET market_id = 'mock-scb-rate-cut-mar-2027' WHERE id = $1`,
      [reportId],
    );
    await rejects(`DELETE FROM trade_reports WHERE id = $1`, [reportId]);
  });

  it('LIVE mode cannot be stored anywhere', async () => {
    await rejects(`UPDATE portfolios SET mode = 'LIVE'`);
    await rejects(`UPDATE orders SET mode = 'LIVE' WHERE report_id = $1`, [reportId]);
    await rejects(`UPDATE venues SET execution_eligible = true`);
  });

  it('an order cannot exist without a Trade Decision Report', async () => {
    await rejects(
      `INSERT INTO orders (user_id, portfolio_id, report_id, decision_id, idempotency_key, mode, purpose, market_id, outcome_id, side, order_type,
         time_in_force, limit_price, quantity, status, capability_profile_id, capability_version, fee_schedule_id, fee_schedule_version)
       SELECT user_id, portfolio_id, NULL, decision_id, gen_random_uuid(), 'PAPER', 'ENTRY', market_id, outcome_id, 'BUY', 'LIMIT', 'IOC', 0.5, 1,
              'CREATED', 'x', '1', 'x', '1' FROM orders LIMIT 1`,
    );
  });

  it('a closed report cannot be reopened', async () => {
    const { client } = await registeredClient(t.app);
    const entry = await client.post('/paper/entries', probabilityEntry());
    const id = entry.json().reportId;
    const exit = await client.post(`/paper/reports/${id}/exit`, exitRequest());
    expect(exit.json().reportStatus).toBe('CLOSED');
    await rejects(`UPDATE trade_reports SET status = 'OPEN' WHERE id = $1`, [id]);
  });
});

describe('least-privilege runtime role (migration 0007)', () => {
  const denied = (sql: string, params: unknown[] = []) =>
    expect(t.db.query(sql, params)).rejects.toThrow(/permission denied|must be owner/);

  it('the runtime connection is not an owner, superuser or BYPASSRLS role', async () => {
    const { rows } = await t.db.query(`SELECT current_user AS u`);
    expect(rows[0].u).toBe('synodos_app');
    expect(await runtimePrivilegeProblems(t.db)).toEqual([]);
  });
  it('cannot disable or drop append-only triggers', async () => {
    await denied('ALTER TABLE fills DISABLE TRIGGER fills_append_only');
    await denied('ALTER TABLE trade_report_versions DISABLE TRIGGER ALL');
    await denied('DROP TRIGGER ledger_entries_append_only ON ledger_entries');
    await denied('DROP FUNCTION forbid_mutation() CASCADE');
  });
  it('holds no DELETE or TRUNCATE privilege on any history table', async () => {
    for (const table of [
      'fills',
      'ledger_entries',
      'audit_events',
      'trade_report_versions',
      'trade_report_events',
      'trade_decisions',
      'order_events',
      'trade_reports',
      'orders',
      'users',
    ]) {
      await denied(`DELETE FROM ${table} WHERE false`);
      await denied(`TRUNCATE ${table} CASCADE`);
    }
    await denied(`UPDATE trade_report_versions SET schema_version = 'x' WHERE false`);
    await denied(`UPDATE fills SET price = 0.5 WHERE false`);
  });
  it('cannot create objects, change grants or rewrite migration history', async () => {
    await denied('CREATE TABLE sneaky (id int)');
    await denied(`UPDATE schema_migrations SET checksum = 'x'`);
    await denied('SELECT apply_app_grants()');
  });
  it('apply_app_grants() re-locks itself after a privilege-less restore (migration 0010)', async () => {
    const admin = adminPool();
    try {
      // What pg_restore --no-privileges leaves behind: PostgreSQL's default EXECUTE for PUBLIC.
      await admin.query('GRANT EXECUTE ON FUNCTION apply_app_grants() TO PUBLIC');
      const canRun = async () =>
        (
          await admin.query<{ ok: boolean }>(
            `SELECT has_function_privilege('synodos_app', 'apply_app_grants()', 'EXECUTE') AS ok`,
          )
        ).rows[0]!.ok;
      expect(await canRun()).toBe(true);
      await admin.query('SELECT apply_app_grants()'); // the restore script's post-restore step
      expect(await canRun()).toBe(false);
    } finally {
      await admin.query('REVOKE ALL ON FUNCTION apply_app_grants() FROM PUBLIC');
      await admin.end();
    }
    await denied('SELECT apply_app_grants()');
  });
  it('the owner-only check reports an over-privileged connection', async () => {
    const admin = adminPool();
    try {
      const problems = await runtimePrivilegeProblems(admin);
      expect(problems.join(' ')).toMatch(/owns, or is a member of the owner of, the schema/);
    } finally {
      await admin.end();
    }
  });
});

describe('column privileges, lifecycle guards and Data API lockdown (migration 0008)', () => {
  const denied = (sql: string, params: unknown[] = []) =>
    expect(t.db.query(sql, params)).rejects.toThrow(/permission denied/);
  const guarded = (q: Promise<unknown>, msg: RegExp) => expect(q).rejects.toThrow(msg);

  it('the runtime role cannot rewrite order terms, position ownership or portfolios', async () => {
    await denied(`UPDATE orders SET quantity = 1 WHERE report_id = $1`, [reportId]);
    await denied(`UPDATE orders SET limit_price = 0.01 WHERE report_id = $1`, [reportId]);
    await denied(`UPDATE orders SET side = 'SELL' WHERE report_id = $1`, [reportId]);
    await denied(`UPDATE orders SET user_id = user_id WHERE report_id = $1`, [reportId]);
    await denied(`UPDATE positions SET user_id = user_id WHERE report_id = $1`, [reportId]);
    await denied(`UPDATE positions SET report_id = report_id WHERE report_id = $1`, [reportId]);
    await denied(`UPDATE portfolios SET starting_cash = 1000000`);
    await denied(`UPDATE portfolios SET user_id = user_id`);
    await denied(`UPDATE users SET email = 'x@example.com' WHERE false`);
    await denied(`UPDATE users SET status = 'ACTIVE' WHERE false`);
    await denied(`UPDATE trade_reports SET engine = engine WHERE id = $1`, [reportId]);
    await denied(`UPDATE sessions SET token_hash = token_hash WHERE false`);
  });

  it('lifecycle guards bind every role, including the owner', async () => {
    const admin = adminPool();
    try {
      const { rows } = await admin.query<{ id: string; status: string }>(
        `SELECT id, status FROM orders WHERE report_id = $1 AND purpose = 'ENTRY'`,
        [reportId],
      );
      const order = rows[0]!;
      expect(['FILLED', 'CANCELLED']).toContain(order.status); // IOC entries end terminal
      await guarded(
        admin.query(`UPDATE orders SET status = 'AUTHORIZED' WHERE id = $1`, [order.id]),
        /terminal order status cannot change/,
      );
      await guarded(
        admin.query(`UPDATE orders SET quantity = quantity + 1 WHERE id = $1`, [order.id]),
        /order identity and terms are immutable/,
      );
      await guarded(
        admin.query(`UPDATE orders SET filled_quantity = 0 WHERE id = $1 AND filled_quantity > 0`, [
          order.id,
        ]),
        /filled quantity cannot decrease/,
      );
      await guarded(
        admin.query(`DELETE FROM orders WHERE id = $1`, [order.id]),
        /cannot be deleted/,
      );
      await guarded(
        admin.query(`UPDATE positions SET user_id = gen_random_uuid() WHERE report_id = $1`, [
          reportId,
        ]),
        /position identity is immutable/,
      );
      await guarded(admin.query(`UPDATE portfolios SET starting_cash = 1`), /append-only/);
    } finally {
      await admin.end();
    }
  });

  it('a closed position is final for every role', async () => {
    const { client } = await registeredClient(t.app);
    const id = (await client.post('/paper/entries', probabilityEntry())).json().reportId;
    expect(
      (await client.post(`/paper/reports/${id}/exit`, exitRequest())).json().reportStatus,
    ).toBe('CLOSED');
    const admin = adminPool();
    try {
      await guarded(
        admin.query(`UPDATE positions SET status = 'OPEN', quantity = 1 WHERE report_id = $1`, [
          id,
        ]),
        /closed positions are final/,
      );
    } finally {
      await admin.end();
    }
  });

  it('a role that inherits the owner is rejected by the runtime privilege check', async () => {
    // synodos_owner_member is a LOGIN role that is a member of the schema owner (test clusters only).
    const url = new URL(TEST_ADMIN_DATABASE_URL);
    url.username = 'synodos_owner_member';
    url.password = OWNER_MEMBER_LOCAL_PASSWORD;
    const member = createPool(testConfig({ DATABASE_URL: url.toString() }));
    try {
      const problems = await runtimePrivilegeProblems(member);
      expect(problems.join(' ')).toMatch(/member of the owner/);
    } finally {
      await member.end();
    }
  });

  it('Supabase Data API roles have no access, now or on tables created later', async () => {
    const admin = adminPool();
    const roles = ['anon', 'authenticated', 'service_role'];
    const exposure = async () =>
      (
        await admin.query<{ role: string; object: string }>(
          `SELECT r.role, c.relname AS object
             FROM unnest($1::text[]) AS r(role)
             JOIN pg_class c ON c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'S')
            WHERE has_table_privilege(r.role, c.oid, 'SELECT')
               OR (c.relkind <> 'S' AND (has_table_privilege(r.role, c.oid, 'INSERT')
                   OR has_table_privilege(r.role, c.oid, 'UPDATE') OR has_table_privilege(r.role, c.oid, 'DELETE')))
            UNION ALL
           SELECT r.role, 'schema public' FROM unnest($1::text[]) AS r(role)
            WHERE has_schema_privilege(r.role, 'public', 'USAGE')`,
          [roles],
        )
      ).rows;
    try {
      expect(await exposure()).toEqual([]);
      // Emulate Supabase: default privileges re-grant the Data API roles on every new table.
      await admin.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role`,
      );
      await admin.query(`GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role`);
      await admin.query(`GRANT SELECT ON fills TO anon`);
      await admin.query(`CREATE TABLE lockdown_probe_a (id int)`);
      expect((await exposure()).length).toBeGreaterThan(0);
      await admin.query(`SELECT apply_app_grants()`); // what every migration run does
      expect(await exposure()).toEqual([]);
      await admin.query(`CREATE TABLE lockdown_probe_b (id int)`); // created after the lockdown
      expect(await exposure()).toEqual([]);
      const { rows } = await admin.query(
        `SELECT 1 FROM pg_default_acl d, unnest(d.defaclacl) a
          WHERE d.defaclnamespace = 'public'::regnamespace
            AND a::text ~ '^(anon|authenticated|service_role)='`,
      );
      expect(rows).toEqual([]);
    } finally {
      await admin.query('DROP TABLE IF EXISTS lockdown_probe_a, lockdown_probe_b');
      await admin.end();
    }
  });
});
