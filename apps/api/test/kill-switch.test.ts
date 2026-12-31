import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dec, type OrderBookSnapshot, type SimulationResult } from '@synodos/domain';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import { createPool, withTransaction, type Db } from '../src/db/pool';
import { lockKillSwitch, recordKillSwitchOutcomes, setKillSwitch } from '../src/intel/controls';
import { expireSignals } from '../src/intel/engine';
import { runWorkerOnce, type JobContext, type JobRow } from '../src/intel/jobs';
import { settlePropositions } from '../src/intel/settlement';
import { createIntelUniverse } from '../src/intel/universe';
import { PaperExecutionEngine, type ExecutionPort } from '../src/trading/execution';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  FIXED_NOW,
  count,
  exitRequest,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

/**
 * Operator kill switch against a real PostgreSQL: every entry path blocked, every signal position closed
 * once, manual positions untouched, and all of it recorded. Runs on its own database because the switch
 * acts on every open signal position there is.
 *
 * Positions open at T0, when the synthetic signal is live and its frozen limits match the mock book. The
 * clock then moves a minute at a time: the monitor may retry a position once per minute.
 */
const DB_URL = isolatedUrl(TEST_DATABASE_URL, 'killswitch');
const T0 = new Date(FIXED_NOW);
let now = new Date(T0);
const minute = () => (now = new Date(now.getTime() + 61_000));

let t: TestContext;
let admin: Db;
let action: { signal_id: string; action_id: string };
/** Changes what the venue answers for the signal's market; null = the normal synthetic book. */
let book: ((b: OrderBookSnapshot) => OrderBookSnapshot) | null = null;

const inner = createSyntheticMarketData({
  now: () => now,
  universeSeeds: createIntelUniverse(testConfig().INTEL_UNIVERSE).seeds,
});
const provider = new Proxy<MarketDataProvider>(inner, {
  get(target, key) {
    if (key === 'getOrderBook')
      return async (m: string, o: string) => {
        const b = await inner.getOrderBook(m, o);
        // A changed book is another snapshot: snapshots are stored once per id.
        return book ? { ...book(b), snapshotId: `${b.snapshotId}:changed` } : b;
      };
    const v: unknown = Reflect.get(target, key);
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
  },
});

beforeAll(async () => {
  t = await makeApp({ now: () => now, provider, env: { DATABASE_URL: DB_URL } });
  admin = createPool(
    testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'killswitch') }),
  );
  await t.app.intel.runNow();
  const { rows } = await t.db.query<{ signal_id: string; action_id: string }>(
    `SELECT a.signal_id, a.action_id FROM signals s
       JOIN signal_venue_actions a ON a.signal_id = s.signal_id AND a.version = s.current_version
      WHERE s.proposition_id = 'prop-mck-gte-1550-2027-03-31' AND s.strategy = 'PROBABILITY_VALUE'
        AND s.outcome_id = 'yes' AND s.state = 'ENTRY_TRIGGERED' AND a.venue_id = 'mock' AND a.status = 'ACTIONABLE'`,
  );
  expect(rows).toHaveLength(1);
  action = rows[0]!;
});
afterAll(async () => {
  await t?.close();
  await admin?.end();
});
beforeEach(() => {
  now = new Date(T0);
  book = null;
});
/** Leave nothing behind: every signal position closed, every activation finished, the switch released. */
afterEach(async () => {
  book = null;
  await setKillSwitch(t.db, true, 'test cleanup');
  minute();
  await monitor();
  await setKillSwitch(t.db, false, 'test cleanup');
  expect(await openSignalPositions()).toBe(0);
});

const monitor = () => t.app.intel.handlers.MONITOR_PAPER_EXITS!({} as JobRow, {} as JobContext);
const enterSignal = (c: Awaited<ReturnType<typeof registeredClient>>['client']) =>
  c.post(`/signals/${action.signal_id}/actions/${action.action_id}/paper-entry`, {
    idempotencyKey: randomUUID(),
    quantity: '10', // well within the best bid, so one pass can close it
  });
/** A new user with one open signal position. */
async function signalPosition() {
  const u = await registeredClient(t.app);
  const r = await enterSignal(u.client);
  expect(r.statusCode, r.body).toBe(201);
  expect(r.json().reportStatus).toBe('OPEN');
  return { ...u, reportId: r.json().reportId as string };
}
/** A new user with one open manual position. */
async function manualPosition() {
  const u = await registeredClient(t.app);
  const r = await u.client.post('/paper/entries', probabilityEntry({ quantity: '10' }));
  expect(r.statusCode, r.body).toBe(201);
  return { ...u, reportId: r.json().reportId as string };
}
const openSignalPositions = () =>
  count(
    t.db,
    `SELECT count(*) AS n FROM positions p JOIN signal_paper_links l USING (report_id) WHERE p.status = 'OPEN'`,
  );
