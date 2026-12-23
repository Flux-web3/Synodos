import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYNTHETIC_SOURCE_POLICIES } from '@synodos/venues';
import { withTransaction } from '../src/db/pool';
import { deliverAlert } from '../src/intel/alerts';
import { recordSourcePolicy } from '../src/intel/currentRights';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl } from './env';
import { count, makeApp, registeredClient, type TestContext } from './helpers';

/**
 * Build 4 Workstream C — server side of the browser alert channel. The client sends the permission it read
 * immediately before displaying; the server re-checks everything at that moment and lets exactly one
 * client invoke the Notification API. States never claim a notification was seen. Own database.
 */

const T0 = new Date('2026-12-03T09:00:30Z');
const now = new Date(T0);
let t: TestContext;
let admin: pg.Pool;
type Client = Awaited<ReturnType<typeof registeredClient>>['client'];
let user: { client: Client; userId: string };
let okSignal: { id: string; version: number };
let restrictedSignal: { id: string; version: number };
const FIX = SYNTHETIC_SOURCE_POLICIES.find((p) => p.sourceId === 'synthetic-fix')!;

const prefs = (over: Record<string, unknown> = {}) =>
  user.client.put('/alerts/preferences', {
    enabled: true,
    entryTriggered: true,
    exitTriggered: true,
    invalidated: true,
    expired: true,
    browserPermission: 'granted',
    quietStartMinute: null,
    quietEndMinute: null,
    ...over,
  });

async function alert(
  sig: { id: string; version: number },
  o: { kind?: string; expiresAt?: Date; userId?: string } = {},
): Promise<string> {
  const { rows } = await t.db.query<{ id: string }>(
    `INSERT INTO alerts (user_id, signal_id, version, kind, dedupe_key, title, body, expires_at, created_at, link_path)
     VALUES ($1, $2, $3, $4, $5, 'Synthetic test alert', 'SYNTHETIC · PAPER', $6, $7, $8) RETURNING id`,
    [
      o.userId ?? user.userId,
      sig.id,
      sig.version,
      o.kind ?? 'ENTRY_TRIGGERED',
      `test-${randomUUID()}`,
      (o.expiresAt ?? new Date(now.getTime() + 3600_000)).toISOString(),
      now.toISOString(),
      `/signals/${sig.id}?v=${sig.version}`,
    ],
  );
  return rows[0]!.id;
}
const attempt = (id: string, permission: string, c: Client = user.client) =>
  c.post(`/alerts/${id}/browser-attempt`, { permission });
const status = async (id: string) =>
  (await t.db.query(`SELECT browser_status FROM alerts WHERE id = $1`, [id])).rows[0]
    .browser_status;

beforeAll(async () => {
  t = await makeApp({
    now: () => now,
    env: { DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, 'alerts') },
  });
  admin = new pg.Pool({ connectionString: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'alerts'), max: 2 });
  await t.app.intel.runNow();
  const pick = async (sql: string) => {
    const { rows } = await t.db.query(sql);
    return { id: rows[0].signal_id as string, version: rows[0].current_version as number };
  };
  okSignal = await pick(
    `SELECT signal_id, current_version FROM signals WHERE proposition_id = 'prop-mck-gte-1550-2027-03-31' AND strategy = 'PROBABILITY_VALUE' AND outcome_id = 'yes'`,
  );
  restrictedSignal = await pick(
    `SELECT signal_id, current_version FROM signals WHERE proposition_id = 'prop-synz-gte-25-2027-03-31' AND strategy = 'PROBABILITY_VALUE' AND outcome_id = 'yes'`,
  );
  const r = await registeredClient(t.app);
  user = { client: r.client, userId: r.userId };
  expect((await prefs()).statusCode).toBe(200);
});
afterAll(async () => {
  await admin?.end();
  await t?.close();
});

