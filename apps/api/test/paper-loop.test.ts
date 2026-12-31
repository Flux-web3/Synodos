import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dec, type SimulationResult } from '@synodos/domain';
import type { MarketDataProvider } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import {
  claimJobs,
  MAX_DEFERS,
  runClaimedJob,
  runWorkerOnce,
  type JobContext,
  type JobRow,
} from '../src/intel/jobs';
import { retryDeadJobs } from '../src/intel/ops';
import { createIntelUniverse } from '../src/intel/universe';
import { settleMarket } from '../src/loop/marketSettlement';
import {
  appendResolutionEvent,
  effectiveResolution,
  lockMarketResolution,
  resolutionHistory,
  resolutionLockKey,
  resolveFromSyntheticProvider,
} from '../src/loop/resolution';
import { PaperExecutionEngine, type ExecutionPort } from '../src/trading/execution';
import { reconcileStaleOrders } from '../src/trading/reconciler';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  Client,
  FIXED_NOW,
  count,
  exitRequest,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

/**
 * Build 6 — close the paper loop: forecasts (SYN-22) → durable execution (SYN-56) → SYNTHETIC resolution
 * (SYN-32) → settlement and corrections (SYN-52) → scoring (SYN-24). Runs on its own database because it
 * resolves markets that other test files trade on.
 */
const DB_URL = isolatedUrl(TEST_DATABASE_URL, 'loop');
const ADMIN_URL = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'loop');
let clock = new Date(FIXED_NOW);
const now = () => clock;
let t: TestContext;
let admin: Db;

beforeAll(async () => {
  t = await makeApp({ now, env: { DATABASE_URL: DB_URL, INTEL_PIPELINE_MODE: 'off' } });
  admin = createPool(testConfig({ DATABASE_URL: ADMIN_URL }));
});
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

const handlers = () => t.app.intel.handlers;
async function drain(db: Db = t.db, kinds?: JobRow['kind'][], h = handlers()) {
  let total = 0;
  for (let i = 0; i < 50; i += 1) {
    const r = await runWorkerOnce(db, h, clock, { limit: 50, kinds, clock: now });
    total += r.claimed;
    if (r.claimed === 0) break;
  }
  return total;
}
async function resolve(
  marketId: string,
  status: 'RESOLVED' | 'VOID' | 'DISPUTED',
  outcomeId: string | null,
  supersedes: string | null = null,
) {
  const { event } = await appendResolutionEvent(
    t.db,
    {
      marketId,
      status,
      outcomeId,
      source: 'SYNTHETIC_FIXTURE',
      evidenceRef: `test-fixture:${marketId}`,
      supersedesEventId: supersedes,
      dedupeKey: `test:${randomUUID()}`,
      recordedBy: 'test',
      resolvedAt: clock,
    },
    clock,
  );
  return event.event_id;
}
const sumLedger = async (reportId: string) => {
  const { rows } = await t.db.query<{ amount: string; realized: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS amount, COALESCE(SUM(realized_pnl), 0)::text AS realized
       FROM ledger_entries WHERE report_id = $1`,
    [reportId],
  );
  return { amount: dec(rows[0]!.amount), realized: dec(rows[0]!.realized) };
};
const position = async (reportId: string) =>
  (
    await t.db.query<{
      status: string;
      quantity: string;
      cost_basis: string;
      realized_pnl: string;
    }>(
      `SELECT status, quantity::text, cost_basis::text, realized_pnl::text FROM positions WHERE report_id = $1`,
      [reportId],
    )
  ).rows[0]!;
const reportStatus = async (reportId: string) =>
  (
    await t.db.query<{ status: string }>(`SELECT status FROM trade_reports WHERE id = $1`, [
      reportId,
    ])
  ).rows[0]!.status;
const cash = async (userId: string) =>
  dec(
    (
      await t.db.query<{ c: string }>(
        `SELECT COALESCE(SUM(amount), 0)::text AS c FROM ledger_entries WHERE user_id = $1`,
        [userId],
      )
    ).rows[0]!.c,
  );
const entry = (c: Client, marketId: string, extra: Record<string, unknown> = {}) =>
  c.post('/paper/entries', probabilityEntry({ marketId, ...extra }));
const forecastBody = (marketId: string, p: string, extra: Record<string, unknown> = {}) => ({
  idempotencyKey: randomUUID(),
  marketId,
  outcomeId: 'yes',
  probabilityYes: p,
  ...extra,
});

// ---------------------------------------------------------------------------------------------------
describe('A. immutable forecasts (SYN-22)', () => {
  it('captures at the explicit boundary, idempotently; a different request under the same key is 409', async () => {
    const { client } = await registeredClient(t.app);
    const body = forecastBody('mock-helix-launch-q2-2027', '0.35', {
      uncertaintyLow: '0.3',
      uncertaintyHigh: '0.4',
      evidenceIds: ['ev-1'],
    });
    const a = await client.post('/forecasts', body);
    expect(a.statusCode).toBe(201);
    const f = a.json().forecast;
    expect(f).toMatchObject({
      probabilityYes: '0.35',
      probabilityNo: '0.65',
      source: 'PROBABILITY_WORKSPACE',
      forecastType: 'USER_ESTIMATE',
      dataClass: 'SYNTHETIC',
      immutable: true,
      active: true,
      evidenceIds: ['ev-1'],
    });
    expect(f.marketSnapshotId).toBeTruthy();
    expect(f.marketProbability).not.toBeNull(); // decision-time midpoint baseline
    expect(Date.parse(f.expiresAt) - Date.parse(f.createdAt)).toBe(24 * 3600 * 1000);
    // Re-render / double-submit with the same key: same forecast, nothing new.
    const b = await client.post('/forecasts', body);
    expect(b.statusCode).toBe(200);
    expect(b.json().forecast.id).toBe(f.id);
    const c = await client.post('/forecasts', { ...body, probabilityYes: '0.36' });
    expect(c.statusCode).toBe(409);
    expect((await client.get('/forecasts')).json().items.map((x: { id: string }) => x.id)).toEqual([
      f.id,
    ]);
  });

  it.each([['NaN'], ['Infinity'], ['-Infinity'], ['1e-1'], ['1.5'], ['-0.1'], ['0.123456789']])(
    'rejects probabilityYes %j',
    async (p) => {
      const { client } = await registeredClient(t.app);
      const r = await client.post('/forecasts', forecastBody('mock-helix-launch-q2-2027', p));
      expect(r.statusCode).toBe(422);
    },
  );

  it('rejects numbers, an inexact complement and a non-containing interval', async () => {
    const { client } = await registeredClient(t.app);
    const m = 'mock-helix-launch-q2-2027';
    expect(
      (await client.post('/forecasts', forecastBody(m, 0.5 as unknown as string))).statusCode,
    ).toBe(400);
    expect(
      (await client.post('/forecasts', forecastBody(m, '0.3', { probabilityNo: '0.6' })))
        .statusCode,
    ).toBe(422);
    expect(
      (
        await client.post(
          '/forecasts',
          forecastBody(m, '0.3', { uncertaintyLow: '0.4', uncertaintyHigh: '0.5' }),
        )
      ).statusCode,
    ).toBe(422);
    expect(
      (await client.post('/forecasts', forecastBody(m, '0.3', { ttlSeconds: 10 }))).statusCode,
    ).toBe(422);
  });

  it('the database itself refuses NaN, Infinity, a non-complementary pair and any rewrite', async () => {
    const { client, userId } = await registeredClient(t.app);
    const f = (
      await client.post('/forecasts', forecastBody('mock-helix-launch-q2-2027', '0.4'))
    ).json().forecast;
    const insert = (pYes: string, pNo: string) =>
      admin.query(
        `INSERT INTO user_forecasts (id, user_id, idempotency_key, market_id, outcome_id, probability_yes, probability_no,
           forecast_type, source, model_id, model_version, request_hash, category, horizon_seconds, data_class, created_at, expires_at)
         VALUES (gen_random_uuid(), $1, gen_random_uuid(), 'mock-helix-launch-q2-2027', 'yes', $2::numeric, $3::numeric,
           'USER_ESTIMATE', 'PROBABILITY_WORKSPACE', 'm', '1', repeat('a', 64), 'x', 1, 'SYNTHETIC', now(), now() + interval '1 hour')`,
        [userId, pYes, pNo],
      );
    for (const [y, n] of [
      ['NaN', '0'],
      ['Infinity', '0'],
      ['0.3', '0.6'],
      ['1.1', '-0.1'],
    ])
      // CHECK violation (23514), or numeric overflow (22003) for Infinity in numeric(12,8): both refuse.
      await expect(insert(y!, n!)).rejects.toSatisfy(
        (e: { code?: string }) => e.code === '23514' || e.code === '22003',
      );
    // Runtime role: no UPDATE/DELETE privilege at all. Owner: refused by the append-only trigger.
    await expect(
      t.db.query(`UPDATE user_forecasts SET probability_yes = 0.9 WHERE id = $1`, [f.id]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      t.db.query(`DELETE FROM user_forecasts WHERE id = $1`, [f.id]),
    ).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      admin.query(`UPDATE user_forecasts SET probability_yes = 0.9 WHERE id = $1`, [f.id]),
    ).rejects.toMatchObject({ code: '23001' });
    // CASCADE gets past the foreign-key refusal so the statement-level truncate guard itself is reached.
    await expect(admin.query(`TRUNCATE user_forecasts CASCADE`)).rejects.toMatchObject({
      code: '23001',
    });
  });

  it('an entry authorized by a forecast links it; an expired forecast cannot authorize, a foreign one is 404', async () => {
    const a = await registeredClient(t.app);
    const b = await registeredClient(t.app);
    const m = 'mock-arvenia-election-2027';
    const f = (
      await a.client.post('/forecasts', forecastBody(m, '0.60', { ttlSeconds: 60 }))
    ).json().forecast;
    const prob = {
      value: '0.60',
      source: 'USER_ESTIMATE',
      uncertaintyLow: null,
      uncertaintyHigh: null,
    };
    // Another user cannot see or use it.
    expect((await b.client.get(`/forecasts/${f.id}`)).statusCode).toBe(404);
    expect((await entry(b.client, m, { forecastId: f.id, probability: prob })).statusCode).toBe(
      404,
    );
    // Probability must match the forecast.
    const mismatch = await entry(a.client, m, {
      forecastId: f.id,
      probability: { ...prob, value: '0.61' },
    });
    expect(mismatch.statusCode).toBe(422);
    const ok = await entry(a.client, m, { forecastId: f.id, probability: prob });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().forecastId).toBe(f.id);
    const { rows } = await t.db.query<{ forecast_id: string }>(
      `SELECT forecast_id FROM trade_reports WHERE id = $1`,
      [ok.json().reportId],
    );
    expect(rows[0]!.forecast_id).toBe(f.id);
    // 60 s later the forecast is expired: no new entry, but it is still readable (and scoreable).
    clock = new Date(clock.getTime() + 60_000);
    try {
      const late = await entry(a.client, m, { forecastId: f.id, probability: prob });
      expect(late.statusCode).toBe(422);
      expect(late.json().error.details.reasonCodes).toEqual(['FORECAST_EXPIRED']);
      const got = (await a.client.get(`/forecasts/${f.id}`)).json().forecast;
      expect(got.active).toBe(false);
    } finally {
      clock = new Date(FIXED_NOW);
    }
  });

  it('a probability entry without a forecastId captures exactly one PAPER_ENTRY forecast, even when replayed', async () => {
    const { client, userId } = await registeredClient(t.app);
    const body = probabilityEntry({ marketId: 'mock-arvenia-election-2027', quantity: '10' });
    const first = await client.post('/paper/entries', body);
    expect(first.statusCode).toBe(201);
    const again = await client.post('/paper/entries', body);
    expect(again.statusCode).toBe(200);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM user_forecasts WHERE user_id = $1`, [userId]),
    ).toBe(1);
    const { rows } = await t.db.query<{
      source: string;
      probability_yes: string;
      uncertainty_low: string;
    }>(
      `SELECT source, probability_yes::text, uncertainty_low::text FROM user_forecasts WHERE user_id = $1`,
      [userId],
    );
    expect(rows[0]).toEqual({
      source: 'PAPER_ENTRY',
      probability_yes: '0.60000000',
      uncertainty_low: '0.50000000',
    });
  });
});