const status = async (reportId: string) =>
  (
    await t.db.query<{ report: string; position: string; quantity: string; pnl: string }>(
      `SELECT r.status AS report, p.status AS position, p.quantity::text, p.realized_pnl::text AS pnl
         FROM trade_reports r LEFT JOIN positions p ON p.report_id = r.id WHERE r.id = $1`,
      [reportId],
    )
  ).rows[0]!;
const exitOrders = async (reportId: string) =>
  (
    await t.db.query<{ status: string }>(
      `SELECT status FROM orders WHERE report_id = $1 AND purpose = 'EXIT' ORDER BY created_at`,
      [reportId],
    )
  ).rows.map((r) => r.status);
const events = async (action: string, correlationId: string) =>
  (
    await t.db.query<{
      entity_id: string;
      subject_user_id: string | null;
      metadata: Record<string, unknown>;
    }>(
      `SELECT entity_id, subject_user_id, metadata FROM audit_events WHERE action = $1 AND correlation_id = $2 ORDER BY id`,
      [action, correlationId],
    )
  ).rows;
const affected = (id: string) => events('ops.kill_switch_position_affected', `kill-switch:${id}`);
const outcomes = (id: string) => events('ops.kill_switch_position_outcome', `kill-switch:${id}`);
const ordersOf = (userId: string) =>
  count(t.db, `SELECT count(*) AS n FROM orders WHERE user_id = $1`, [userId]);