describe('permission states reported by the browser', () => {
  it.each([
    ['unsupported', 'UNSUPPORTED'],
    ['denied', 'PERMISSION_DENIED'],
    ['default', 'PERMISSION_NOT_GRANTED'],
  ])('%s → %s, and nothing may be invoked', async (perm, expected) => {
    const id = await alert(okSignal);
    expect((await attempt(id, perm)).json()).toMatchObject({ invoke: false, status: expected });
    // A later "granted" report cannot reopen the decision for this alert (forward-only).
    expect((await attempt(id, 'granted')).json()).toMatchObject({
      invoke: false,
      status: expected,
    });
  });

  it('granted → exactly one claim; the outcome is recorded once; API_INVOKED never means "seen"', async () => {
    const id = await alert(okSignal);
    expect((await attempt(id, 'granted')).json()).toMatchObject({
      invoke: true,
      status: 'ATTEMPTING',
    });
    expect((await attempt(id, 'granted')).json()).toMatchObject({
      invoke: false,
      status: 'ATTEMPTING',
    });
    expect(
      (await user.client.post(`/alerts/${id}/browser-status`, { status: 'API_INVOKED' })).json(),
    ).toMatchObject({ recorded: true });
    expect(
      (await user.client.post(`/alerts/${id}/browser-status`, { status: 'FAILED' })).json(),
    ).toMatchObject({ recorded: false });
    expect(await status(id)).toBe('API_INVOKED');
    // The database refuses any backwards transition, whatever the application sends.
    await expect(
      t.db.query(`UPDATE alerts SET browser_status = 'NOT_ATTEMPTED' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      t.db.query(`UPDATE alerts SET browser_status = 'ATTEMPTING' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('a constructor failure is reported as FAILED, not delivered', async () => {
    const id = await alert(okSignal);
    expect((await attempt(id, 'granted')).json().invoke).toBe(true);
    await user.client.post(`/alerts/${id}/browser-status`, { status: 'FAILED' });
    expect(await status(id)).toBe('FAILED');
  });

  it('ten tabs/devices racing for one alert: exactly one may invoke', async () => {
    const id = await alert(okSignal);
    const results = await Promise.all(Array.from({ length: 10 }, () => attempt(id, 'granted')));
    expect(results.filter((r) => r.json().invoke === true)).toHaveLength(1);
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
  });
});

describe('checks re-run at the moment of display', () => {
  it('expired before display → SKIPPED_EXPIRED', async () => {
    const id = await alert(okSignal, { expiresAt: new Date(now.getTime() - 1000) });
    expect((await attempt(id, 'granted')).json()).toMatchObject({
      invoke: false,
      status: 'SKIPPED_EXPIRED',
    });
  });

  it('in-app opt-out (all alerts, or this kind) → SKIPPED_OPTED_OUT, whatever the browser allows', async () => {
    const a = await alert(okSignal);
    await prefs({ enabled: false });
    expect((await attempt(a, 'granted')).json()).toMatchObject({ status: 'SKIPPED_OPTED_OUT' });
    await prefs({ entryTriggered: false });
    const b = await alert(okSignal);
    expect((await attempt(b, 'granted')).json()).toMatchObject({ status: 'SKIPPED_OPTED_OUT' });
    await prefs();
  });

  it('quiet hours active now → SKIPPED_QUIET', async () => {
    await prefs({ quietStartMinute: 8 * 60, quietEndMinute: 10 * 60 }); // T0 is 09:00 UTC
    const id = await alert(okSignal);
    expect((await attempt(id, 'granted')).json()).toMatchObject({ status: 'SKIPPED_QUIET' });
    await prefs();
  });

  it('source rights revoked after the alert was created → SKIPPED_RIGHTS; restricted sources never display', async () => {
    const id = await alert(okSignal);
    await withTransaction(t.db, (tx) =>
      recordSourcePolicy(tx, {
        ...FIX,
        version: `b4-revoke-${randomUUID().slice(0, 6)}`,
        status: 'BLOCKED_BY_TERMS',
        purposes: [],
      }),
    );
    try {
      expect((await attempt(id, 'granted')).json()).toMatchObject({ status: 'SKIPPED_RIGHTS' });
    } finally {
      await withTransaction(t.db, (tx) =>
        recordSourcePolicy(tx, { ...FIX, version: `b4-restore-${randomUUID().slice(0, 6)}` }),
      );
    }
    const r = await alert(restrictedSignal);
    expect((await attempt(r, 'granted')).json()).toMatchObject({ status: 'SKIPPED_RIGHTS' });
  });

  it('signal revised after the alert was created → SKIPPED_SUPERSEDED (the inbox still links the alerted version)', async () => {
    // Fixture (owner): append a revised version and advance the signal to it, as the engine would.
    const { rows } = await admin.query(
      `SELECT content, content_hash, actionable, publication FROM signal_versions WHERE signal_id = $1 AND version = $2`,
      [okSignal.id, okSignal.version],
    );
    const id = await alert(okSignal);
    const next = okSignal.version + 1;
    await admin.query(
      `INSERT INTO signal_versions (signal_id, version, content, content_hash, actionable, publication)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        okSignal.id,
        next,
        { ...rows[0].content, revisedForTest: true },
        'f'.repeat(64),
        rows[0].actionable,
        rows[0].publication,
      ],
    );
    await admin.query(`UPDATE signals SET current_version = $2 WHERE signal_id = $1`, [
      okSignal.id,
      next,
    ]);
    expect((await attempt(id, 'granted')).json()).toMatchObject({ status: 'SKIPPED_SUPERSEDED' });
    const list = (await user.client.get('/alerts?limit=100')).json();
    const item = list.items.find((x: { id: string }) => x.id === id);
    expect(item).toMatchObject({
      superseded: true,
      link_path: `/signals/${okSignal.id}?v=${okSignal.version}`,
    });
    okSignal = { id: okSignal.id, version: next };
  });

  it('another user can neither claim nor report on someone else’s alert', async () => {
    const id = await alert(okSignal);
    const other = await registeredClient(t.app);
    expect((await attempt(id, 'granted', other.client)).statusCode).toBe(404);
    expect(
      (await other.client.post(`/alerts/${id}/browser-status`, { status: 'API_INVOKED' }))
        .statusCode,
    ).toBe(404);
    expect(await status(id)).toBe('NOT_ATTEMPTED');
  });
});

describe('server-side delivery under concurrency', () => {
  it('duplicate delivery jobs racing on several workers create one in-app alert per user', async () => {
    const watcher = await registeredClient(t.app);
    await watcher.client.put('/alerts/preferences', {
      enabled: true,
      entryTriggered: true,
      exitTriggered: true,
      invalidated: true,
      expired: true,
      browserPermission: 'default',
    });
    await watcher.client.put('/watchlist/prop-mck-gte-1550-2027-03-31', { active: true });
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        deliverAlert(
          t.db,
          { signalId: okSignal.id, version: okSignal.version, kind: 'INVALIDATED' },
          now,
        ),
      ),
    );
    expect(results.reduce((s, r) => s + r.inserted, 0)).toBe(1);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM alerts WHERE user_id = $1`, [watcher.userId]),
    ).toBe(1);
  });
});