// ---------------------------------------------------------------------------------------------------
describe('B. durable paper execution (SYN-56)', () => {
  async function workerApp(execution?: ExecutionPort, deadlineMs?: string) {
    return makeApp({
      now,
      ...(execution ? { execution } : {}),
      env: {
        DATABASE_URL: DB_URL,
        INTEL_PIPELINE_MODE: 'worker',
        ...(deadlineMs ? { ORDER_AUTHORIZED_TTL_MS: deadlineMs } : {}),
      },
    });
  }
  const jobFor = async (db: Db, orderId: string) =>
    (
      await db.query<{
        id: string;
        status: string;
        attempts: number;
        last_error_category: string | null;
      }>(`SELECT id::text, status, attempts, last_error_category FROM jobs WHERE dedupe_key = $1`, [
        `paper-exec:${orderId}`,
      ])
    ).rows[0];
  const fills = (orderId: string) =>
    count(t.db, `SELECT count(*) AS n FROM fills WHERE order_id = $1`, [orderId]);
  const ledgerRows = (orderId: string) =>
    count(t.db, `SELECT count(*) AS n FROM ledger_entries WHERE order_id = $1`, [orderId]);
  const events = (reportId: string) =>
    count(t.db, `SELECT count(*) AS n FROM trade_report_events WHERE report_id = $1`, [reportId]);

  it('the API only records a durable intent (202); the worker executes it exactly once', async () => {
    const w = await workerApp();
    try {
      const { client, userId } = await registeredClient(w.app);
      const r = await entry(client, 'mock-mockcoin-100k-2027');
      expect(r.statusCode).toBe(202);
      expect(r.json()).toMatchObject({ execution: 'QUEUED', reportStatus: 'PENDING_EXECUTION' });
      const { orderId, reportId } = r.json();
      expect((await jobFor(w.db, orderId))!.status).toBe('QUEUED');
      expect(await fills(orderId)).toBe(0);
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      expect((await jobFor(w.db, orderId))!.status).toBe('SUCCEEDED');
      expect(await reportStatus(reportId)).toBe('OPEN');
      const n = await fills(orderId);
      expect(n).toBeGreaterThan(0);
      const l = await ledgerRows(orderId);
      const e = await events(reportId);
      // Replaying the request is a replay, and a second drain finds nothing to do.
      expect(
        (await entry(client, 'mock-mockcoin-100k-2027', { idempotencyKey: r.json().orderId }))
          .statusCode,
      ).not.toBe(500);
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      expect([await fills(orderId), await ledgerRows(orderId), await events(reportId)]).toEqual([
        n,
        l,
        e,
      ]);
      expect((await client.get(`/reports/${reportId}`)).json().integrity.status).toBe('VERIFIED');
      expect(userId).toBeTruthy();
    } finally {
      await w.close();
    }
  });

  it('a failed authorization transaction leaves no job (transactional enqueue)', async () => {
    const before = await count(
      t.db,
      `SELECT count(*) AS n FROM jobs WHERE kind = 'EXECUTE_PAPER_ORDER'`,
    );
    const { client } = await registeredClient(t.app);
    // FOK for more than the book can fill is rejected by risk before Transaction A: no order, no job.
    const r = await entry(client, 'mock-mockcoin-100k-2027', {
      quantity: '100000000',
      timeInForce: 'FOK',
    });
    expect(r.statusCode).toBe(422);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM jobs WHERE kind = 'EXECUTE_PAPER_ORDER'`),
    ).toBe(before);
  });

  it('crash BEFORE processing: the lease expires, another worker reclaims and executes once', async () => {
    const w = await workerApp();
    try {
      const { client } = await registeredClient(w.app);
      const { orderId } = (await entry(client, 'mock-mockcoin-100k-2027')).json();
      const job = await jobFor(w.db, orderId);
      const [claimed] = await claimJobs(w.db, 'doomed-worker', 1, clock, {
        ids: [job!.id],
        leaseMs: 5_000,
      });
      expect(claimed!.attempts).toBe(1); // ...and the worker dies here: no handler, no ack
      clock = new Date(clock.getTime() + 6_000);
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      const after = await jobFor(w.db, orderId);
      expect(after).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
      expect(await fills(orderId)).toBeGreaterThan(0);
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });

  it('crash DURING processing (recording fails once): rolled back, retried, one set of fills', async () => {
    let calls = 0;
    const flaky: ExecutionPort = {
      mode: 'PAPER',
      execute: async (args): Promise<SimulationResult> => {
        calls += 1;
        const r = await new PaperExecutionEngine().execute(args);
        // First attempt produces an unrecordable result (fills.sequence must be > 0): the transaction
        // aborts after some writes, exactly like a crash mid-transaction.
        return calls === 1 ? { ...r, fills: r.fills.map((f) => ({ ...f, sequence: 0 })) } : r;
      },
    };
    const w = await workerApp(flaky);
    try {
      const { client } = await registeredClient(w.app);
      const { orderId, reportId } = (await entry(client, 'mock-mockcoin-100k-2027')).json();
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      expect(await jobFor(w.db, orderId)).toMatchObject({ status: 'QUEUED', attempts: 1 });
      expect(await fills(orderId)).toBe(0);
      expect(await ledgerRows(orderId)).toBe(0);
      clock = new Date(clock.getTime() + 6_000); // past the 5 s backoff, within the deadline
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      expect(await jobFor(w.db, orderId)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
      expect(calls).toBe(2);
      const ev = await t.db.query<{ event_type: string }>(
        `SELECT event_type FROM trade_report_events WHERE report_id = $1 AND event_type = 'TradeReportFirstFill'`,
        [reportId],
      );
      expect(ev.rows).toHaveLength(1);
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });

  it('crash AFTER commit but before acknowledgement: the re-delivery is a no-op (no duplicate effects)', async () => {
    const w = await workerApp();
    try {
      const { client } = await registeredClient(w.app);
      const { orderId, reportId } = (await entry(client, 'mock-mockcoin-100k-2027')).json();
      const job = await jobFor(w.db, orderId);
      const [claimed] = await claimJobs(w.db, 'w1', 1, clock, { ids: [job!.id], leaseMs: 5_000 });
      // Run the real handler with an acknowledgement that is lost (the process dies after the commit).
      const ctx: JobContext = {
        job: claimed!,
        workerId: 'w1',
        now,
        signal: new AbortController().signal,
        fence: async () => undefined,
        complete: async () => undefined, // effects commit; the ack never happens
      };
      await w.app.intel.handlers.EXECUTE_PAPER_ORDER!(claimed!, ctx);
      const n = await fills(orderId);
      const l = await ledgerRows(orderId);
      const e = await events(reportId);
      expect(n).toBeGreaterThan(0);
      expect((await jobFor(w.db, orderId))!.status).toBe('RUNNING');
      clock = new Date(clock.getTime() + 6_000); // lease expired: reclaimed
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      expect(await jobFor(w.db, orderId)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
      expect([await fills(orderId), await ledgerRows(orderId), await events(reportId)]).toEqual([
        n,
        l,
        e,
      ]);
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });

  it('a stale worker whose lease was taken over can never commit (fence)', async () => {
    const w = await workerApp();
    try {
      const { client } = await registeredClient(w.app);
      const { orderId } = (await entry(client, 'mock-mockcoin-100k-2027')).json();
      const job = await jobFor(w.db, orderId);
      const [stale] = await claimJobs(w.db, 'stale', 1, clock, { ids: [job!.id], leaseMs: 5_000 });
      clock = new Date(clock.getTime() + 6_000);
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers); // the new owner executes
      const n = await fills(orderId);
      // The stale owner now runs with its old token: fence/ack refuse, nothing is written twice.
      const out = await runClaimedJob(
        w.db,
        w.app.intel.handlers,
        stale!,
        'stale',
        now,
        5_000,
        1_000,
      );
      expect(out).toBe('STALE'); // order no longer AUTHORIZED → no-op; its stale ack is refused...
      expect(await fills(orderId)).toBe(n);
      expect((await jobFor(w.db, orderId))!.attempts).toBe(2); // ...and the job row is the new owner's
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });

  it('exhausted retries are DEAD and visible; the reconciler then releases the reservation', async () => {
    const broken: ExecutionPort = {
      mode: 'PAPER',
      execute: async (args) => {
        const r = await new PaperExecutionEngine().execute(args);
        return { ...r, fills: r.fills.map((f) => ({ ...f, sequence: 0 })) };
      },
    };
    const w = await workerApp(broken, '3600000'); // long deadline: retries, not expiry, end it
    try {
      const { client, userId } = await registeredClient(w.app);
      const { orderId, reportId } = (await entry(client, 'mock-mockcoin-100k-2027')).json();
      for (let i = 0; i < 6; i += 1) {
        await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
        clock = new Date(clock.getTime() + 301_000); // beyond the max backoff
      }
      const job = await jobFor(w.db, orderId);
      expect(job).toMatchObject({ status: 'DEAD', attempts: 5, last_error_category: 'DB_23514' });
      expect(await fills(orderId)).toBe(0);
      expect(await reportStatus(reportId)).toBe('PENDING_EXECUTION');
      // The reconciler compares the database's own updated_at (real time) with its `now`.
      const r = await reconcileStaleOrders(w.db, {
        now: new Date(Date.now() + 120_000),
        authorizedTtlMs: 60_000,
        unknownTtlMs: 60_000,
      });
      expect(r.expired).toContain(orderId);
      expect(await reportStatus(reportId)).toBe('CANCELLED');
      expect((await cash(userId)).equals(dec('10000'))).toBe(true);
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });

  it('past the execution deadline the job expires the order instead of filling a stale book', async () => {
    const w = await workerApp();
    try {
      const { client, userId } = await registeredClient(w.app);
      const { orderId, reportId } = (await entry(client, 'mock-mockcoin-100k-2027')).json();
      clock = new Date(clock.getTime() + 61_000);
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      const { rows } = await w.db.query<{
        status: string;
        cancel_reason: string;
        reserved_amount: string;
      }>(`SELECT status, cancel_reason, reserved_amount::text FROM orders WHERE id = $1`, [
        orderId,
      ]);
      expect(rows[0]).toMatchObject({
        status: 'EXPIRED',
        cancel_reason: 'EXECUTION_DEADLINE_PASSED',
      });
      expect(dec(rows[0]!.reserved_amount).isZero()).toBe(true);
      expect(await reportStatus(reportId)).toBe('CANCELLED');
      expect(await fills(orderId)).toBe(0);
      expect((await cash(userId)).equals(dec('10000'))).toBe(true);
      expect((await jobFor(w.db, orderId))!.status).toBe('SUCCEEDED');
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });

  it('independent workers racing over many orders execute each exactly once', async () => {
    const w = await workerApp();
    try {
      const orders: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const { client } = await registeredClient(w.app);
        orders.push(
          (await entry(client, 'mock-mockcoin-100k-2027', { quantity: '10' })).json().orderId,
        );
      }
      await Promise.all(
        ['a', 'b', 'c', 'd'].map((id) =>
          runWorkerOnce(w.db, w.app.intel.handlers, clock, {
            workerId: `racer-${id}`,
            limit: 6,
            concurrency: 3,
            kinds: ['EXECUTE_PAPER_ORDER'],
          }),
        ),
      );
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      const { rows } = await w.db.query<{ order_id: string; seqs: number; distinct_seqs: number }>(
        `SELECT order_id, count(*)::int AS seqs, count(DISTINCT sequence)::int AS distinct_seqs
           FROM fills WHERE order_id = ANY ($1::uuid[]) GROUP BY order_id`,
        [orders],
      );
      expect(rows).toHaveLength(12);
      for (const r of rows) expect(r.seqs).toBe(r.distinct_seqs);
      const { rows: st } = await w.db.query<{ status: string; n: number }>(
        `SELECT status, count(*)::int AS n FROM jobs WHERE dedupe_key = ANY ($1) GROUP BY status`,
        [orders.map((o) => `paper-exec:${o}`)],
      );
      expect(st).toEqual([{ status: 'SUCCEEDED', n: 12 }]);
    } finally {
      await w.close();
    }
  });

  it('the expedited path cannot exceed the queue capacity (fairness invariant preserved)', async () => {
    const w = await workerApp();
    const exp = await makeApp({ now, env: { DATABASE_URL: DB_URL, INTEL_PIPELINE_MODE: 'off' } });
    try {
      const { client: wc } = await registeredClient(w.app);
      const held = (await entry(wc, 'mock-mockcoin-100k-2027', { quantity: '5' })).json().orderId;
      await admin.query(
        `INSERT INTO queue_limits (queue, max_running) VALUES ('paper:exec', 1)
         ON CONFLICT (queue) DO UPDATE SET max_running = 1`,
      );
      // One execution job holds the queue's single slot.
      const job = await jobFor(w.db, held);
      await claimJobs(w.db, 'slot-holder', 1, clock, { ids: [job!.id], leaseMs: 60_000 });
      const { client } = await registeredClient(exp.app);
      const r = await entry(client, 'mock-mockcoin-100k-2027', { quantity: '5' });
      expect(r.statusCode).toBe(202); // durable and queued, NOT executed past the limit
      expect(r.json().execution).toBe('QUEUED');
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM jobs WHERE queue = 'paper:exec' AND status = 'RUNNING' AND locked_until >= $1`,
        [clock.toISOString()],
      );
      expect(rows[0]!.n).toBe(1);
    } finally {
      await admin.query(`DELETE FROM queue_limits WHERE queue = 'paper:exec'`);
      clock = new Date(clock.getTime() + 61_000);
      await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers); // clean up: both expire past the deadline
      clock = new Date(FIXED_NOW);
      await exp.close();
      await w.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------
describe('C. SYNTHETIC resolution and settlement (SYN-32, SYN-52)', () => {
  async function openPosition(marketId: string, outcomeId = 'yes', quantity = '100') {
    const u = await registeredClient(t.app);
    const r = await entry(u.client, marketId, {
      outcomeId,
      quantity,
      limitPrice: '0.95',
      // A high estimate so both sides clear the net-edge floor against these synthetic books.
      probability: {
        value: '0.97',
        source: 'USER_ESTIMATE',
        uncertaintyLow: null,
        uncertaintyHigh: null,
      },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().reportStatus).toBe('OPEN');
    return { ...u, reportId: r.json().reportId as string };
  }
  async function reconciled(reportId: string, userId: string) {
    const l = await sumLedger(reportId);
    const p = await position(reportId);
    const { rows: corr } = await t.db.query<{ c: string }>(
      `SELECT COALESCE(SUM(realized_pnl_delta), 0)::text AS c FROM market_settlements WHERE report_id = $1 AND kind = 'CORRECTION'`,
      [reportId],
    );
    // Accounting identities: Σ ledger(report) = report realized P&L = final position realized P&L +
    // Σ post-settlement corrections (the CLOSED position itself is final); Σ ledger realized_pnl agrees;
    // the user's cash = deposit + Σ ledger(report) (one report per user here).
    const realized = dec(p.realized_pnl).plus(dec(corr[0]!.c));
    expect(l.amount.equals(realized)).toBe(true);
    expect(l.realized.equals(realized)).toBe(true);
    const total = await cash(userId);
    expect(total.minus(dec('10000')).equals(l.amount)).toBe(true);
    return { ledger: l, position: p };
  }

  it('RESOLVED: the winner is paid quantity × 1, the loser realizes its cost; report SETTLED; one ledger row each', async () => {
    const m = 'syn-syn-40-mar27';
    const win = await openPosition(m, 'yes');
    const lose = await openPosition(m, 'no');
    const winBasis = await position(win.reportId);
    const loseBasis = await position(lose.reportId);
    const eventId = await resolve(m, 'RESOLVED', 'yes');
    await drain();
    expect(await reportStatus(win.reportId)).toBe('SETTLED');
    expect(await reportStatus(lose.reportId)).toBe('SETTLED');
    const w = await reconciled(win.reportId, win.userId);
    const l = await reconciled(lose.reportId, lose.userId);
    expect(w.position).toMatchObject({ status: 'CLOSED' });
    expect(
      dec(w.position.realized_pnl).equals(dec(winBasis.quantity).minus(dec(winBasis.cost_basis))),
    ).toBe(true);
    expect(dec(l.position.realized_pnl).equals(dec(loseBasis.cost_basis).negated())).toBe(true);
    const { rows } = await t.db.query<{ n: number; amount: string }>(
      `SELECT count(*)::int AS n, sum(amount)::text AS amount FROM ledger_entries WHERE report_id = $1 AND entry_type = 'SETTLEMENT'`,
      [lose.reportId],
    );
    expect(rows[0]!.n).toBe(1); // a losing settlement still posts its (zero-cash) realized loss
    expect(dec(rows[0]!.amount).isZero()).toBe(true);
    const timeline = (await win.client.get(`/reports/${win.reportId}`)).json();
    expect(timeline.timeline.map((e: { event_type: string }) => e.event_type)).toContain(
      'TradeReportSettled',
    );
    expect(timeline.integrity.status).toBe('VERIFIED');
    // Duplicate delivery of the same settlement job: nothing changes.
    await admin.query(
      `UPDATE jobs SET status = 'QUEUED', attempts = 0, run_after = $2, lease_token = NULL WHERE dedupe_key = $1`,
      [`settle-market:${eventId}`, clock.toISOString()],
    );
    await drain();
    await reconciled(win.reportId, win.userId);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM market_settlements WHERE market_id = $1`, [m]),
    ).toBe(2);
  });

  it('VOID refunds the cost basis: realized 0, the report nets to exactly zero', async () => {
    const m = 'syn-mck-1550-mar27';
    const h = await openPosition(m, 'yes');
    await resolve(m, 'VOID', null);
    await drain();
    expect(await reportStatus(h.reportId)).toBe('SETTLED');
    const r = await reconciled(h.reportId, h.userId);
    expect(r.ledger.amount.isZero()).toBe(true);
    expect((await cash(h.userId)).equals(dec('10000'))).toBe(true);
  });

  it('DISPUTED fails closed: nothing settled, position preserved, RESOLUTION_REVIEW; the determination then settles', async () => {
    const m = 'syn-mck-below-1300-mar27';
    const h = await openPosition(m, 'yes');
    const before = await position(h.reportId);
    const d = await resolve(m, 'DISPUTED', null);
    await drain();
    expect(await reportStatus(h.reportId)).toBe('RESOLUTION_REVIEW');
    expect(await position(h.reportId)).toEqual(before);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM market_settlements WHERE report_id = $1`, [
        h.reportId,
      ]),
    ).toBe(0);
    // No exit and no new entry on a market with a resolution event.
    expect(
      (await h.client.post(`/paper/reports/${h.reportId}/exit`, exitRequest())).statusCode,
    ).toBe(409);
    expect((await entry(h.client, m)).statusCode).toBe(422);
    await resolve(m, 'RESOLVED', 'no', d);
    await drain();
    expect(await reportStatus(h.reportId)).toBe('SETTLED');
    await reconciled(h.reportId, h.userId);
  });

  it('a correction after settlement posts only a compensating entry; history is preserved; disputes move no money', async () => {
    const m = 'syn-synz-25-mar27';
    const h = await openPosition(m, 'yes', '50');
    const basis = await position(h.reportId);
    const qty = dec(basis.quantity);
    const e1 = await resolve(m, 'RESOLVED', 'yes');
    await drain();
    const paid1 = await sumLedger(h.reportId);
    // Correction: the outcome was actually NO.
    const e2 = await resolve(m, 'RESOLVED', 'no', e1);
    await drain();
    expect(await reportStatus(h.reportId)).toBe('SETTLED');
    const paid2 = await sumLedger(h.reportId);
    expect(paid1.amount.minus(paid2.amount).equals(qty)).toBe(true); // − quantity × 1 compensating
    await reconciled(h.reportId, h.userId);
    // Dispute after settlement: a REVIEW record, no cash.
    const e3 = await resolve(m, 'DISPUTED', null, e2);
    await drain();
    expect((await sumLedger(h.reportId)).amount.equals(paid2.amount)).toBe(true);
    // Determination: VOID → refund the frozen cost basis in total.
    await resolve(m, 'VOID', null, e3);
    await drain();
    const r = await reconciled(h.reportId, h.userId);
    expect(r.ledger.amount.isZero()).toBe(true);
    const { rows } = await t.db.query<{ kind: string; entry_type: string | null }>(
      `SELECT s.kind, l.entry_type FROM market_settlements s LEFT JOIN ledger_entries l ON l.id = s.ledger_entry_id
        WHERE s.report_id = $1 ORDER BY s.id`,
      [h.reportId],
    );
    expect(rows).toEqual([
      { kind: 'SETTLEMENT', entry_type: 'SETTLEMENT' },
      { kind: 'CORRECTION', entry_type: 'ADJUSTMENT' },
      { kind: 'REVIEW', entry_type: null },
      { kind: 'CORRECTION', entry_type: 'ADJUSTMENT' },
    ]);
    const types = (await h.client.get(`/reports/${h.reportId}`))
      .json()
      .timeline.map((e: { event_type: string }) => e.event_type);
    expect(types.filter((x: string) => x === 'TradeReportSettlementCorrected')).toHaveLength(2);
    expect(types).toContain('TradeReportResolutionReview');
    const chain = (await h.client.get(`/markets/${m}/resolution`)).json();
    expect(chain.history.map((e: { status: string }) => e.status)).toEqual([
      'RESOLVED',
      'RESOLVED',
      'DISPUTED',
      'VOID',
    ]);
    expect(chain.label).toBe('SIMULATED OUTCOMES');
  });

  it('the resolution chain is append-only, linear and SYNTHETIC-only; unknown outcomes are refused', async () => {
    const m = 'alt-mck-1700-jun27';
    await openPosition(m, 'yes', '5');
    const e1 = await resolve(m, 'RESOLVED', 'yes');
    await expect(resolve(m, 'RESOLVED', 'no', null)).rejects.toMatchObject({ statusCode: 409 }); // stale head
    await expect(resolve(m, 'RESOLVED', 'yes', e1)).rejects.toMatchObject({ statusCode: 409 }); // no change
    await expect(resolve(m, 'RESOLVED', 'maybe', e1)).rejects.toMatchObject({ statusCode: 422 });
    await expect(resolve('mock-does-not-exist', 'VOID', null)).rejects.toMatchObject({
      statusCode: 404,
    });
    // A fork written directly is refused by the chain guard; history cannot be rewritten.
    await expect(
      admin.query(
        `INSERT INTO market_resolution_events (event_id, market_id, status, outcome_id, source, data_class, evidence_ref, dedupe_key, recorded_by, resolved_at)
         VALUES (gen_random_uuid(), $1, 'VOID', NULL, 'SYNTHETIC_FIXTURE', 'SYNTHETIC', 'x', $2, 'x', now())`,
        [m, `fork-${randomUUID()}`],
      ),
    ).rejects.toMatchObject({ code: '23001' }); // chain guard: must supersede the current head
    await expect(
      admin.query(`UPDATE market_resolution_events SET outcome_id = 'no' WHERE market_id = $1`, [
        m,
      ]),
    ).rejects.toMatchObject({ code: '23001' });
    await expect(t.db.query(`DELETE FROM market_settlements WHERE true`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      admin.query(
        `INSERT INTO market_resolution_events (event_id, market_id, status, outcome_id, source, data_class, evidence_ref, dedupe_key, recorded_by, resolved_at, supersedes_event_id)
         VALUES (gen_random_uuid(), $1, 'VOID', NULL, 'VENUE', 'VENUE_API', 'x', $2, 'x', now(), $3)`,
        [m, `venue-${randomUUID()}`, e1],
      ),
    ).rejects.toMatchObject({ code: '23514' }); // no external source, no non-synthetic class
  });

  it('a report settled through the proposition path can never be paid again through the market path', async () => {
    const m = 'alt-mck-below-1300-mar27';
    await t.app.intel.syncCatalog(); // propositions + venue listings of the synthetic universe
    const h = await openPosition(m, 'yes', '5');
    const { rows } = await admin.query<{ proposition_id: string }>(
      `SELECT proposition_id FROM venue_listings WHERE market_id = $1 LIMIT 1`,
      [m],
    );
    expect(rows[0]).toBeDefined(); // the cross-path case must actually be exercised
    await admin.query(
      `INSERT INTO proposition_resolutions (proposition_id, outcome, method, source, data_class) VALUES ($1, 'YES', 'test', 'test', 'SYNTHETIC')
       ON CONFLICT DO NOTHING`,
      [rows[0]!.proposition_id],
    );
    await admin.query(
      `INSERT INTO paper_settlements (report_id, user_id, proposition_id, outcome, quantity, payout, realized_pnl)
       VALUES ($1, $2, $3, 'YES', 5, 5, 0)`,
      [h.reportId, h.userId, rows[0]!.proposition_id],
    );
    const ev = await resolve(m, 'RESOLVED', 'yes');
    await expect(
      admin.query(
        `INSERT INTO market_settlements (report_id, user_id, portfolio_id, market_id, resolution_event_id, kind, basis, quantity, cost_basis, payout_target, payout_delta, realized_pnl_delta, ledger_entry_id)
         SELECT $1, $2, portfolio_id, $3, $4, 'SETTLEMENT', 'WON', 5, 1, 5, 5, 4, (SELECT max(id) FROM ledger_entries) FROM trade_reports WHERE id = $1`,
        [h.reportId, h.userId, m, ev],
      ),
    ).rejects.toMatchObject({ code: '23001' });
    // And the settlement job itself skips it: the report is not OPEN, nothing is paid twice.
    const before = await sumLedger(h.reportId);
    await drain();
    expect((await sumLedger(h.reportId)).amount.equals(before.amount)).toBe(true);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM market_settlements WHERE report_id = $1`, [
        h.reportId,
      ]),
    ).toBe(0);
    const { rows: job } = await admin.query<{ status: string }>(
      `SELECT status FROM jobs WHERE dedupe_key = $1`,
      [`settle-market:${ev}`],
    );
    expect(job[0]!.status).toBe('SUCCEEDED'); // skipped explicitly, not failed into DEAD
  });

  it('settlement waits for an execution still in flight in the market (deferred, never half-known)', async () => {
    const w = await makeApp({ now, env: { DATABASE_URL: DB_URL, INTEL_PIPELINE_MODE: 'worker' } });
    try {
      const { client } = await registeredClient(t.app);
      const open = await entry(client, 'alt-mck-1550-mar27', { quantity: '5', limitPrice: '0.95' });
      expect(open.statusCode).toBe(201);
      const { client: wc } = await registeredClient(w.app);
      const pending = await entry(wc, 'alt-mck-1550-mar27', { quantity: '5', limitPrice: '0.95' });
      expect(pending.statusCode).toBe(202);
      await resolve('alt-mck-1550-mar27', 'RESOLVED', 'yes');
      const job = await admin.query<{ id: string }>(
        `SELECT id::text FROM jobs WHERE kind = 'SETTLE_MARKET' AND payload->>'marketId' = 'alt-mck-1550-mar27'`,
      );
      await runWorkerOnce(t.db, handlers(), clock, { kinds: ['SETTLE_MARKET'] });
      const { rows } = await admin.query<{ status: string; last_error_category: string }>(
        `SELECT status, last_error_category FROM jobs WHERE id = $1`,
        [job.rows[0]!.id],
      );
      expect(rows[0]).toMatchObject({
        status: 'QUEUED',
        last_error_category: 'DEFERRED:EXECUTION_IN_FLIGHT',
      });
      // The in-flight order is expired (market resolved), then the settlement completes.
      await drain(t.db, ['EXECUTE_PAPER_ORDER']);
      expect(await reportStatus(pending.json().reportId)).toBe('CANCELLED');
      clock = new Date(clock.getTime() + 16_000);
      await drain();
      expect(await reportStatus(open.json().reportId)).toBe('SETTLED');
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// Generated `u-mock-*` markets of the "medium" SYNTHETIC universe: one unused market per test.
const generatedEnv = { DATABASE_URL: DB_URL, INTEL_UNIVERSE: 'medium' };
const fresh = createIntelUniverse('medium')
  .seeds.mock.filter(
    (m) =>
      m.id.startsWith('u-mock-') &&
      m.status === 'OPEN' &&
      m.baseYesTicks >= 30 &&
      m.baseYesTicks <= 70 &&
      m.halfSpreadTicks <= 2 &&
      (m.depthScale ?? 1) === 1 &&
      !m.quoteLagMs &&
      Date.parse(m.closeTime) > FIXED_NOW.getTime() + 7 * 86_400_000,
  )
  .map((m) => m.id);
const nextMarket = () => {
  const m = fresh.shift();
  if (!m) throw new Error('no unused u-mock-* market left');
  return m;
};
/** Runs `hook` after the simulation: past executeQueued's first resolution check, before recording. */
const racing = (hook: () => Promise<unknown>): ExecutionPort => ({
  mode: 'PAPER',
  execute: async (args) => {
    const sim = await new PaperExecutionEngine().execute(args);
    await hook();
    return sim;
  },
});
const order = async (orderId: string) =>
  (
    await t.db.query<{ status: string; cancel_reason: string | null; reserved_amount: string }>(
      `SELECT status, cancel_reason, reserved_amount::text FROM orders WHERE id = $1`,
      [orderId],
    )
  ).rows[0]!;
const effects = async (orderId: string) => ({
  fills: await count(t.db, `SELECT count(*) AS n FROM fills WHERE order_id = $1`, [orderId]),
  ledger: await count(t.db, `SELECT count(*) AS n FROM ledger_entries WHERE order_id = $1`, [
    orderId,
  ]),
});
const buy = { quantity: '10', limitPrice: '0.95' };
const estimate = {
  probability: {
    value: '0.97',
    source: 'USER_ESTIMATE',
    uncertaintyLow: null,
    uncertaintyHigh: null,
  },
};
/** Poll until a backend holds (or waits for) the market's resolution lock in the given mode. */
async function lockSeen(marketId: string, mode: 'ShareLock' | 'ExclusiveLock', granted: boolean) {
  let n = 0;
  for (let i = 0; i < 200 && n === 0; i += 1) {
    n = await count(
      admin,
      `SELECT count(*) AS n FROM pg_locks, (SELECT hashtextextended($1, 0) AS k) h
          WHERE locktype = 'advisory' AND objsubid = 1 AND mode = $2 AND granted = $3
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND ((classid::bigint << 32) | objid::bigint) = h.k`,
      [resolutionLockKey(marketId), mode, granted],
    );
    if (n === 0) await new Promise((r) => setTimeout(r, 25));
  }
  expect(n, `${mode} granted=${granted} on ${marketId}`).toBeGreaterThan(0);
}

/**
 * Poll until exactly n backends of this database wait for a lock. Uses pg_locks, not wait_event: a managed
 * provider's non-superuser owner cannot read the latter for other roles.
 */
const rowWaiters = async (n: number) => {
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
};

describe('C2. races with resolution events (no fill after a resolution; no lost correction)', () => {
  it.each(['worker', 'expedite'] as const)(
    'ENTRY (%s): a resolution between the check and the fill expires the order; nothing is filled',
    async (path) => {
      const m = nextMarket();
      let raced = 0;
      const w = await makeApp({
        now,
        execution: racing(async () => {
          raced += 1;
          await resolve(m, 'RESOLVED', 'yes');
        }),
        env: { ...generatedEnv, INTEL_PIPELINE_MODE: path === 'worker' ? 'worker' : 'off' },
      });
      try {
        const { client, userId } = await registeredClient(w.app);
        const r = await entry(client, m, { ...buy, ...estimate });
        const { orderId, reportId } = r.json();
        if (path === 'worker') {
          expect(r.statusCode).toBe(202);
          await drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
        } else {
          // The answer reflects the persisted order, never the discarded simulation.
          expect(r.statusCode).toBe(201);
          expect(r.json()).toMatchObject({
            execution: 'COMPLETED',
            reportStatus: 'CANCELLED',
            order: { status: 'EXPIRED', filledQuantity: '0', cancelReason: 'MARKET_RESOLVED' },
          });
        }
        expect(raced).toBe(1); // the race really happened: simulated once, resolved before recording
        const o = await order(orderId);
        expect(o).toMatchObject({ status: 'EXPIRED', cancel_reason: 'MARKET_RESOLVED' });
        expect(dec(o.reserved_amount).isZero()).toBe(true);
        expect(await effects(orderId)).toEqual({ fills: 0, ledger: 0 });
        expect(await reportStatus(reportId)).toBe('CANCELLED');
        expect((await cash(userId)).equals(dec('10000'))).toBe(true);
        const { rows } = await admin.query<{ status: string; attempts: number }>(
          `SELECT status, attempts FROM jobs WHERE dedupe_key = $1`,
          [`paper-exec:${orderId}`],
        );
        expect(rows).toEqual([{ status: 'SUCCEEDED', attempts: 1 }]);
        expect((await client.get(`/reports/${reportId}`)).json().integrity.status).toBe('VERIFIED');
      } finally {
        await w.close();
      }
    },
  );

  it('EXIT: a resolution before the sell is recorded expires it; the full position is then settled', async () => {
    const m = nextMarket();
    let armed = false;
    const w = await makeApp({
      now,
      execution: racing(async () => {
        if (armed) await resolve(m, 'RESOLVED', 'yes');
      }),
      env: { ...generatedEnv, INTEL_PIPELINE_MODE: 'off' },
    });
    try {
      const { client, userId } = await registeredClient(w.app);
      const e = await entry(client, m, { ...buy, ...estimate }); // normal path: filled
      expect(e.json()).toMatchObject({ execution: 'COMPLETED', reportStatus: 'OPEN' });
      const reportId = e.json().reportId as string;
      const held = await position(reportId);
      armed = true;
      const x = await client.post(`/paper/reports/${reportId}/exit`, exitRequest());
      expect(x.json()).toMatchObject({
        reportStatus: 'OPEN',
        order: { status: 'EXPIRED', cancelReason: 'MARKET_RESOLVED' },
      });
      expect(await effects(x.json().orderId)).toEqual({ fills: 0, ledger: 0 });
      expect(await position(reportId)).toEqual(held);
      await drain(w.db, ['SETTLE_MARKET'], w.app.intel.handlers);
      expect(await reportStatus(reportId)).toBe('SETTLED');
      // Paid on the whole holding: cash = deposit − cost + quantity × 1.
      expect(
        (await cash(userId)).equals(
          dec('10000').minus(dec(held.cost_basis)).plus(dec(held.quantity)),
        ),
      ).toBe(true);
    } finally {
      await w.close();
    }
  });

  it('a fill being recorded makes the resolution wait; a queued entry waits WITHOUT its portfolio lock (no deadlock)', async () => {
    const m = nextMarket();
    const w = await makeApp({ now, env: { ...generatedEnv, INTEL_PIPELINE_MODE: 'worker' } });
    const blocker = await admin.connect();
    try {
      const { client, userId } = await registeredClient(w.app);
      const e = (await entry(client, m, { ...buy, ...estimate })).json();
      // Stop the fill transaction after it took the shared lock: its next step needs this report row.
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM trade_reports WHERE id = $1 FOR UPDATE', [e.reportId]);
      const filling = drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      await lockSeen(m, 'ShareLock', true);
      let resolvedAt = 0;
      const resolving = resolve(m, 'RESOLVED', 'yes').then(() => (resolvedAt = Date.now()));
      await lockSeen(m, 'ExclusiveLock', false);
      // Same user, so the same portfolio row the fill still needs: queued behind the exclusive waiter.
      const late = entry(client, m, { ...buy, ...estimate });
      await lockSeen(m, 'ShareLock', false);
      await expect(
        admin.query('SELECT 1 FROM portfolios WHERE user_id = $1 FOR UPDATE NOWAIT', [userId]),
      ).resolves.toMatchObject({ rowCount: 1 });
      expect(resolvedAt).toBe(0); // the append cannot commit while the fill is being recorded
      await blocker.query('COMMIT');
      await filling;
      await resolving;
      const l = await late;
      expect(l.statusCode).toBe(422); // authorized nothing on the now resolved market
      expect((await order(e.orderId)).status).toBe('FILLED');
      await drain(w.db, ['SETTLE_MARKET'], w.app.intel.handlers);
      expect(await reportStatus(e.reportId)).toBe('SETTLED');
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
      await w.close();
    }
  });

  it('a correction that overtakes a settlement in progress is still applied, not lost', async () => {
    const m = nextMarket();
    const w = await makeApp({ now, env: { ...generatedEnv, INTEL_PIPELINE_MODE: 'off' } });
    const blocker = await admin.connect();
    const settle = () => drain(w.db, ['SETTLE_MARKET'], w.app.intel.handlers);
    try {
      const { client, userId } = await registeredClient(w.app);
      const e = await entry(client, m, { ...buy, ...estimate });
      expect(e.json()).toMatchObject({ execution: 'COMPLETED', reportStatus: 'OPEN' });
      const reportId = e.json().reportId as string;
      const held = await position(reportId);
      const first = await resolve(m, 'RESOLVED', 'yes');
      // Stop the first settlement after it locked the report and read the head: it needs the position.
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM positions WHERE report_id = $1 FOR UPDATE', [reportId]);
      const old = settle();
      await rowWaiters(1);
      // The correction commits; its own job starts while the report still looks unsettled.
      await resolve(m, 'RESOLVED', 'no', first);
      const corrected = settle();
      await rowWaiters(2);
      await blocker.query('COMMIT');
      await Promise.all([old, corrected]);
      const { rows } = await t.db.query<{ kind: string; basis: string; payout_delta: string }>(
        `SELECT kind, basis, payout_delta::text FROM market_settlements WHERE report_id = $1 ORDER BY id`,
        [reportId],
      );
      expect(rows.map((r) => [r.kind, r.basis])).toEqual([
        ['SETTLEMENT', 'WON'],
        ['CORRECTION', 'LOST'],
      ]);
      expect(dec(rows[1]!.payout_delta).equals(dec(held.quantity).negated())).toBe(true);
      // The effective outcome is a loss: cash = deposit − cost.
      expect((await cash(userId)).equals(dec('10000').minus(dec(held.cost_basis)))).toBe(true);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
      await w.close();
    }
  });

  it('a forecast waiting on a concurrent resolution is refused, never recorded after the outcome', async () => {
    const m = nextMarket();
    const w = await makeApp({ now, env: { ...generatedEnv, INTEL_PIPELINE_MODE: 'off' } });
    const resolver = await admin.connect();
    try {
      const { client, userId } = await registeredClient(w.app);
      expect((await client.post('/forecasts', forecastBody(m, '0.4'))).statusCode).toBe(201);
      await resolver.query('BEGIN');
      await lockMarketResolution(resolver, m, 'exclusive');
      const late = client.post('/forecasts', forecastBody(m, '0.99'));
      await lockSeen(m, 'ShareLock', false);
      await resolver.query(
        `INSERT INTO market_resolution_events (event_id, market_id, status, outcome_id, source, data_class, evidence_ref, dedupe_key, recorded_by, resolved_at)
         VALUES (gen_random_uuid(), $1, 'RESOLVED', 'yes', 'SYNTHETIC_FIXTURE', 'SYNTHETIC', 'race', $2, 'test', $3)`,
        [m, `race-${randomUUID()}`, clock.toISOString()],
      );
      await resolver.query('COMMIT');
      expect((await late).statusCode).toBe(422);
      expect(
        await count(t.db, `SELECT count(*) AS n FROM user_forecasts WHERE user_id = $1`, [userId]),
      ).toBe(1);
    } finally {
      await resolver.query('ROLLBACK').catch(() => undefined);
      resolver.release();
      await w.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// Each test here closes a gap found by the Build 6 mutation campaign (scripts/mutation/build6.py).
describe('C3. guards that no other test exercised', () => {
  const openHolding = async (w: TestContext, marketId: string) => {
    const u = await registeredClient(w.app);
    const e = await entry(u.client, marketId, { ...buy, ...estimate });
    expect(e.json()).toMatchObject({ execution: 'COMPLETED', reportStatus: 'OPEN' });
    return { ...u, reportId: e.json().reportId as string, orderId: e.json().orderId as string };
  };
  let off: TestContext;
  let worker: TestContext;
  beforeAll(async () => {
    off = await makeApp({ now, env: { ...generatedEnv, INTEL_PIPELINE_MODE: 'off' } });
    worker = await makeApp({ now, env: { ...generatedEnv, INTEL_PIPELINE_MODE: 'worker' } });
  });
  afterAll(async () => {
    await off?.close();
    await worker?.close();
  });
  const settle = () => drain(off.db, ['SETTLE_MARKET'], off.app.intel.handlers);

  it('an exit on a resolved market is refused even before its settlement ran', async () => {
    const m = nextMarket();
    const h = await openHolding(off, m);
    await resolve(m, 'RESOLVED', 'yes');
    expect(await reportStatus(h.reportId)).toBe('OPEN'); // not settled yet: only the resolution check applies
    const x = await h.client.post(`/paper/reports/${h.reportId}/exit`, exitRequest());
    expect(x.statusCode).toBe(422);
    expect(x.json().error.details.reasonCodes).toEqual(['MARKET_RESOLVED']);
    expect(
      await count(off.db, `SELECT count(*) AS n FROM orders WHERE report_id = $1`, [h.reportId]),
    ).toBe(1); // the entry only
    await settle();
  });

  it('a stale worker cannot commit fills while the new owner has not finished', async () => {
    const { client } = await registeredClient(worker.app);
    const { orderId } = (await entry(client, nextMarket(), { ...buy, ...estimate })).json();
    const { rows } = await admin.query<{ id: string }>(
      `SELECT id::text FROM jobs WHERE dedupe_key = $1`,
      [`paper-exec:${orderId}`],
    );
    const ids = [rows[0]!.id];
    const h = worker.app.intel.handlers;
    try {
      const [stale] = await claimJobs(worker.db, 'stale', 1, clock, { ids, leaseMs: 5_000 });
      clock = new Date(clock.getTime() + 6_000);
      const [owner] = await claimJobs(worker.db, 'owner', 1, clock, { ids, leaseMs: 30_000 });
      expect(owner).toBeDefined();
      // The order is still AUTHORIZED, so only the lease fence can stop the stale worker.
      expect(await runClaimedJob(worker.db, h, stale!, 'stale', now, 5_000, 1_000)).toBe('STALE');
      expect((await order(orderId)).status).toBe('AUTHORIZED');
      expect(await effects(orderId)).toEqual({ fills: 0, ledger: 0 });
      await runClaimedJob(worker.db, h, owner!, 'owner', now, 30_000, 1_000);
      expect((await order(orderId)).status).toBe('FILLED');
    } finally {
      clock = new Date(FIXED_NOW);
    }
  });

  it.each([
    ['capability profile id', '{profile,profileId}'],
    ['capability profile version', '{profile,version}'],
    ['fee schedule id', '{feeSchedule,scheduleId}'],
    ['fee schedule version', '{feeSchedule,version}'],
  ])('frozen inputs with another %s fail the order, nothing is filled', async (_what, path) => {
    const { client } = await registeredClient(worker.app);
    const { orderId, reportId } = (
      await entry(client, nextMarket(), { ...buy, ...estimate })
    ).json();
    const { rowCount } = await admin.query(
      `UPDATE jobs SET payload = jsonb_set(payload, $2::text[], '"tampered"', false)
        WHERE dedupe_key = $1 AND payload #> $2::text[] IS NOT NULL`,
      [`paper-exec:${orderId}`, path],
    );
    expect(rowCount).toBe(1);
    await drain(worker.db, ['EXECUTE_PAPER_ORDER'], worker.app.intel.handlers);
    expect(await order(orderId)).toMatchObject({
      status: 'FAILED',
      cancel_reason: 'EXECUTION_INPUT_MISMATCH',
    });
    expect(await effects(orderId)).toEqual({ fills: 0, ledger: 0 });
    expect(await reportStatus(reportId)).toBe('FAILED');
  });

  it('re-delivering an executed order is acknowledged without simulating again, even past its deadline', async () => {
    let simulated = 0;
    const w = await makeApp({
      now,
      execution: racing(async () => (simulated += 1)),
      env: { ...generatedEnv, INTEL_PIPELINE_MODE: 'worker' },
    });
    try {
      const { client } = await registeredClient(w.app);
      const { orderId } = (await entry(client, nextMarket(), { ...buy, ...estimate })).json();
      const run = () => drain(w.db, ['EXECUTE_PAPER_ORDER'], w.app.intel.handlers);
      const again = () =>
        admin.query(
          `UPDATE jobs SET status = 'QUEUED', completed_at = NULL, run_after = $2 WHERE dedupe_key = $1`,
          [`paper-exec:${orderId}`, clock.toISOString()],
        );
      await run();
      const done = await effects(orderId);
      expect(done.fills).toBeGreaterThan(0);
      await again();
      await run();
      clock = new Date(clock.getTime() + 120_000); // past ORDER_AUTHORIZED_TTL_MS
      await again();
      await run();
      expect(simulated).toBe(1);
      expect((await order(orderId)).status).toBe('FILLED');
      expect(await effects(orderId)).toEqual(done);
      const { rows } = await admin.query<{ status: string; last_error: string | null }>(
        `SELECT status, last_error FROM jobs WHERE dedupe_key = $1`,
        [`paper-exec:${orderId}`],
      );
      expect(rows[0]).toEqual({ status: 'SUCCEEDED', last_error: null });
    } finally {
      clock = new Date(FIXED_NOW);
      await w.close();
    }
  });

  it('only a SYNTHETIC provider is ever asked for a resolution, and only SYNTHETIC markets accept one', async () => {
    const m = nextMarket();
    await openHolding(off, m);
    const asked: string[] = [];
    const provider = (dataClass: 'SYNTHETIC' | 'VENUE_API') =>
      ({
        venue: 'mock',
        dataClass,
        getResolution: async (marketId: string) => {
          asked.push(marketId);
          return {
            marketId,
            status: 'OPEN',
            resolvedOutcomeId: null,
            resolutionSource: 'x',
            rulesHash: 'x',
          };
        },
      }) as unknown as MarketDataProvider;
    const later = new Date('2099-01-01T00:00:00Z'); // every market is closed by then
    expect(await resolveFromSyntheticProvider(off.db, provider('VENUE_API'), 1_000, later)).toEqual(
      { checked: 0, recorded: 0 },
    );
    expect(asked).toEqual([]);
    // Control: the same call does ask a SYNTHETIC provider, so the refusal above is not vacuous.
    await resolveFromSyntheticProvider(off.db, provider('SYNTHETIC'), 1_000, later);
    expect(asked).toContain(m);

    const real = `test-venue-api-${randomUUID()}`;
    await admin.query(
      `INSERT INTO markets SELECT r.* FROM markets m, LATERAL jsonb_populate_record(m,
         jsonb_build_object('market_id', $2::text, 'venue_market_id', $2::text, 'data_class', 'VENUE_API')) r
        WHERE m.market_id = $1`,
      [m, real],
    );
    await expect(resolve(real, 'RESOLVED', 'yes')).rejects.toMatchObject({
      statusCode: 422,
      details: { reasonCodes: ['RESOLUTION_SOURCE_NOT_PERMITTED'] },
    });
  });

  it('a settlement whose event is superseded while it waits applies nothing under the old event', async () => {
    const m = nextMarket();
    const h = await openHolding(off, m);
    const blocker = await admin.connect();
    try {
      const first = await resolve(m, 'RESOLVED', 'yes');
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM trade_reports WHERE id = $1 FOR UPDATE', [h.reportId]);
      const old = settle(); // past its first head check; waits for the report
      await rowWaiters(1);
      const second = await resolve(m, 'RESOLVED', 'no', first);
      await blocker.query('COMMIT');
      await old;
      await settle();
      const { rows } = await off.db.query(
        `SELECT kind, basis, resolution_event_id FROM market_settlements WHERE report_id = $1 ORDER BY id`,
        [h.reportId],
      );
      expect(rows).toEqual([{ kind: 'SETTLEMENT', basis: 'LOST', resolution_event_id: second }]);
      // A late delivery for the superseded event stops immediately.
      expect(
        await settleMarket(
          off.db,
          { payload: { marketId: m, eventId: first } },
          { fence: async () => undefined, now },
        ),
      ).toMatchObject({ skipped: 'SUPERSEDED', settled: 0, corrected: 0 });
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  });

  it('the newest event stays the head when event ids gain a digit (99 → 100): corrections still apply', async () => {
    const m = nextMarket();
    const h = await openHolding(off, m);
    // Ids are global, so any market's chain can straddle a power of ten. The next id becomes 99…9.
    const { rows } = await admin.query<{ max: string }>(
      `SELECT COALESCE(max(id), 1)::text AS max FROM market_resolution_events`,
    );
    const boundary = 10 ** rows[0]!.max.length;
    await admin.query(
      `SELECT setval(pg_get_serial_sequence('market_resolution_events', 'id'), $1, false)`,
      [boundary - 1],
    );
    const first = await resolve(m, 'RESOLVED', 'yes');
    await settle();
    const second = await resolve(m, 'RESOLVED', 'no', first);
    expect((await effectiveResolution(off.db, m))?.event_id).toBe(second);
    expect((await resolutionHistory(off.db, m)).map((e) => [Number(e.id), e.event_id])).toEqual([
      [boundary - 1, first],
      [boundary, second],
    ]);
    await settle();
    const { rows: applied } = await admin.query(
      `SELECT kind, resolution_event_id FROM market_settlements WHERE report_id = $1 ORDER BY id`,
      [h.reportId],
    );
    expect(applied).toEqual([
      { kind: 'SETTLEMENT', resolution_event_id: first },
      { kind: 'CORRECTION', resolution_event_id: second },
    ]);
    const third = await resolve(m, 'VOID', null, second); // the chain is not stuck behind an old head
    await settle();
    expect((await effectiveResolution(off.db, m))?.event_id).toBe(third);
  });

  it('a partial exit, then settlement and two corrections: every P&L figure agrees with the ledger', async () => {
    const m = nextMarket();
    const h = await openHolding(off, m);
    const x = await h.client.post(
      `/paper/reports/${h.reportId}/exit`,
      exitRequest({ quantity: '4' }),
    );
    expect(x.json()).toMatchObject({ reportStatus: 'OPEN', order: { status: 'FILLED' } });
    const partial = await position(h.reportId);
    expect(dec(partial.realized_pnl).isZero()).toBe(false); // otherwise this proves nothing
    const agree = async (eventType: string) => {
      const { rows } = await off.db.query<{ pnl: string }>(
        `SELECT payload->>'realizedPnl' AS pnl FROM trade_report_events
          WHERE report_id = $1 AND event_type = $2 ORDER BY sequence DESC LIMIT 1`,
        [h.reportId, eventType],
      );
      const ledger = await sumLedger(h.reportId);
      expect(ledger.amount.equals(ledger.realized)).toBe(true);
      expect(dec(rows[0]!.pnl).equals(ledger.amount)).toBe(true);
      return ledger.amount;
    };
    const e1 = await resolve(m, 'RESOLVED', 'yes');
    await settle();
    const won = await agree('TradeReportSettled');
    expect(dec((await position(h.reportId)).realized_pnl).equals(won)).toBe(true);
    const e2 = await resolve(m, 'RESOLVED', 'no', e1);
    await settle();
    const lost = await agree('TradeReportSettlementCorrected');
    expect(won.minus(lost).equals(dec(partial.quantity))).toBe(true);
    await resolve(m, 'RESOLVED', 'yes', e2);
    await settle();
    expect((await agree('TradeReportSettlementCorrected')).equals(won)).toBe(true);
  });

  it('a settlement that waited too long for an exit is DEAD, not falsely done; a retry pays the position', async () => {
    const m = nextMarket();
    const h = await openHolding(off, m);
    const c = new Client(worker.app); // same user, on the API that only queues
    c.cookie = h.client.cookie;
    const exit = await c.post(`/paper/reports/${h.reportId}/exit`, exitRequest());
    expect(exit.statusCode).toBe(202); // in flight: the report is neither open nor closed
    await resolve(m, 'RESOLVED', 'yes');
    const job = `kind = 'SETTLE_MARKET' AND payload->>'marketId' = $1`;
    await admin.query(`UPDATE jobs SET defer_count = $2 WHERE ${job}`, [m, MAX_DEFERS]);
    await settle();
    const { rows } = await admin.query(`SELECT status, last_error FROM jobs WHERE ${job}`, [m]);
    expect(rows[0]).toMatchObject({ status: 'DEAD' });
    expect(rows[0].last_error).toContain('EXECUTION_IN_FLIGHT');
    await drain(off.db, ['EXECUTE_PAPER_ORDER'], off.app.intel.handlers); // expires the exit
    expect(await reportStatus(h.reportId)).toBe('OPEN');
    await retryDeadJobs(admin, { kind: 'SETTLE_MARKET' });
    await admin.query(`UPDATE jobs SET run_after = $2 WHERE ${job}`, [m, clock]);
    await settle();
    expect(await reportStatus(h.reportId)).toBe('SETTLED');
  });

  it('a forecast for the other outcome cannot authorize an entry', async () => {
    const m = nextMarket();
    const { client, userId } = await registeredClient(off.app);
    const f = await client.post('/forecasts', forecastBody(m, '0.97'));
    expect(f.statusCode).toBe(201);
    const r = await entry(client, m, {
      ...buy,
      ...estimate,
      outcomeId: 'no',
      forecastId: f.json().forecast.id,
    });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.details.code).toBe('FORECAST_MISMATCH');
    expect(
      await count(off.db, `SELECT count(*) AS n FROM trade_reports WHERE user_id = $1`, [userId]),
    ).toBe(0);
  });

  it('the database refuses a second payout path, rewritten settlements and a changed forecast link (owner too)', async () => {
    const m = nextMarket();
    const h = await openHolding(off, m);
    await resolve(m, 'RESOLVED', 'yes');
    await settle();
    const refused = { code: '23001' };
    await t.app.intel.syncCatalog(); // propositions for the foreign key
    await expect(
      admin.query(
        `INSERT INTO paper_settlements (report_id, user_id, proposition_id, outcome, quantity, payout, realized_pnl)
         SELECT $1, $2, proposition_id, 'YES', 10, 10, 0 FROM propositions LIMIT 1`,
        [h.reportId, h.userId],
      ),
    ).rejects.toMatchObject(refused);
    await expect(
      admin.query(`UPDATE market_settlements SET basis = 'LOST' WHERE report_id = $1`, [
        h.reportId,
      ]),
    ).rejects.toMatchObject(refused);
    await expect(
      admin.query(`DELETE FROM market_settlements WHERE report_id = $1`, [h.reportId]),
    ).rejects.toMatchObject(refused);
    await expect(
      admin.query(
        `UPDATE trade_reports SET forecast_id = NULL WHERE id = $1 AND forecast_id IS NOT NULL`,
        [h.reportId],
      ),
    ).rejects.toMatchObject(refused);
  });
});

// ---------------------------------------------------------------------------------------------------
describe('D. forecast scoring and analytics (SYN-24)', () => {
  it('scores every eligible forecast exactly, excludes VOID/DISPUTED/unresolved, labels SIMULATED, is user-scoped', async () => {
    const a = await registeredClient(t.app);
    const b = await registeredClient(t.app);
    // Markets used here are resolved in this test only.
    const yesM = 'mock-arvenia-election-2027';
    const noM = 'mock-mockcoin-100k-2027';
    const voidM = 'mock-scb-rate-cut-mar-2027';
    const dispM = 'syn-mck-1600-jun27';
    const openM = 'mock-helix-launch-q2-2027';
    const rec = async (c: Client, m: string, p: string, outcomeId = 'yes') =>
      expect((await c.post('/forecasts', forecastBody(m, p, { outcomeId }))).statusCode).toBe(201);
    await rec(a.client, yesM, '0.8'); // YES → (0.2)² = 0.04
    await rec(a.client, yesM, '0.3', 'no'); // outcome "no" lost → NO → (0.3)² = 0.09
    await rec(a.client, noM, '0.6'); // NO → 0.36
    await rec(a.client, voidM, '0.9'); // VOID: excluded, counted
    await rec(a.client, dispM, '0.5'); // DISPUTED: excluded
    await rec(a.client, openM, '0.5'); // unresolved: excluded
    await rec(b.client, yesM, '0.1'); // another user's: never visible to A
    const traded = await entry(a.client, noM, { quantity: '5', limitPrice: '0.95' }); // PAPER_ENTRY 0.60 on noM → NO → 0.36
    expect(traded.statusCode).toBe(201);
    await resolve(yesM, 'RESOLVED', 'yes');
    await resolve(noM, 'RESOLVED', 'no');
    await resolve(voidM, 'VOID', null);
    await resolve(dispM, 'DISPUTED', null);
    await drain();

    const res = await a.client.get('/analytics/forecasts?limit=3');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.label).toBe('SIMULATED OUTCOMES');
    expect(body.outcomesDataClass).toBe('SYNTHETIC');
    expect(body.counts).toEqual({
      total: 7,
      scored: 4,
      void: 1,
      disputed: 1,
      unresolved: 1,
      traded: 1,
    });
    // Brier = (0.04 + 0.09 + 0.36 + 0.36) / 4 = 0.2125 exactly.
    expect(body.summary.brier).toBe('0.212500');
    expect(body.summary.scored).toBe(4);
    expect(body.summary.excludedVoid).toBe(1);
    expect(body.summary.baseRate).toBe('0.2500');
    expect(body.summary.smallSample).toBe(true);
    const codes = body.warnings.map((w: { code: string }) => w.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'SIMULATED_OUTCOMES',
        'SMALL_SAMPLE',
        'VOID_EXCLUDED',
        'DISPUTED_EXCLUDED',
        'UNRESOLVED_EXCLUDED',
      ]),
    );
    expect(body.segments.source.map((s: { segment: string }) => s.segment)).toEqual([
      'PAPER_ENTRY',
      'PROBABILITY_WORKSPACE',
    ]);
    expect(body.segments.modelVersion[0].segment).toBe('user-estimate@manual-1');
    expect(body.baseline.marketImplied.scored).toBe(4);
    // Deterministic keyset paging over all 7, newest first, no duplicates.
    const ids: string[] = body.items.map((i: { id: string }) => i.id);
    let cursor = body.nextCursor;
    while (cursor) {
      const page = (
        await a.client.get(`/analytics/forecasts?limit=3&cursor=${encodeURIComponent(cursor)}`)
      ).json();
      ids.push(...page.items.map((i: { id: string }) => i.id));
      cursor = page.nextCursor;
    }
    expect(ids).toHaveLength(7);
    expect(new Set(ids).size).toBe(7);
    // A cursor replayed with different filters is rejected, not mis-paged.
    expect(
      (
        await a.client.get(
          `/analytics/forecasts?limit=3&source=PAPER_ENTRY&cursor=${encodeURIComponent(body.nextCursor)}`,
        )
      ).statusCode,
    ).toBe(400);
    // Filters: only the traded entry forecast.
    const pe = (await a.client.get('/analytics/forecasts?source=PAPER_ENTRY')).json();
    expect(pe.counts.total).toBe(1);
    expect(pe.summary.brier).toBe('0.360000');
    // User B sees only their own forecast.
    const other = (await b.client.get('/analytics/forecasts')).json();
    expect(other.counts.total).toBe(1);
    expect(other.summary.brier).toBe('0.810000'); // 0.1 on a YES outcome → (0.9)²
    expect(other.items.map((i: { id: string }) => i.id)).not.toContain(ids[0]);
    // Historical (expired) forecasts stay scoreable: move past every expiry and re-query.
    clock = new Date(clock.getTime() + 2 * 86_400_000);
    try {
      expect((await a.client.get('/analytics/forecasts')).json().summary.brier).toBe('0.212500');
    } finally {
      clock = new Date(FIXED_NOW);
    }
  });

  it('requires authentication and validates filters', async () => {
    const anon = await t.app.inject({ method: 'GET', url: '/analytics/forecasts' });
    expect(anon.statusCode).toBe(401);
    const { client } = await registeredClient(t.app);
    expect((await client.get('/analytics/forecasts?horizon=forever')).statusCode).toBe(400);
    expect((await client.get('/analytics/forecasts?limit=1000')).statusCode).toBe(400);
    const empty = (await client.get('/analytics/forecasts')).json();
    expect(empty.counts.total).toBe(0);
    expect(empty.summary.brier).toBeNull();
    expect(empty.warnings.map((w: { code: string }) => w.code)).toContain('NO_SCORED_FORECASTS');
  });
});
