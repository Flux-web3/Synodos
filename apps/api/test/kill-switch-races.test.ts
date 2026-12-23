import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dec, type OrderBookSnapshot } from '@synodos/domain';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import { lockKillSwitch, setKillSwitch } from '../src/intel/controls';
import { runWorkerOnce, type JobContext, type JobRow } from '../src/intel/jobs';
import { settlePropositions } from '../src/intel/settlement';
import { createIntelUniverse } from '../src/intel/universe';
import { appendResolutionEvent } from '../src/loop/resolution';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  Client,
  FIXED_NOW,
  PASSWORD,
  count,
  exitRequest,
  makeApp,
  probabilityEntry,
  type TestContext,
} from './helpers';

/**
 * The kill switch against transactions that really overlap in PostgreSQL: fills, settlements, exits, other
 * activations and connections that die. kill-switch.test.ts covers the behaviour one step at a time.
 */
const DB_URL = isolatedUrl(TEST_DATABASE_URL, 'killraces');
const PROXY_SECRET = 'r'.repeat(40);
const ENV = { DATABASE_URL: DB_URL, INTERNAL_PROXY_SECRET: PROXY_SECRET };
const T0 = new Date(FIXED_NOW);
let now = new Date(T0);
const minute = () => (now = new Date(now.getTime() + 61_000));

let t: TestContext;
let queued: TestContext;
let admin: Db;
let action: { signal_id: string; action_id: string; market_id: string; proposition_id: string };

const synthetic = (at: () => Date) =>
  createSyntheticMarketData({
    now: at,
    universeSeeds: createIntelUniverse(testConfig().INTEL_UNIVERSE).seeds,
  });
const inner = synthetic(() => now);
const atT0 = synthetic(() => T0);
/**
 * A new snapshot every minute, always with the prices of T0 and a deep book. All buyers share the offers of
 * one snapshot and the synthetic price moves by the minute: either would give later entries a worse price,
 * and the loss limit would refuse them. That rule has its own tests; here every refusal must come from the
 * switch.
 */
const deep = (levels: OrderBookSnapshot['asks']) =>
  levels.map((l) => ({ ...l, quantity: dec(l.quantity).times(1_000).toFixed() }));
const provider = new Proxy<MarketDataProvider>(inner, {
  get(target, key) {
    if (key === 'getOrderBook')
      return async (m: string, o: string) => {
        const [b, first] = await Promise.all([inner.getOrderBook(m, o), atT0.getOrderBook(m, o)]);
        return { ...b, asks: deep(first.asks), bids: deep(first.bids) };
      };
    const v: unknown = Reflect.get(target, key);
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
  },
});

beforeAll(async () => {
  t = await makeApp({ now: () => now, provider, env: ENV });
  queued = await makeApp({
    now: () => now,
    provider,
    env: { ...ENV, INTEL_PIPELINE_MODE: 'worker' },
  });
  admin = createPool(
    testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'killraces') }),
  );
  await t.app.intel.runNow();
  const { rows } = await t.db.query<typeof action>(
    `SELECT a.signal_id, a.action_id, a.plan->'listing'->>'marketId' AS market_id, s.proposition_id FROM signals s
       JOIN signal_venue_actions a ON a.signal_id = s.signal_id AND a.version = s.current_version
      WHERE s.proposition_id = 'prop-mck-gte-1550-2027-03-31' AND s.strategy = 'PROBABILITY_VALUE'
        AND s.outcome_id = 'yes' AND s.state = 'ENTRY_TRIGGERED' AND a.venue_id = 'mock' AND a.status = 'ACTIONABLE'`,
  );
  expect(rows).toHaveLength(1);
  action = rows[0]!;
});
afterAll(async () => {
  await queued?.close();
  await t?.close();
  await admin?.end();
});
beforeEach(() => {
  now = new Date(T0);
});
afterEach(async () => {
  await setKillSwitch(t.db, true, 'test cleanup');
  minute();
  await monitor();
  await setKillSwitch(t.db, false, 'test cleanup');
  await consistent();
});