/** A pool whose transactions fail at the first statement or parameter that matches. */
function failingAt(db: Db, match: string): Db {
  return new Proxy(db, {
    get(target, key) {
      if (key === 'connect')
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(c, k) {
              if (k === 'query')
                return (sql: string, params?: unknown[]) =>
                  JSON.stringify([sql, params ?? []]).includes(match)
                    ? Promise.reject(new Error('injected failure'))
                    : c.query(sql, params);
              const v: unknown = Reflect.get(c, k);
              return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(c) : v;
            },
          });
        };
      const v: unknown = Reflect.get(target, key);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
/** Wait until exactly n backends of this database wait for a lock. */
async function waiters(n: number) {
  let waiting = -1;
  for (let i = 0; i < 200 && waiting !== n; i += 1) {
    waiting = await count(
      admin,
      `SELECT count(DISTINCT l.pid) AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid)
        WHERE NOT l.granted AND a.datname = current_database()`,
    );
    if (waiting !== n) await new Promise((r) => setTimeout(r, 25));
  }
  expect(waiting, 'backends waiting for a lock').toBe(n);
}

describe('new entries while engaged', () => {
  it('refuses a manual and a signal entry; nothing is written; both work again after the release', async () => {
    const a = await registeredClient(t.app);
    const b = await registeredClient(t.app);
    await setKillSwitch(t.db, true, 'block entries');
    const manual = await a.client.post('/paper/entries', probabilityEntry());
    const signal = await enterSignal(b.client);
    for (const r of [manual, signal]) {
      expect(r.statusCode).toBe(409);
      expect(r.json().error.details.reasonCodes).toContain('KILL_SWITCH_ENGAGED');
    }
    expect([await ordersOf(a.userId), await ordersOf(b.userId)]).toEqual([0, 0]);
    await setKillSwitch(t.db, false, 'allow entries');
    expect((await a.client.post('/paper/entries', probabilityEntry())).statusCode).toBe(201);
    expect((await enterSignal(b.client)).statusCode).toBe(201);
  });

  it('a retry of an entry accepted before the activation is still answered', async () => {
    const u = await registeredClient(t.app);
    const body = probabilityEntry({ quantity: '10' });
    const first = await u.client.post('/paper/entries', body);
    expect(first.statusCode).toBe(201);
    await setKillSwitch(t.db, true, 'retry');
    const again = await u.client.post('/paper/entries', body);
    expect(again.statusCode).toBe(200);
    expect(again.json().orderId).toBe(first.json().orderId);
    expect(await ordersOf(u.userId)).toBe(1);
  });

  it('race: an entry that passed the first check waits for the activation and is then refused', async () => {
    const u = await registeredClient(t.app);
    const tx = await admin.connect();
    try {
      await tx.query('BEGIN');
      await lockKillSwitch(tx, 'exclusive');
      const pending = u.client.post('/paper/entries', probabilityEntry());
      await waiters(1);
      await tx.query(`UPDATE system_controls SET engaged = true WHERE key = 'KILL_SWITCH'`);
      await tx.query('COMMIT');
      const r = await pending;
      expect(r.statusCode).toBe(409);
      expect(r.json().error.details.reasonCodes).toEqual(['KILL_SWITCH_ENGAGED']);
      expect(await ordersOf(u.userId)).toBe(0);
    } finally {
      await tx.query('ROLLBACK').catch(() => undefined);
      tx.release();
    }
  });

  it('race: an activation waits for an entry that holds the lock, then covers it', async () => {
    const tx = await admin.connect();
    try {
      await tx.query('BEGIN');
      await lockKillSwitch(tx, 'shared');
      let done = false;
      const pending = setKillSwitch(t.db, true, 'waits').then((r) => {
        done = true;
        return r;
      });
      await waiters(1);
      expect(done).toBe(false);
      await tx.query('COMMIT');
      expect((await pending).changed).toBe(true);
    } finally {
      await tx.query('ROLLBACK').catch(() => undefined);
      tx.release();
    }
  });
});

describe('entries authorized before the activation', () => {
  const during = (hook: () => Promise<unknown>): ExecutionPort => ({
    mode: 'PAPER',
    execute: async (args): Promise<SimulationResult> => {
      await hook();
      return new PaperExecutionEngine().execute(args);
    },
  });
  const nothingFilled = async (orderId: string, reportId: string) => {
    const { rows } = await t.db.query(
      `SELECT status, cancel_reason, reserved_amount::text AS reserved FROM orders WHERE id = $1`,
      [orderId],
    );
    expect(rows[0]).toMatchObject({ status: 'EXPIRED', cancel_reason: 'KILL_SWITCH_ENGAGED' });
    expect(dec(rows[0].reserved).isZero()).toBe(true);
    for (const table of ['fills', 'ledger_entries'])
      expect(
        await count(t.db, `SELECT count(*) AS n FROM ${table} WHERE order_id = $1`, [orderId]),
      ).toBe(0);
    expect(await status(reportId)).toMatchObject({ report: 'CANCELLED', position: null });
  };

  it.each([
    ['engaged', false],
    ['engaged and released again', true],
  ])('queued, then %s before the worker runs: expired, not filled', async (_n, release) => {
    const w = await makeApp({
      now: () => now,
      provider,
      env: { DATABASE_URL: DB_URL, INTEL_PIPELINE_MODE: 'worker' },
    });
    try {
      const u = await registeredClient(w.app);
      // The signal route answers 201 for a queued entry too; only the manual route distinguishes it (202).
      const manual = await u.client.post('/paper/entries', probabilityEntry({ quantity: '10' }));
      const signal = await enterSignal(u.client);
      expect([manual.statusCode, signal.statusCode]).toEqual([202, 201]);
      for (const r of [manual, signal])
        expect(r.json()).toMatchObject({
          execution: 'QUEUED',
          reportStatus: 'PENDING_EXECUTION',
          order: { status: 'AUTHORIZED', filledQuantity: '0' },
        });
      await setKillSwitch(t.db, true, 'queued entries');
      if (release) await setKillSwitch(t.db, false, 'released');
      for (let i = 0; i < 10; i += 1)
        if (
          (
            await runWorkerOnce(w.db, w.app.intel.handlers, now, {
              limit: 50,
              kinds: ['EXECUTE_PAPER_ORDER'],
              clock: () => now,
            })
          ).claimed === 0
        )
          break;
      const { rows } = await t.db.query<{ id: string; report_id: string }>(
        `SELECT id, report_id FROM orders WHERE user_id = $1`,
        [u.userId],
      );
      expect(rows).toHaveLength(2);
      for (const o of rows) await nothingFilled(o.id, o.report_id);
    } finally {
      await w.close();
    }
  });

  it('activated between the simulation and the fill: the fill transaction expires the order', async () => {
    let raced = 0;
    const w = await makeApp({
      now: () => now,
      provider,
      env: { DATABASE_URL: DB_URL },
      execution: during(async () => {
        raced += 1;
        await setKillSwitch(t.db, true, 'mid-execution');
      }),
    });
    try {
      const u = await registeredClient(w.app);
      const r = await u.client.post('/paper/entries', probabilityEntry({ quantity: '10' }));
      expect(raced).toBe(1);
      expect(r.json()).toMatchObject({
        reportStatus: 'CANCELLED',
        order: { status: 'EXPIRED', filledQuantity: '0', cancelReason: 'KILL_SWITCH_ENGAGED' },
      });
      await nothingFilled(r.json().orderId, r.json().reportId);
    } finally {
      await w.close();
    }
  });
});

describe('closing signal positions', () => {
  it('closes each once, records reason, time, positions and outcomes, and leaves manual ones open', async () => {
    const a = await signalPosition();
    const b = await signalPosition();
    const m = await manualPosition();
    const before = new Date();
    const sw = await setKillSwitch(t.db, true, 'close everything');
    expect(new Set(sw.affectedReportIds)).toEqual(new Set([a.reportId, b.reportId]));
    expect(sw.manualPositionsLeftOpen).toBeGreaterThanOrEqual(1);

    const [on] = await events('ops.kill_switch_engaged', sw.correlationId);
    expect(on!.metadata).toMatchObject({
      reason: 'close everything',
      previous: false,
      affectedReportIds: sw.affectedReportIds,
      manualPositionsLeftOpen: sw.manualPositionsLeftOpen,
    });
    const at = Date.parse(String(on!.metadata.activatedAt));
    expect(at).toBeGreaterThanOrEqual(before.getTime() - 1_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 1_000);
    const rec = await affected(sw.correlationId);
    expect(rec.map((r) => [r.entity_id, r.subject_user_id])).toEqual(
      expect.arrayContaining([
        [a.reportId, a.userId],
        [b.reportId, b.userId],
      ]),
    );
    expect(rec).toHaveLength(2);
    expect(await outcomes(sw.correlationId)).toHaveLength(0);

    // The user's own signal page state is irrelevant here: the monitor alone closes the positions.
    minute();
    await monitor();
    const out = await outcomes(sw.correlationId);
    expect(out).toHaveLength(2);
    for (const p of [a, b]) {
      const s = await status(p.reportId);
      expect(s).toMatchObject({ report: 'CLOSED', position: 'CLOSED' });
      expect(await exitOrders(p.reportId)).toEqual(['FILLED']);
      const o = out.find((x) => x.entity_id === p.reportId)!;
      expect(o.subject_user_id).toBe(p.userId);
      expect(o.metadata).toMatchObject({
        reportStatus: 'CLOSED',
        endedBy: 'EXIT',
        realizedPnl: s.pnl,
        settlement: null,
      });
    }
    expect(await events('ops.kill_switch_completed', sw.correlationId)).toHaveLength(1);

    // Later passes change and record nothing more.
    minute();
    await monitor();
    expect(await outcomes(sw.correlationId)).toHaveLength(2);
    expect(await events('ops.kill_switch_completed', sw.correlationId)).toHaveLength(1);

    // The manual position is untouched, and its owner can still close it while the switch is engaged.
    expect(await status(m.reportId)).toMatchObject({ report: 'OPEN', position: 'OPEN' });
    expect(await exitOrders(m.reportId)).toEqual([]);
    const exit = await m.client.post(`/paper/reports/${m.reportId}/exit`, exitRequest());
    expect(exit.statusCode, exit.body).toBe(201);
    expect((await status(m.reportId)).report).toBe('CLOSED');
  });

  it('released before the monitor ran: the affected position is still closed, a later one is not', async () => {
    const old = await signalPosition();
    const sw = await setKillSwitch(t.db, true, 'short');
    await setKillSwitch(t.db, false, 'released at once');
    const later = await signalPosition();
    minute();
    await monitor();
    expect(await status(old.reportId)).toMatchObject({ report: 'CLOSED' });
    expect(await status(later.reportId)).toMatchObject({ report: 'OPEN' });
    expect((await outcomes(sw.correlationId)).map((o) => o.entity_id)).toEqual([old.reportId]);
  });

  it('venue failure or no bid: stays open and unrecorded, then closes when the venue is back', async () => {
    const p = await signalPosition();
    const sw = await setKillSwitch(t.db, true, 'outage');
    for (const broken of [
      () => {
        throw new Error('venue down');
      },
      (b: OrderBookSnapshot) => ({ ...b, bids: [] }),
    ]) {
      book = broken;
      minute();
      await monitor();
      expect(await status(p.reportId)).toMatchObject({ report: 'OPEN', position: 'OPEN' });
      expect(await exitOrders(p.reportId)).toEqual([]);
      expect(await outcomes(sw.correlationId)).toHaveLength(0);
    }
    book = null;
    minute();
    await monitor();
    expect(await status(p.reportId)).toMatchObject({ report: 'CLOSED' });
    expect(await outcomes(sw.correlationId)).toHaveLength(1);
  });

  it('a thin bid closes part; the rest is closed by a later pass, with one outcome', async () => {
    const p = await signalPosition();
    const sw = await setKillSwitch(t.db, true, 'thin book');
    book = (b) => ({ ...b, bids: b.bids.slice(0, 1).map((l) => ({ ...l, quantity: '4' })) });
    minute();
    await monitor();
    const part = await status(p.reportId);
    expect(part).toMatchObject({ report: 'OPEN', position: 'OPEN' });
    expect(await exitOrders(p.reportId)).toHaveLength(1);
    expect(await outcomes(sw.correlationId)).toHaveLength(0);
    book = null;
    minute();
    await monitor();
    expect(await status(p.reportId)).toMatchObject({ report: 'CLOSED' });
    expect(await exitOrders(p.reportId)).toHaveLength(2);
    expect(await outcomes(sw.correlationId)).toHaveLength(1);
    const { rows } = await t.db.query<{ bought: string; sold: string }>(
      `SELECT SUM(f.quantity) FILTER (WHERE o.purpose = 'ENTRY')::text AS bought,
              SUM(f.quantity) FILTER (WHERE o.purpose = 'EXIT')::text AS sold
         FROM fills f JOIN orders o ON o.id = f.order_id WHERE o.report_id = $1`,
      [p.reportId],
    );
    expect(dec(rows[0]!.sold).equals(dec(rows[0]!.bought))).toBe(true);
  });
});

describe('repeats, concurrency and failures', () => {
  it('repeated and concurrent activations record one activation and cause one exit', async () => {
    const p = await signalPosition();
    const all = await Promise.all(
      ['one', 'two', 'three'].map((reason) => setKillSwitch(t.db, true, reason)),
    );
    all.push(await setKillSwitch(t.db, true, 'four'));
    expect(all.filter((r) => r.changed)).toHaveLength(1);
    const first = all.find((r) => r.changed)!;
    for (const r of all) expect(r.affectedReportIds).toEqual([p.reportId]);
    for (const r of all) {
      const [e] = await events('ops.kill_switch_engaged', r.correlationId);
      if (r === first) expect(e!.metadata).toHaveProperty('activatedAt');
      else {
        expect(e!.metadata).toMatchObject({ repeatOf: first.correlationId });
        expect(e!.metadata).not.toHaveProperty('activatedAt');
      }
      expect(await affected(r.correlationId)).toHaveLength(r === first ? 1 : 0);
    }
    minute();
    await Promise.all([monitor(), monitor(), monitor()]);
    await setKillSwitch(t.db, true, 'five');
    minute();
    await Promise.all([monitor(), monitor()]);
    expect(await status(p.reportId)).toMatchObject({ report: 'CLOSED' });
    expect(await exitOrders(p.reportId)).toEqual(['FILLED']);
    expect(await outcomes(first.correlationId)).toHaveLength(1);
    expect(await events('ops.kill_switch_completed', first.correlationId)).toHaveLength(1);
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM audit_events WHERE entity_id = $1 AND action = 'ops.kill_switch_position_outcome'`,
        [p.reportId],
      ),
    ).toBe(1);
  });

  it('a position still open at a second activation gets an outcome for each, and one exit', async () => {
    const p = await signalPosition();
    const one = await setKillSwitch(t.db, true, 'first');
    await setKillSwitch(t.db, false, 'between');
    const two = await setKillSwitch(t.db, true, 'second');
    expect(two.changed).toBe(true);
    minute();
    await monitor();
    expect(await exitOrders(p.reportId)).toEqual(['FILLED']);
    for (const a of [one, two]) expect(await outcomes(a.correlationId)).toHaveLength(1);
  });

  it('an activation that fails part-way changes nothing and can be repeated', async () => {
    const p = await signalPosition();
    await expect(
      setKillSwitch(failingAt(t.db, 'ops.kill_switch_engaged","system_control'), true, 'crash'),
    ).rejects.toThrow('injected failure');
    const { rows } = await t.db.query(`SELECT engaged FROM system_controls`);
    expect(rows[0].engaged).toBe(false);
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM audit_events WHERE entity_id = $1 AND action = 'ops.kill_switch_position_affected'`,
        [p.reportId],
      ),
    ).toBe(0);
    const sw = await setKillSwitch(t.db, true, 'again');
    expect(sw).toMatchObject({ changed: true, affectedReportIds: [p.reportId] });
  });

  it('a crash while recording outcomes records none; the next attempt records each once', async () => {
    const p = await signalPosition();
    const sw = await setKillSwitch(t.db, true, 'outcome crash');
    // The owner closes it before the monitor does: an exit, whoever asked for it.
    expect(
      (await p.client.post(`/paper/reports/${p.reportId}/exit`, exitRequest())).statusCode,
    ).toBe(201);
    await expect(
      recordKillSwitchOutcomes(failingAt(t.db, 'ops.kill_switch_completed","system_control')),
    ).rejects.toThrow('injected failure');
    expect(await outcomes(sw.correlationId)).toHaveLength(0);
    const n = await Promise.all([1, 2, 3].map(() => recordKillSwitchOutcomes(t.db)));
    expect(n.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await outcomes(sw.correlationId)).toHaveLength(1);
    expect(await events('ops.kill_switch_completed', sw.correlationId)).toHaveLength(1);
  });

  it('a missing switch row blocks entries and is reported, not repaired', async () => {
    const u = await registeredClient(t.app);
    await withTransaction(admin, (tx) => tx.query(`DELETE FROM system_controls`));
    try {
      expect((await u.client.post('/paper/entries', probabilityEntry())).statusCode).toBe(409);
      await expect(setKillSwitch(t.db, false, 'no row')).rejects.toMatchObject({
        code: 'CONTROL_ROW_MISSING',
      });
    } finally {
      await admin.query(
        `INSERT INTO system_controls (key, engaged, reason) VALUES ('KILL_SWITCH', false, '')`,
      );
    }
  });
});

