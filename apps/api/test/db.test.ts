import { cp, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, migrationStatus, resolveMigrationsDir } from '../src/db/migrate';
import { runtimePrivilegeProblems } from '../src/db/startupChecks';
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
  it('the owner-only check reports an over-privileged connection', async () => {
    const admin = adminPool();
    try {
      const problems = await runtimePrivilegeProblems(admin);
      expect(problems.join(' ')).toMatch(/owns the schema/);
    } finally {
      await admin.end();
    }
  });
});