/**
 * A browser of its own behind the web proxy: signal entries are limited per client address, and the users
 * here are many people, not one.
 */
class RemoteClient extends Client {
  static last = 0;
  private readonly via: Record<string, string>;
  constructor(app: TestContext['app']) {
    super(app);
    RemoteClient.last += 1;
    this.via = {
      'x-synodos-proxy-auth': PROXY_SECRET,
      'x-synodos-client-ip': `10.0.${Math.floor(RemoteClient.last / 250)}.${(RemoteClient.last % 250) + 1}`,
    };
  }
  override req(...[method, url, body, headers]: Parameters<Client['req']>) {
    return super.req(method, url, body, { ...this.via, ...headers });
  }
}
async function newUser(app: TestContext['app']) {
  const client = new RemoteClient(app);
  const email = `user-${randomUUID()}@example.com`;
  const res = await client.post('/auth/register', { email, password: PASSWORD });
  expect(res.statusCode, res.body).toBe(201);
  return { client, userId: res.json().user.id as string };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type User = Awaited<ReturnType<typeof newUser>>;
const monitor = () => t.app.intel.handlers.MONITOR_PAPER_EXITS!({} as JobRow, {} as JobContext);
const enterSignal = (c: User['client']) =>
  c.post(`/signals/${action.signal_id}/actions/${action.action_id}/paper-entry`, {
    idempotencyKey: randomUUID(),
    quantity: '10',
  });
const users = (n: number) => Promise.all(Array.from({ length: n }, () => newUser(t.app)));
const position = async (u: User, how: 'signal' | 'manual') => {
  const r =
    how === 'signal'
      ? await enterSignal(u.client)
      : await u.client.post('/paper/entries', probabilityEntry({ quantity: '10' }));
  expect(r.statusCode, r.body).toBe(201);
  return r.json().reportId as string;
};
const work = (kinds: ('EXECUTE_PAPER_ORDER' | 'SETTLE_MARKET')[]) =>
  runWorkerOnce(queued.db, queued.app.intel.handlers, now, { limit: 50, kinds, clock: () => now });
const engaged = async () =>
  (await t.db.query<{ engaged: boolean }>(`SELECT engaged FROM system_controls`)).rows[0]!.engaged;
const recorded = (reportId: string, action: string) =>
  count(
    t.db,
    `SELECT count(*) AS n FROM audit_events WHERE entity_id = $1 AND action = 'ops.kill_switch_position_' || $2`,
    [reportId, action],
  );

/** Backends of this database that wait for a lock: pid and the statement they wait in. */
const waiting = async () =>
  (
    await admin.query<{ pid: number; query: string }>(
      `SELECT DISTINCT a.pid, a.query FROM pg_locks l JOIN pg_stat_activity a USING (pid)
        WHERE NOT l.granted AND a.datname = current_database()`,
    )
  ).rows;
async function untilWaiting(n: number) {
  for (let i = 0; i < 200; i += 1) {
    const w = await waiting();
    if (w.length === n) return w;
    await sleep(25);
  }
  throw new Error(`expected ${n} waiting backends, saw ${JSON.stringify(await waiting())}`);
}

/** A pool whose transactions run something between BEGIN and their first statement. */
function afterBegin(db: Db, hook: (tx: Pick<Db, 'query'>) => Promise<unknown>): Db {
  const over = <T extends object>(target: T, name: string, fn: unknown): T =>
    new Proxy(target, {
      get(o, key) {
        if (key === name) return fn;
        const v: unknown = Reflect.get(o, key);
        return typeof v === 'function' ? (v as () => unknown).bind(o) : v;
      },
    });
  return over(db, 'connect', async () => {
    const client = await db.connect();
    return over(client, 'query', async (sql: string, params?: unknown[]) => {
      const result = await client.query(sql, params);
      if (sql === 'BEGIN') await hook(client);
      return result;
    });
  });
}

/** What must hold for every report in this database, whatever was going on at the same time. */
async function consistent() {
  const { rows } = await t.db.query(
    `WITH f AS (
       SELECT o.report_id,
              COALESCE(SUM(f.quantity) FILTER (WHERE o.purpose = 'ENTRY'), 0) AS bought,
              COALESCE(SUM(f.quantity) FILTER (WHERE o.purpose = 'EXIT'), 0) AS sold
         FROM orders o LEFT JOIN fills f ON f.order_id = o.id GROUP BY 1),
     s AS (
       SELECT report_id, count(*) AS n FROM (
         SELECT report_id FROM paper_settlements
         UNION ALL SELECT report_id FROM market_settlements WHERE kind = 'SETTLEMENT') x GROUP BY 1),
     l AS (
       SELECT report_id, count(*) FILTER (WHERE entry_type = 'SETTLEMENT') AS settlements,
              SUM(realized_pnl) AS realized FROM ledger_entries WHERE report_id IS NOT NULL GROUP BY 1)
     SELECT r.id, r.status, p.status AS position, p.quantity::text, f.bought::text, f.sold::text,
            COALESCE(s.n, 0) AS settled, l.settlements, p.realized_pnl::text, l.realized::text
       FROM trade_reports r JOIN f ON f.report_id = r.id
       LEFT JOIN positions p ON p.report_id = r.id LEFT JOIN s ON s.report_id = r.id LEFT JOIN l ON l.report_id = r.id
      WHERE f.sold > f.bought
         OR COALESCE(s.n, 0) > 1 OR COALESCE(s.n, 0) <> COALESCE(l.settlements, 0)
         OR (COALESCE(s.n, 0) = 1 AND f.sold = f.bought)                             -- ended twice
         OR (p.status = 'OPEN' AND p.quantity <> f.bought - f.sold)
         OR (p.status = 'CLOSED' AND f.sold <> f.bought AND COALESCE(s.n, 0) = 0)     -- ended by nothing
         OR (p.report_id IS NOT NULL AND p.realized_pnl <> COALESCE(l.realized, 0))
         OR (r.status = 'CANCELLED' AND f.bought <> 0)`,
  );
  expect(rows, 'inconsistent reports').toEqual([]);
  const { rows: twice } = await t.db.query(
    `SELECT entity_id, correlation_id, action FROM audit_events
      WHERE action LIKE 'ops.kill_switch_position_%' OR action = 'ops.kill_switch_completed'
      GROUP BY 1, 2, 3 HAVING count(*) > 1`,
  );
  expect(twice, 'recorded twice for one activation').toEqual([]);
}
const deadlocks = () =>
  count(admin, `SELECT deadlocks AS n FROM pg_stat_database WHERE datname = current_database()`);

describe('an activation and a fill that overlap', () => {
  it('waits for a fill that already holds the lock, then records and closes its position', async () => {
    const [u] = await users(1);
    now = new Date(T0);
    const c = await newUser(queued.app);
    const r = await enterSignal(c.client);
    expect(r.json()).toMatchObject({ execution: 'QUEUED' });
    const reportId = r.json().reportId as string;
    const hold = await admin.connect();
    try {
      // The fill takes the switch lock, then stops at its report row.
      await hold.query('BEGIN');
      await hold.query('SELECT 1 FROM trade_reports WHERE id = $1 FOR UPDATE', [reportId]);
      const fill = work(['EXECUTE_PAPER_ORDER']);
      await untilWaiting(1);
      const activation = setKillSwitch(t.db, true, 'during a fill');
      await untilWaiting(2);
      // An entry that arrives now waits behind the activation: it cannot slip in ahead of it.
      const late = u!.client.post('/paper/entries', probabilityEntry({ quantity: '10' }));
      await untilWaiting(3);
      expect(await engaged()).toBe(false);
      await hold.query('COMMIT');
      expect(await fill).toMatchObject({ succeeded: 1, failed: 0 });
      expect((await activation).affectedReportIds).toEqual([reportId]);
      expect((await late).statusCode).toBe(409);
    } finally {
      await hold.query('ROLLBACK').catch(() => undefined);
      hold.release();
    }
    minute();
    await monitor();
    const { rows } = await t.db.query(`SELECT status FROM trade_reports WHERE id = $1`, [reportId]);
    expect(rows[0].status).toBe('CLOSED');
    expect(await recorded(reportId, 'outcome')).toBe(1);
  });

  it('a fill that waits for the activation expires the order', async () => {
    const c = await newUser(queued.app);
    const r = await enterSignal(c.client);
    const hold = await admin.connect();
    try {
      // The activation holds the lock and stops at the switch row; the fill waits behind it.
      await hold.query('BEGIN');
      await hold.query('SELECT 1 FROM system_controls FOR UPDATE');
      const activation = setKillSwitch(t.db, true, 'before a fill');
      await untilWaiting(1);
      const fill = work(['EXECUTE_PAPER_ORDER']);
      await untilWaiting(2);
      await hold.query('COMMIT');
      expect((await activation).affectedReportIds).toEqual([]);
      expect(await fill).toMatchObject({ succeeded: 1, failed: 0 });
    } finally {
      await hold.query('ROLLBACK').catch(() => undefined);
      hold.release();
    }
    const { rows } = await t.db.query(
      `SELECT r.status AS report, o.status, o.cancel_reason, o.reserved_amount::text AS reserved
         FROM orders o JOIN trade_reports r ON r.id = o.report_id WHERE o.id = $1`,
      [r.json().orderId],
    );
    expect(rows[0]).toMatchObject({
      report: 'CANCELLED',
      status: 'EXPIRED',
      cancel_reason: 'KILL_SWITCH_ENGAGED',
    });
    expect(dec(rows[0].reserved).isZero()).toBe(true);
  });
});

describe('an order authorized while the activation was on its way', () => {
  it('is stopped although the activation began first and was released before the worker ran', async () => {
    const c = await newUser(queued.app);
    let orderId = '';
    const activating = afterBegin(t.db, async () => {
      const r = await enterSignal(c.client);
      expect(r.json()).toMatchObject({ execution: 'QUEUED' });
      orderId = r.json().orderId;
    });
    expect((await setKillSwitch(activating, true, 'began before the order')).changed).toBe(true);
    await setKillSwitch(t.db, false, 'released');
    expect(await work(['EXECUTE_PAPER_ORDER'])).toMatchObject({ succeeded: 1, failed: 0 });
    const { rows } = await t.db.query(`SELECT status, cancel_reason FROM orders WHERE id = $1`, [
      orderId,
    ]);
    expect(rows[0]).toEqual({ status: 'EXPIRED', cancel_reason: 'KILL_SWITCH_ENGAGED' });
  });
});

describe('an activation that dies', () => {
  it('its connection is killed while it holds the lock: nothing changed, entries go on, a repeat works', async () => {
    const [u, v] = await users(2);
    const reportId = await position(u!, 'signal');
    const hold = await admin.connect();
    try {
      await hold.query('BEGIN');
      await hold.query('SELECT 1 FROM system_controls FOR UPDATE');
      const activation = setKillSwitch(t.db, true, 'killed').then(
        () => 'committed',
        () => 'failed',
      );
      const [w] = await untilWaiting(1);
      // As the runtime role: a role may end its own connections; a managed provider's owner may not end others'.
      await t.db.query('SELECT pg_terminate_backend($1)', [w!.pid]);
      expect(await activation).toBe('failed');
    } finally {
      await hold.query('ROLLBACK').catch(() => undefined);
      hold.release();
    }
    expect(await engaged()).toBe(false);
    expect(await recorded(reportId, 'affected')).toBe(0);
    await position(v!, 'manual'); // the lock went with the connection
    expect(await setKillSwitch(t.db, true, 'repeat')).toMatchObject({
      changed: true,
      affectedReportIds: [reportId],
    });
  });

  it('it runs into the statement timeout while waiting: nothing changed, a repeat works', async () => {
    const [u] = await users(1);
    const reportId = await position(u!, 'signal');
    const hold = await admin.connect();
    try {
      await hold.query('BEGIN');
      await lockKillSwitch(hold, 'shared');
      // As the runtime's statement timeout, only shorter (set in the transaction: works through a pooler).
      const impatient = afterBegin(t.db, (tx) => tx.query(`SET LOCAL statement_timeout = 200`));
      await expect(setKillSwitch(impatient, true, 'timeout')).rejects.toMatchObject({
        code: '57014',
      });
    } finally {
      await hold.query('ROLLBACK').catch(() => undefined);
      hold.release();
    }
    expect(await engaged()).toBe(false);
    expect(await recorded(reportId, 'affected')).toBe(0);
    expect((await setKillSwitch(t.db, true, 'repeat')).affectedReportIds).toEqual([reportId]);
  });
});

describe('everything at once', () => {
  it('entries, activations, releases and exits together: no deadlock, nothing open, nothing twice', async () => {
    const before = await deadlocks();
    const affectedBefore = await count(
      t.db,
      `SELECT count(*) AS n FROM audit_events WHERE action = 'ops.kill_switch_position_affected'`,
    );
    let entered = 0;
    let refused = 0;
    for (let round = 0; round < 4; round += 1) {
      now = new Date(T0.getTime() + round * 61_000);
      const us = await users(13);
      const enter = async (i: number) => {
        const r =
          i % 3 === 0
            ? await us[i]!.client.post('/paper/entries', probabilityEntry({ quantity: '10' }))
            : await enterSignal(us[i]!.client);
        // Only these answers: accepted, or refused by the switch. Never a 5xx.
        if (r.statusCode === 201) entered += 1;
        else {
          expect(r.statusCode, r.body).toBe(409);
          expect(r.json().error.details.reasonCodes).toContain('KILL_SWITCH_ENGAGED');
          refused += 1;
        }
        return r.statusCode;
      };
      const set = (on: boolean) => setKillSwitch(t.db, on, `round ${round}`);
      await set(false); // the last round's on and off were concurrent: either may have come last
      // One position is open for certain; everything after it overlaps with the switch and the monitor.
      expect(await enter(1)).toBe(201);
      const wave = [0, 2, 3, 4].map(enter);
      await Promise.race(wave.slice(1));
      await Promise.all([set(true), set(true), enter(5), enter(6), monitor()]);
      expect(await enter(7)).toBe(409);
      await Promise.all([set(false), enter(8), enter(9), monitor()]);
      await Promise.all([set(true), enter(10), enter(11), monitor(), set(false), enter(12)]);
      await Promise.all(wave);
    }
    expect(entered).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
    // The rounds did overlap: activations found open positions, and recorded how they ended.
    const found = await count(
      t.db,
      `SELECT count(*) AS n FROM audit_events WHERE action = 'ops.kill_switch_position_affected'`,
    );
    expect(found - affectedBefore).toBeGreaterThan(0);
    await setKillSwitch(t.db, true, 'last');
    minute();
    await Promise.all([monitor(), monitor()]);
    const open = `SELECT count(*) AS n FROM positions p WHERE p.status = 'OPEN' AND`;
    const linked = `EXISTS (SELECT 1 FROM signal_paper_links l WHERE l.report_id = p.report_id)`;
    expect(await count(t.db, `${open} ${linked}`)).toBe(0);
    // Not one manual position was closed.
    const { rows } = await t.db.query(
      `SELECT p.status, count(*)::int AS n FROM positions p WHERE NOT ${linked} GROUP BY 1`,
    );
    expect(rows).toEqual([{ status: 'OPEN', n: expect.any(Number) }]);
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM orders WHERE status IN ('AUTHORIZED', 'SUBMITTING')`,
      ),
    ).toBe(0);
    await consistent();
    expect(await deadlocks()).toBe(before);
  });
});

// Last: these settle the market and the proposition of the signal.
describe('settlement and the switch', () => {
  it('settlements, closings, user exits and activations together end each position once', async () => {
    const before = await deadlocks();
    const at = new Date('2027-03-31T16:06:00Z');
    const ended: Record<string, number> = {};
    // The settlement starts at another moment of the closing pass each round; in the last one after an exit.
    for (const delay of [0, 10, 25, 40, 60, 'after an exit'] as const) {
      now = new Date(T0);
      const us = await users(8);
      const ids = await Promise.all(us.map((u) => position(u, 'signal')));
      const sw = await setKillSwitch(t.db, true, `settlement ${delay}`);
      expect(new Set(sw.affectedReportIds)).toEqual(new Set(ids));
      minute();
      const exits = us
        .slice(0, 3)
        .map((u, i) => u.client.post(`/paper/reports/${ids[i]}/exit`, exitRequest()));
      const settle = async () => {
        await (delay === 'after an exit' ? Promise.race(exits) : sleep(delay));
        return (await settlePropositions(t.db, at)).settledReports;
      };
      const [a, b, c, , , repeat, answers] = await Promise.all([
        settle(),
        settle(),
        settle(),
        monitor(),
        monitor(),
        setKillSwitch(t.db, true, 'again'),
        Promise.all(exits),
      ]);
      expect(repeat).toMatchObject({ changed: false, affectedReportIds: sw.affectedReportIds });
      for (const r of answers) expect([201, 409], r.body).toContain(r.statusCode);
      // What the race left open (an exit that lost its turn) ends now; repeated settlement pays nothing more.
      const d = (await settlePropositions(t.db, at)).settledReports;
      expect((await settlePropositions(t.db, at)).settledReports).toBe(0);
      minute();
      await monitor();
      const { rows } = await t.db.query<{ status: string; paid: boolean }>(
        `SELECT r.status, EXISTS (SELECT 1 FROM paper_settlements s WHERE s.report_id = r.id) AS paid
           FROM trade_reports r WHERE r.id = ANY ($1::uuid[])`,
        [ids],
      );
      expect(rows).toHaveLength(8);
      for (const r of rows) {
        expect(r).toEqual({ status: r.paid ? 'SETTLED' : 'CLOSED', paid: r.paid });
        ended[r.status] = (ended[r.status] ?? 0) + 1;
      }
      expect(a + b + c + d).toBe(rows.filter((r) => r.paid).length);
      for (const id of ids) {
        expect(await recorded(id, 'affected')).toBe(1);
        expect(await recorded(id, 'outcome')).toBe(1);
      }
      await consistent();
      await setKillSwitch(t.db, false, 'next round');
    }
    expect(ended.SETTLED).toBeGreaterThan(0);
    expect(ended.CLOSED).toBeGreaterThan(0);
    expect(await deadlocks()).toBe(before);
  });

  it('a resolved market: a position the switch could not close is settled once and its outcome recorded', async () => {
    const [u] = await users(1);
    const reportId = await position(u!, 'signal');
    const sw = await setKillSwitch(t.db, true, 'market resolved');
    expect(sw.affectedReportIds).toEqual([reportId]);
    await appendResolutionEvent(
      t.db,
      {
        marketId: action.market_id,
        status: 'RESOLVED',
        outcomeId: 'yes',
        source: 'SYNTHETIC_FIXTURE',
        evidenceRef: 'test-fixture:kill-switch-races',
        supersedesEventId: null,
        dedupeKey: `test:${randomUUID()}`,
        recordedBy: 'test',
        resolvedAt: now,
      },
      now,
    );
    // The switch may not sell in a resolved market; only the settlement ends the position.
    minute();
    await monitor();
    expect(await recorded(reportId, 'outcome')).toBe(0);
    await Promise.all([work(['SETTLE_MARKET']), monitor(), work(['SETTLE_MARKET'])]);
    await monitor();
    const { rows } = await t.db.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE entity_id = $1 AND action = 'ops.kill_switch_position_outcome'
          AND correlation_id = $2`,
      [reportId, `kill-switch:${sw.correlationId}`],
    );
    expect(rows).toHaveLength(1);
    const { rows: s } = await t.db.query(
      `SELECT basis, payout_target::text AS payout, resolution_event_id FROM market_settlements WHERE report_id = $1`,
      [reportId],
    );
    expect(s).toHaveLength(1);
    expect(rows[0]!.metadata).toMatchObject({
      reportStatus: 'SETTLED',
      endedBy: 'SETTLEMENT',
      settlement: {
        outcome: s[0].basis,
        payout: s[0].payout,
        resolutionEventId: s[0].resolution_event_id,
      },
    });
  });
});