// Last: these move the shared signal and its proposition into final states.
describe('expired signals and settlement', () => {
  it('an expired signal keeps its position under the normal rules, and loses it to the switch', async () => {
    const exits = await signalPosition();
    const settles = await signalPosition();
    await expireSignals(t.db, new Date(T0.getTime() + 7 * 3600_000));
    const { rows } = await t.db.query(`SELECT state FROM signals WHERE signal_id = $1`, [
      action.signal_id,
    ]);
    expect(rows[0].state).toBe('EXPIRED');
    minute();
    await monitor();
    expect(await status(exits.reportId)).toMatchObject({ report: 'OPEN' });

    const sw = await setKillSwitch(t.db, true, 'expired signal');
    expect((await affected(sw.correlationId))[0]!.metadata.signalState).toBe('EXPIRED');
    // One closes on the venue's bid; for the other the venue stays silent until its market settles.
    let calls = 0;
    book = (b) => {
      calls += 1;
      if (calls > 2) throw new Error('venue down');
      return b;
    };
    minute();
    await monitor();
    const states = await Promise.all([exits, settles].map((p) => status(p.reportId)));
    expect(states.map((s) => s.report).sort()).toEqual(['CLOSED', 'OPEN']);
    expect(await outcomes(sw.correlationId)).toHaveLength(1);
    expect(await events('ops.kill_switch_completed', sw.correlationId)).toHaveLength(0);

    await settlePropositions(t.db, new Date('2027-03-31T16:06:00Z'));
    await monitor();
    const out = await outcomes(sw.correlationId);
    expect(out).toHaveLength(2);
    const settled = out.find((o) => o.metadata.endedBy === 'SETTLEMENT')!;
    const s = await status(settled.entity_id);
    expect(s).toMatchObject({ report: 'SETTLED', position: 'CLOSED' });
    expect(settled.metadata).toMatchObject({ reportStatus: 'SETTLED', realizedPnl: s.pnl });
    expect(settled.metadata.settlement).toMatchObject({
      outcome: expect.stringMatching(/^(YES|NO)$/),
      payout: expect.any(String),
    });
    expect(
      await count(t.db, `SELECT count(*) AS n FROM paper_settlements WHERE report_id = $1`, [
        settled.entity_id,
      ]),
    ).toBe(1);
    expect(await exitOrders(settled.entity_id)).toEqual([]);
    expect(await events('ops.kill_switch_completed', sw.correlationId)).toHaveLength(1);
  });
});
