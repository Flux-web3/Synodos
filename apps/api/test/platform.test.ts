import pg from 'pg';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSyntheticMarketData } from '@synodos/venues';
import type { Db } from '../src/db/pool';
import { deliverAlert } from '../src/intel/alerts';
import {
  insertBarsBatch,
  insertBarsRowByRow,
  syncCatalogPage,
  syncIntelCatalog,
} from '../src/intel/catalog';
import { loadListingsFor } from '../src/intel/engine';
import {
  claimJobs,
  enqueueJob,
  fenceJob,
  finishJob,
  heartbeat,
  MAX_DEFERS,
  purgeJobs,
  runWorkerOnce,
  PermanentJobError,
  type JobHandlers,
} from '../src/intel/jobs';
import { KeyedLimiter, mapBounded } from '../src/intel/limit';
import { retryDeadJobs } from '../src/intel/ops';
import { createIntelUniverse } from '../src/intel/universe';
import { JobWorker } from '../src/intel/worker';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl } from './env';
import { count, makeApp, registeredClient, type TestContext } from './helpers';

/**
 * Build 3 platform: catalogue discovery (paged, resumable, versioned), the job runtime (leases, fencing,
 * fairness, retries, dead letters, graceful drain, a real process crash), backpressure, batch ingestion,
 * cursor pagination, alert delivery limits and scoring. Runs in its own database (env.ts) because it
 * moves the injected clock. All data is SYNTHETIC.
 */

const DB_URL = isolatedUrl(TEST_DATABASE_URL, 'platform');
const T0 = new Date('2026-12-03T09:00:30Z');
let now = new Date(T0);
let t: TestContext;
const U1 = createIntelUniverse(150, 1);
const U2 = createIntelUniverse(150, 2);
const provider = (u = U1) => createSyntheticMarketData({ now: () => now, universeSeeds: u.seeds });
const K = 'EVALUATE_SIGNALS' as const; // legacy kind with no production handler: safe for runtime tests
const plus = (ms: number, base = now) => new Date(base.getTime() + ms);
const db = () => t.db as Db;
let alertUser:
  | Awaited<ReturnType<typeof registeredClient>>
  | Pick<Awaited<ReturnType<typeof registeredClient>>, 'userId' | 'client'>;

beforeAll(async () => {
  t = await makeApp({
    now: () => now,
    env: {
      DATABASE_URL: DB_URL,
      INTEL_UNIVERSE: '150',
      INTEL_PIPELINE_MODE: 'off',
      INTEL_MAX_QUEUED_EVALUATIONS: '100',
      INTEL_EVAL_PAGE_SIZE: '10',
    },
  });
});
afterAll(async () => {
  await t?.close();
});

describe('catalogue discovery (incremental, resumable, versioned)', () => {
  const propIds = U1.catalog
    .page(null, 100_000)
    .items.filter((i) => i.kind === 'PROPOSITION')
    .map((i) => (i as { propositionId: string }).propositionId);
  const malformed = U1.generated.propositions
    .filter((p) => p.malformed)
    .map((p) => p.propositionId);

  it('pages through the universe, isolates malformed items and records a completed checkpoint', async () => {
    expect(malformed.length).toBeGreaterThan(0);
    const r = await syncIntelCatalog(db(), provider(), U1, now, 25);
    expect(r.pages).toBeGreaterThan(5);
    expect(r.failed).toBeGreaterThan(0); // malformed proposition (+ its listings) failed in isolation
    expect(r.processed + r.failed).toBe(U1.catalog.total);
    expect(
      await count(db(), `SELECT count(*) AS n FROM propositions WHERE proposition_id = ANY ($1)`, [
        propIds,
      ]),
    ).toBe(propIds.length - malformed.length);
    const { rows: err } = await db().query(
      `SELECT entity_id, last_error_category FROM catalog_entity_state WHERE status = 'ERROR' AND entity_id = ANY ($1)`,
      [malformed],
    );
    expect(err.map((e) => e.entity_id).sort()).toEqual([...malformed].sort());
    expect(err.every((e) => e.last_error_category)).toBe(true);
    const { rows: cp } = await db().query(
      `SELECT state, cursor, completed, failed FROM pipeline_checkpoints WHERE name = 'catalog-sync'`,
    );
    expect(cp[0]).toMatchObject({ state: 'COMPLETED', cursor: null });
    // Every grade, category and lifecycle fixture made it in.
    const { rows: grades } = await db().query(
      `SELECT DISTINCT result->>'grade' AS g FROM contract_matches`,
    );
    expect(grades.map((g) => g.g).sort()).toEqual(
      expect.arrayContaining(['EQUIVALENT', 'EXACT', 'RELATED', 'UNVERIFIED']),
    );
    const { rows: cats } = await db().query(`SELECT DISTINCT category FROM propositions`);
    expect(cats.map((c) => c.category)).toEqual(
      expect.arrayContaining([
        'Crypto',
        'Economics',
        'Technology',
        'Sports',
        'Politics',
        'Culture',
      ]),
    );
    expect(
      await count(db(), `SELECT count(*) AS n FROM catalog_entity_state WHERE status = 'DISPUTED'`),
    ).toBeGreaterThan(0);
    expect(
      await count(db(), `SELECT count(*) AS n FROM propositions WHERE kind = 'BINARY_EVENT'`),
    ).toBeGreaterThan(0);
  });

  it('a re-run is idempotent: no new propositions, listing versions or matches', async () => {
    const q = async () => ({
      p: await count(db(), `SELECT count(*) AS n FROM propositions`),
      v: await count(db(), `SELECT count(*) AS n FROM venue_listing_versions`),
      m: await count(db(), `SELECT count(*) AS n FROM contract_matches`),
    });
    const before = await q();
    await syncIntelCatalog(db(), provider(), U1, now, 40);
    expect(await q()).toEqual(before);
  });

  it('resumes an interrupted run from its checkpoint without duplicates or false STALE marks', async () => {
    const runId = `resume-${randomUUID()}`;
    const first = await syncCatalogPage(db(), provider(), U1, {
      runId,
      cursor: null,
      limit: 30,
      now,
    });
    expect(first.next).not.toBeNull();
    // "Crash" here. A restarted worker reads the checkpoint and continues from its cursor.
    let cp = (
      await db().query(
        `SELECT run_id, cursor, state, batch FROM pipeline_checkpoints WHERE name = 'catalog-sync'`,
      )
    ).rows[0];
    expect(cp).toMatchObject({ run_id: runId, state: 'RUNNING', cursor: first.next, batch: 1 });
    let cursor: string | null = cp.cursor;
    while (cursor) {
      const r = await syncCatalogPage(db(), provider(), U1, { runId, cursor, limit: 30, now });
      cursor = r.next;
    }
    cp = (
      await db().query(`SELECT state, batch FROM pipeline_checkpoints WHERE name = 'catalog-sync'`)
    ).rows[0];
    expect(cp.state).toBe('COMPLETED');
    expect(cp.batch).toBe(Math.ceil(U1.catalog.total / 30));
    expect(
      await count(db(), `SELECT count(*) AS n FROM catalog_entity_state WHERE status = 'STALE'`),
    ).toBe(0);
  });

  it('revision 2 appends listing versions and delists without mutating history', async () => {
    const v1 = (
      await db().query(
        `SELECT listing_id, wording, terms_hash, content_hash, status FROM venue_listing_versions WHERE version = 1 ORDER BY listing_id`,
      )
    ).rows;
    await syncIntelCatalog(db(), provider(U2), U2, now, 50);
    const v1After = (
      await db().query(
        `SELECT listing_id, wording, terms_hash, content_hash, status FROM venue_listing_versions WHERE version = 1 ORDER BY listing_id`,
      )
    ).rows;
    expect(v1After).toEqual(v1);
    const changed = U2.generated.listings.filter((l) => l.wording.includes('revision 2'));
    const delisted = U2.generated.listings.filter((l) => l.status === 'DELISTED');
    expect(changed.length).toBeGreaterThan(0);
    expect(delisted.length).toBeGreaterThan(0);
    const latest = async (id: string) =>
      (
        await db().query(
          `SELECT version, wording, status FROM venue_listing_versions WHERE listing_id = $1 ORDER BY version DESC LIMIT 1`,
          [id],
        )
      ).rows[0];
    const reworded = changed.find(
      (l) => !U1.generated.propositions.find((p) => p.propositionId === l.propositionId)?.malformed,
    )!;
    expect(await latest(reworded.listingId)).toMatchObject({
      version: 2,
      wording: reworded.wording,
      status: 'ACTIVE',
    });
    const gone = delisted.find(
      (l) => !U1.generated.propositions.find((p) => p.propositionId === l.propositionId)?.malformed,
    )!;
    expect(await latest(gone.listingId)).toMatchObject({ version: 2, status: 'DELISTED' });
    expect((await loadListingsFor(db(), gone.propositionId)).map((l) => l.listingId)).not.toContain(
      gone.listingId,
    );
    const { rows: st } = await db().query(
      `SELECT status, current_version FROM catalog_entity_state WHERE entity_kind = 'LISTING' AND entity_id = $1`,
      [gone.listingId],
    );
    expect(st[0]).toMatchObject({ status: 'DELISTED', current_version: 2 });
    // The runtime role cannot rewrite a listing version (append-only).
    await expect(
      db().query(`UPDATE venue_listing_versions SET wording = 'x' WHERE listing_id = $1`, [
        gone.listingId,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    // Build 4 G: the append-only trigger binds the owner too (the second layer, tested on its own).
    const owner = new pg.Pool({
      connectionString: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'platform'),
      max: 1,
    });
    try {
      for (const q of [
        `UPDATE venue_listing_versions SET wording = 'x' WHERE listing_id = $1`,
        `DELETE FROM venue_listing_versions WHERE listing_id = $1`,
      ])
        await expect(owner.query(q, [gone.listingId])).rejects.toMatchObject({ code: '23001' });
    } finally {
      await owner.end();
    }
  });
});

describe('job runtime: leases, fencing, fairness, retries', () => {
  const enq = (
    key: string,
    o: { queue?: string; payload?: Record<string, unknown>; at?: Date; max?: number } = {},
  ) =>
    enqueueJob(db(), K, o.payload ?? {}, {
      dedupeKey: `${key}-${randomUUID()}`,
      runAfter: o.at ?? now,
      queue: o.queue,
      maxAttempts: o.max,
    });
  const drainKind = async () => {
    // Settle every claimable test job so tests do not leak work into each other.
    for (;;) {
      const js = await claimJobs(db(), 'cleanup', 500, plus(3600_000 * 24 * 365), { kinds: [K] });
      if (!js.length) break;
      for (const j of js) await finishJob(db(), j, { ok: true }, now, 0);
    }
  };

  it('an active lease is never reclaimed; after expiry a new owner gets a new token and the old one cannot write', async () => {
    await drainKind();
    await enq('lease');
    const [a] = await claimJobs(db(), 'A', 5, now, { leaseMs: 10_000, kinds: [K] });
    expect(a).toBeDefined();
    expect(
      await claimJobs(db(), 'B', 5, plus(5_000), { leaseMs: 10_000, kinds: [K] }),
    ).toHaveLength(0);
    expect(await heartbeat(db(), a!, plus(8_000), 10_000)).toBe(true); // renewed to +18 s
    expect(
      await claimJobs(db(), 'B', 5, plus(15_000), { leaseMs: 10_000, kinds: [K] }),
    ).toHaveLength(0);
    const [b] = await claimJobs(db(), 'B', 5, plus(19_000), { leaseMs: 10_000, kinds: [K] });
    expect(b?.id).toBe(a!.id);
    expect(b!.lease_token).not.toBe(a!.lease_token);
    expect(b!.attempts).toBe(2);
    expect(await heartbeat(db(), a!, plus(19_500), 10_000)).toBe(false);
    await expect(fenceJob(db(), a!, plus(19_500))).rejects.toMatchObject({
      name: 'LeaseLostError',
    });
    expect(await finishJob(db(), a!, { ok: true }, plus(19_600), 1)).toBe('STALE');
    expect(await finishJob(db(), b!, { ok: true }, plus(19_700), 1)).toBe('SUCCEEDED');
  });

  it('competing claimers never receive the same job', async () => {
    await drainKind();
    // Uniqueness, not capacity, is under test here: give this queue room for all 60 (queue_limits row).
    await db().query(
      `INSERT INTO queue_limits (queue, max_running) VALUES ('q:compete', 100) ON CONFLICT (queue) DO UPDATE SET max_running = 100`,
    );
    for (let i = 0; i < 60; i += 1) await enq('compete', { queue: 'q:compete' });
    const seen: string[] = [];
    for (let round = 0; round < 5; round += 1) {
      const batches = await Promise.all(
        ['w1', 'w2', 'w3', 'w4'].map((w) => claimJobs(db(), w, 20, now, { kinds: [K] })),
      );
      for (const b of batches) seen.push(...b.map((j) => j.id));
    }
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
    await drainKind();
  });

  it('per-queue running cap keeps a busy source from starving others', async () => {
    await drainKind();
    for (let i = 0; i < 30; i += 1) await enq('fair', { queue: 'source:busy' });
    for (let i = 0; i < 3; i += 1) await enq('fair', { queue: 'source:quiet' });
    const got = await claimJobs(db(), 'w', 10, now, { kinds: [K], perQueueRunning: 4 });
    const byQueue = (q: string) => got.filter((j) => j.queue === q).length;
    expect(byQueue('source:busy')).toBe(4);
    expect(byQueue('source:quiet')).toBe(3);
    // The cap holds while those jobs run: nothing more from the busy queue.
    expect(await claimJobs(db(), 'w2', 10, now, { kinds: [K], perQueueRunning: 4 })).toHaveLength(
      0,
    );
    for (const j of got) await finishJob(db(), j, { ok: true }, now, 0);
    await drainKind();
  });

  it('retries with deterministic backoff, dead-letters permanent errors, defers without consuming attempts', async () => {
    await drainKind();
    const handlers: JobHandlers = {
      [K]: async (j) => {
        if (j.payload.mode === 'transient') throw new Error('transient failure password=hunter2');
        if (j.payload.mode === 'permanent') throw new PermanentJobError('bad payload');
        if (j.payload.mode === 'defer') return { defer: { delayMs: 0, reason: 'UPSTREAM' } };
      },
    };
    await enq('retry', { payload: { mode: 'transient' } });
    await enq('retry', { payload: { mode: 'permanent' } });
    await enq('retry', { payload: { mode: 'defer' } });
    const r = await runWorkerOnce(db(), handlers, now, { kinds: [K], limit: 10 });
    expect(r).toMatchObject({ claimed: 3, failed: 2, deferred: 1 });
    const { rows } = await db().query(
      `SELECT payload->>'mode' AS mode, status, attempts, run_after, defer_count, priority, error_class, last_error
         FROM jobs WHERE kind = $1 AND payload ? 'mode' AND status <> 'SUCCEEDED' ORDER BY id`,
      [K],
    );
    const by = Object.fromEntries(rows.map((x) => [x.mode, x]));
    expect(by.transient).toMatchObject({ status: 'QUEUED', attempts: 1, error_class: 'RETRYABLE' });
    expect(by.transient.run_after.getTime()).toBe(now.getTime() + 5_000);
    expect(by.transient.last_error).not.toContain('hunter2'); // secrets are redacted from stored errors
    expect(by.permanent).toMatchObject({ status: 'DEAD', attempts: 1, error_class: 'PERMANENT' });
    expect(by.defer).toMatchObject({ status: 'QUEUED', attempts: 0, defer_count: 1 });
    expect(by.defer.priority).toBeGreaterThanOrEqual(95);
  });

  it('a job that still cannot run after its last deferral is DEAD and visible, never SUCCEEDED; a retry waits again', async () => {
    await drainKind();
    let blocked = true;
    let done = 0;
    const handlers: JobHandlers = {
      [K]: async () => {
        if (blocked) return { defer: { delayMs: 0, reason: 'STILL_BLOCKED' } };
        done += 1;
      },
    };
    const key = `defer-cap-${randomUUID()}`;
    await enqueueJob(db(), K, {}, { dedupeKey: key, runAfter: now });
    const row = async () =>
      (
        await db().query(
          `SELECT status, defer_count, error_class, last_error FROM jobs WHERE dedupe_key = $1`,
          [key],
        )
      ).rows[0];
    await db().query(`UPDATE jobs SET defer_count = $2 WHERE dedupe_key = $1`, [key, MAX_DEFERS]);
    const r = await runWorkerOnce(db(), handlers, now, { kinds: [K], limit: 1 });
    expect(r).toMatchObject({ claimed: 1, succeeded: 0, failed: 1 });
    expect(await row()).toMatchObject({ status: 'DEAD', error_class: 'PERMANENT' });
    expect((await row()).last_error).toContain('STILL_BLOCKED');
    expect((await retryDeadJobs(db(), { kind: K })).requeued).toBeGreaterThanOrEqual(1);
    const later = plus(1_000, new Date(Math.max(now.getTime(), Date.now())));
    await runWorkerOnce(db(), handlers, later, { kinds: [K], limit: 50 });
    expect(await row()).toMatchObject({ status: 'QUEUED', defer_count: 1 });
    blocked = false;
    await runWorkerOnce(db(), handlers, later, { kinds: [K], limit: 50 });
    expect(await row()).toMatchObject({ status: 'SUCCEEDED' });
    expect(done).toBeGreaterThanOrEqual(1);
  });

  it('operator CLI retries dead jobs idempotently, with an audit event and no payload in its output', async () => {
    const env = {
      ...process.env,
      APP_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: DB_URL,
      WEB_ORIGIN: 'http://localhost:3000',
      PUBLIC_WEB_URL: 'http://localhost:3000',
      MAIL_TRANSPORT: 'memory',
    };
    await enqueueJob(
      db(),
      K,
      { secretish: 'PAYLOAD-MARKER' },
      { dedupeKey: `dlq-${randomUUID()}`, runAfter: now, maxAttempts: 1 },
    );
    await runWorkerOnce(
      db(),
      {
        [K]: async () => {
          throw new Error('boom');
        },
      },
      now,
      { kinds: [K], limit: 50 },
    );
    const { rows: dead } = await db().query(
      `SELECT id::text FROM jobs WHERE kind = $1 AND status = 'DEAD' AND payload ? 'secretish'`,
      [K],
    );
    expect(dead).toHaveLength(1);
    const cli = async (...args: string[]) => {
      const p = spawn(process.execPath, ['--import', 'tsx', 'src/admin/jobsCli.ts', ...args], {
        env,
      });
      let out = '';
      p.stdout.on('data', (d) => (out += String(d)));
      p.stderr.on('data', (d) => (out += String(d)));
      const [code] = await once(p, 'exit');
      return { code, out };
    };
    const listed = await cli('dead', '--kind', K);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(dead[0]!.id);
    expect(listed.out).not.toContain('PAYLOAD-MARKER');
    const first = await cli('retry', dead[0]!.id);
    expect(first.code).toBe(0);
    expect(first.out).toContain('requeued 1');
    const again = await cli('retry', dead[0]!.id);
    expect(again.out).toContain('requeued 0');
    expect((await cli('retry', '1; DROP TABLE jobs')).code).toBe(2); // input validated
    const { rows } = await db().query(
      `SELECT status, attempts, requeue_count FROM jobs WHERE id = $1`,
      [dead[0]!.id],
    );
    expect(rows[0]).toMatchObject({ status: 'QUEUED', attempts: 0, requeue_count: 1 });
    expect(
      await count(
        db(),
        `SELECT count(*) AS n FROM audit_events WHERE action = 'ops.jobs_requeued' AND metadata->'ids' ? $1`,
        [dead[0]!.id],
      ),
    ).toBe(1);
    // The library path is equally idempotent.
    expect((await retryDeadJobs(db(), { ids: [dead[0]!.id] })).requeued).toBe(0);
  }, 60_000);

  it('graceful shutdown releases in-flight work without consuming the attempt', async () => {
    await drainKind();
    let release!: () => void;
    const blocker = new Promise<void>((r) => (release = r));
    const realNow = new Date();
    await enqueueJob(
      db(),
      K,
      { mode: 'block' },
      { dedupeKey: `drain-${randomUUID()}`, runAfter: realNow },
    );
    const w = new JobWorker(
      db(),
      { [K]: () => blocker },
      {
        concurrency: 2,
        batchSize: 5,
        pollMs: 50,
        shutdownGraceMs: 150,
        perQueueRunning: 8,
        schedule: false,
        leaseMs: 10_000,
      },
      { info: () => undefined, warn: () => undefined, error: () => undefined },
    );
    w.start();
    for (let i = 0; i < 100 && w.status().inFlight === 0; i += 1)
      await new Promise((r) => setTimeout(r, 20));
    expect(w.status().inFlight).toBe(1);
    expect(w.live()).toBe(true);
    const res = await w.stop();
    release();
    expect(res.released).toBe(1);
    expect(w.status().state).toBe('STOPPED');
    expect(w.ready()).toBe(false);
    const { rows } = await db().query(
      `SELECT status, attempts, last_error_category FROM jobs WHERE payload->>'mode' = 'block'`,
    );
    expect(rows[0]).toMatchObject({
      status: 'QUEUED',
      attempts: 0,
      last_error_category: 'RELEASED_ON_SHUTDOWN',
    });
    const { rows: hb } = await db().query(
      `SELECT state FROM worker_heartbeats WHERE worker_id = $1`,
      [w.id],
    );
    expect(hb[0].state).toBe('STOPPED');
    await drainKind();
  });

  it('a killed worker process is recovered by lease expiry; its token can no longer acknowledge', async () => {
    await drainKind();
    await enqueueJob(
      db(),
      K,
      { mode: 'crash' },
      { dedupeKey: `crash-${randomUUID()}`, runAfter: new Date(Date.now() - 1000) },
    );
    const child = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/crash-worker.ts'], {
      env: { ...process.env, DATABASE_URL: DB_URL, LEASE_MS: '10000' },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    for (let i = 0; i < 300 && !out.includes('CLAIMED'); i += 1)
      await new Promise((r) => setTimeout(r, 50));
    const claimed = JSON.parse(out.slice(out.indexOf('[')).trim()) as {
      id: string;
      token: string;
    }[];
    expect(claimed).toHaveLength(1);
    child.kill('SIGKILL');
    await once(child, 'exit');
    const real = new Date();
    expect(await claimJobs(db(), 'rescuer', 5, real, { kinds: [K] })).toHaveLength(0); // lease still active
    const [r] = await claimJobs(db(), 'rescuer', 5, plus(11_000, real), { kinds: [K] });
    expect(r?.id).toBe(claimed[0]!.id);
    expect(r!.attempts).toBe(2);
    const ghost = { ...r!, lease_token: claimed[0]!.token };
    expect(await finishJob(db(), ghost, { ok: true }, plus(11_500, real), 1)).toBe('STALE');
    expect(await finishJob(db(), r!, { ok: true }, plus(11_600, real), 1)).toBe('SUCCEEDED');
  }, 60_000);

  it('retention purge deletes only old SUCCEEDED jobs; the database refuses anything else', async () => {
    await enq('purge-old');
    const [j] = await claimJobs(db(), 'p', 1, now, { kinds: [K] });
    await finishJob(db(), j!, { ok: true }, now, 0);
    await db().query(`UPDATE jobs SET completed_at = now() - interval '3 days' WHERE id = $1`, [
      j!.id,
    ]);
    await enq('purge-queued');
    const deadBefore = await count(db(), `SELECT count(*) AS n FROM jobs WHERE status = 'DEAD'`);
    const n = await purgeJobs(db(), new Date(), 48);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(await count(db(), `SELECT count(*) AS n FROM jobs WHERE id = $1`, [j!.id])).toBe(0);
    expect(await count(db(), `SELECT count(*) AS n FROM jobs WHERE status = 'DEAD'`)).toBe(
      deadBefore,
    );
    await expect(db().query(`DELETE FROM jobs WHERE status = 'QUEUED'`)).rejects.toMatchObject({
      code: '23001',
    });
    await expect(db().query(`TRUNCATE jobs`)).rejects.toMatchObject({ code: '42501' });
  });
});

describe('fan-out with backpressure and per-proposition idempotency', () => {
  it('evaluation planning stops at the queued-evaluation ceiling and checkpoints it', async () => {
    await db().query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), lease_token = NULL, locked_until = NULL WHERE status IN ('QUEUED', 'RUNNING')`,
    );
    await enqueueJob(
      db(),
      'PLAN_EVALUATION',
      { bucket: 1 },
      { dedupeKey: `plan-${randomUUID()}`, runAfter: now },
    );
    const r = await runWorkerOnce(db(), t.app.intel.handlers, now, {
      kinds: ['PLAN_EVALUATION'],
      limit: 1,
    });
    expect(r.succeeded).toBe(1);
    const queued = await count(
      db(),
      `SELECT count(*) AS n FROM jobs WHERE kind = 'EVALUATE_PROPOSITION' AND status = 'QUEUED'`,
    );
    expect(queued).toBe(100);
    const { rows } = await db().query(
      `SELECT state, details FROM pipeline_checkpoints WHERE name = 'eval-plan'`,
    );
    expect(rows[0].details.backpressure).toBe(true);
    // Every queued evaluation is one proposition, once (dedupe key per proposition and bucket).
    expect(
      await count(
        db(),
        `SELECT count(*) AS n FROM (SELECT payload->>'propositionId' FROM jobs WHERE kind = 'EVALUATE_PROPOSITION' AND status = 'QUEUED' GROUP BY 1 HAVING count(*) > 1) d`,
      ),
    ).toBe(0);
    await db().query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now() WHERE kind = 'EVALUATE_PROPOSITION' AND status = 'QUEUED'`,
    );
  });

  it('evaluation waits for upstream work, but is planned anyway once its deferrals are used up', async () => {
    await db().query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), lease_token = NULL, locked_until = NULL WHERE status IN ('QUEUED', 'RUNNING')`,
    );
    const at = { runAfter: now };
    await enqueueJob(
      db(),
      'SYNC_CATALOG',
      { runId: 'slow' },
      { ...at, dedupeKey: `slow-${randomUUID()}` },
    );
    const key = `plan-${randomUUID()}`;
    await enqueueJob(db(), 'PLAN_EVALUATION', { bucket: 2 }, { ...at, dedupeKey: key });
    const plan = () =>
      runWorkerOnce(db(), t.app.intel.handlers, now, { kinds: ['PLAN_EVALUATION'], limit: 1 });
    const queued = () =>
      count(
        db(),
        `SELECT count(*) AS n FROM jobs WHERE kind = 'EVALUATE_PROPOSITION' AND status = 'QUEUED'`,
      );
    expect(await plan()).toMatchObject({ claimed: 1, deferred: 1 });
    expect(await queued()).toBe(0);
    await db().query(`UPDATE jobs SET defer_count = $2 WHERE dedupe_key = $1`, [key, MAX_DEFERS]);
    expect(await plan()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(await queued()).toBe(100);
    await db().query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now() WHERE kind IN ('EVALUATE_PROPOSITION', 'SYNC_CATALOG') AND status = 'QUEUED'`,
    );
  });

  it('two concurrent evaluations of the same proposition produce one signal version', async () => {
    // Ingest data for a curated proposition, then race two evaluations of it.
    await enqueueJob(
      db(),
      'INGEST_OBSERVATIONS',
      {},
      { dedupeKey: `ing-${randomUUID()}`, runAfter: now },
    );
    for (let i = 0; i < 20; i += 1) {
      const r = await runWorkerOnce(db(), t.app.intel.handlers, now, {
        kinds: ['INGEST_OBSERVATIONS', 'INGEST_INSTRUMENT', 'COMPUTE_FEATURES'],
        limit: 50,
        concurrency: 4,
      });
      if (!r.claimed) break;
    }
    const prop = 'prop-mck-gte-1550-2027-03-31';
    for (const k of ['a', 'b'])
      await enqueueJob(
        db(),
        'EVALUATE_PROPOSITION',
        { propositionId: prop, bucket: 7 },
        { dedupeKey: `race-${k}-${randomUUID()}`, runAfter: now, queue: 'category:Crypto' },
      );
    const r = await runWorkerOnce(db(), t.app.intel.handlers, now, {
      kinds: ['EVALUATE_PROPOSITION'],
      limit: 2,
      concurrency: 2,
    });
    expect(r.succeeded).toBe(2);
    const { rows } = await db().query(
      `SELECT s.signal_id, count(v.*)::int AS versions FROM signals s JOIN signal_versions v ON v.signal_id = s.signal_id
        WHERE s.proposition_id = $1 GROUP BY s.signal_id`,
      [prop],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const x of rows) expect(x.versions).toBe(1);
  });
});

describe('bounded concurrency primitives', () => {
  it('KeyedLimiter never exceeds its per-key or global bound; mapBounded keeps order', async () => {
    const lim = new KeyedLimiter(2, 3);
    const active = new Map<string, number>();
    let global = 0;
    let maxGlobal = 0;
    const maxPer = new Map<string, number>();
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const key = `venue:${i % 4}`;
        return lim.run(key, async () => {
          active.set(key, (active.get(key) ?? 0) + 1);
          global += 1;
          maxGlobal = Math.max(maxGlobal, global);
          maxPer.set(key, Math.max(maxPer.get(key) ?? 0, active.get(key)!));
          await new Promise((r) => setTimeout(r, 2));
          active.set(key, active.get(key)! - 1);
          global -= 1;
        });
      }),
    );
    expect(maxGlobal).toBeLessThanOrEqual(3);
    for (const v of maxPer.values()) expect(v).toBeLessThanOrEqual(2);
    expect(await mapBounded([3, 1, 2], 2, async (x) => x * 10)).toEqual([30, 10, 20]);
  });
});

describe('batch ingestion', () => {
  it('batch and row-by-row inserts are identical and idempotent', async () => {
    const inst = U1.observation.instruments.find(
      (i) => i.kind === 'INDEX' && i.instrumentId.startsWith('qx'),
    )!;
    // Older than anything the pipeline ingests (it fetches a recent window), so every row is new.
    const bars = await U1.observation.fetchBars(inst.instrumentId, plus(-3600_000 * 24 * 30), 1200);
    expect(bars.length).toBeGreaterThan(500); // crosses the 500-row chunk boundary
    const fresh = bars.slice(-1100);
    const a = await insertBarsBatch(db(), fresh.slice(0, 600));
    const b = await insertBarsRowByRow(db(), fresh.slice(600));
    expect(a + b).toBe(1100);
    expect(await insertBarsBatch(db(), fresh)).toBe(0); // all present: ON CONFLICT DO NOTHING
    const { rows } = await db().query(
      `SELECT close::text, source_id, data_class FROM market_observations WHERE instrument_id = $1 AND observed_at = $2`,
      [inst.instrumentId, fresh[700]!.observedAt],
    );
    expect(rows[0]).toMatchObject({
      close: expect.any(String),
      source_id: fresh[700]!.sourceId,
      data_class: 'SYNTHETIC',
    });
  });
});

describe('cursor pagination and discovery filters', () => {
  it('walks every proposition exactly once; a cursor cannot be replayed under other filters or forged', async () => {
    const { client } = await registeredClient(t.app);
    const ids: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await client.get(
        `/propositions?status=ALL&limit=7${cursor ? `&cursor=${cursor}` : ''}`,
      );
      expect(res.statusCode).toBe(200);
      const body = res.json();
      ids.push(...body.items.map((i: { propositionId: string }) => i.propositionId));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor && pages < 100);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(
      await count(db(), `SELECT count(*) AS n FROM propositions WHERE mode = 'LIVE_SYNTHETIC'`),
    );
    const page1 = (await client.get('/propositions?status=ALL&limit=5')).json();
    expect(
      (await client.get(`/propositions?status=ACTIVE&limit=5&cursor=${page1.nextCursor}`))
        .statusCode,
    ).toBe(400);
    const forged = Buffer.from(JSON.stringify({ v: 1, k: ['zzz'], f: 'nope' })).toString(
      'base64url',
    );
    expect((await client.get(`/propositions?status=ALL&limit=5&cursor=${forged}`)).statusCode).toBe(
      400,
    );
    expect((await client.get('/propositions?limit=101')).statusCode).toBe(400);
    // Filters narrow without error; search uses the tsvector index path.
    const cat = (await client.get('/propositions?category=Sports&status=ALL&limit=100')).json();
    expect(cat.items.every((i: { category: string }) => i.category === 'Sports')).toBe(true);
    const search = (await client.get('/propositions?q=fictional&status=ALL&limit=3')).json();
    expect(search.items.length).toBeGreaterThan(0);
    expect(
      (await client.get(`/propositions?q=${encodeURIComponent("'); DROP TABLE x; --")}&limit=3`))
        .statusCode,
    ).toBe(200);
  });

  it('job and worker internals are not exposed on user routes; the ops view needs the operator secret', async () => {
    const { client } = await registeredClient(t.app);
    const status = (await client.get('/intel/status')).json();
    expect(JSON.stringify(status)).not.toMatch(/lease_token|worker|dead|jobs/i);
    expect((await client.get('/internal/ops/status')).statusCode).toBeGreaterThanOrEqual(401);
    expect(
      (await t.app.inject({ method: 'GET', url: '/internal/ops/status' })).statusCode,
    ).toBeGreaterThanOrEqual(401);
  });
});

describe('alert delivery limits', () => {
  it('the hourly rate limit holds under concurrent deliveries; duplicates are absorbed', async () => {
    // Evaluate everything at T0 so many published signal versions exist.
    await db().query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), lease_token = NULL, locked_until = NULL WHERE status IN ('QUEUED', 'RUNNING')`,
    );
    const { rows: props } = await db().query(
      `SELECT p.proposition_id FROM propositions p JOIN catalog_entity_state c ON c.entity_kind = 'PROPOSITION' AND c.entity_id = p.proposition_id
        WHERE c.status = 'ACTIVE' AND p.kind = 'THRESHOLD' ORDER BY 1 LIMIT 60`,
    );
    for (const p of props)
      await enqueueJob(
        db(),
        'EVALUATE_PROPOSITION',
        { propositionId: p.proposition_id, bucket: 9 },
        { dedupeKey: `rl-${p.proposition_id}`, runAfter: now, queue: 'category:Crypto' },
      );
    for (let i = 0; i < 10; i += 1) {
      const r = await runWorkerOnce(db(), t.app.intel.handlers, now, {
        kinds: ['EVALUATE_PROPOSITION'],
        limit: 20,
        concurrency: 4,
      });
      if (!r.claimed) break;
    }
    const { rows: versions } = await db().query(
      `SELECT v.signal_id, v.version, s.proposition_id FROM signal_versions v JOIN signals s ON s.signal_id = v.signal_id
        WHERE (v.publication->>'publishable')::boolean AND s.proposition_id = ANY ($1) ORDER BY 1, 2 LIMIT 40`,
      [props.map((p) => p.proposition_id)],
    );
    expect(versions.length).toBeGreaterThan(25);
    const { userId, client } = await registeredClient(t.app);
    alertUser = { userId, client };
    await db().query(
      `INSERT INTO alert_preferences (user_id, enabled, invalidated) VALUES ($1, true, true)`,
      [userId],
    );
    for (const p of new Set(versions.map((v) => v.proposition_id)))
      await db().query(
        `INSERT INTO watchlist_items (user_id, proposition_id, active) VALUES ($1, $2, true) ON CONFLICT DO NOTHING`,
        [userId, p],
      );
    const deliver = (v: { signal_id: string; version: number }) =>
      deliverAlert(db(), { signalId: v.signal_id, version: v.version, kind: 'INVALIDATED' }, now);
    const results = await Promise.all(versions.map(deliver));
    const mine = await count(db(), `SELECT count(*) AS n FROM alerts WHERE user_id = $1`, [userId]);
    expect(mine).toBe(20);
    expect(results.reduce((s, r) => s + r.rateLimited, 0)).toBeGreaterThanOrEqual(
      versions.length - 20,
    );
    // A retried delivery of an already-delivered alert is a duplicate, not a second alert.
    const { rows: delivered } = await db().query(
      `SELECT signal_id, version FROM alerts WHERE user_id = $1 LIMIT 1`,
      [userId],
    );
    const retry = await deliver(delivered[0]);
    expect(retry).toMatchObject({ duplicates: 1, inserted: 0, rateLimited: 0 });
    expect(await count(db(), `SELECT count(*) AS n FROM alerts WHERE user_id = $1`, [userId])).toBe(
      20,
    );
    expect(
      await count(
        db(),
        `SELECT count(*) AS n FROM alert_suppressions WHERE reason = 'RATE_LIMITED'`,
      ),
    ).toBeGreaterThan(0);
  }, 120_000);
});

describe('settlement and evaluation (signal-eval-v1)', () => {
  const FAR = new Date('2031-01-01T00:00:00Z');

  it('binary events settle only from recorded outcomes; disputed and unresolved ones never do', async () => {
    now = FAR;
    const { settlePropositions } = await import('../src/intel/settlement');
    await settlePropositions(db(), FAR, undefined, U1);
    const bin = U1.generated.propositions.filter((p) => p.kind === 'BINARY_EVENT' && !p.malformed);
    const res = async (id: string) =>
      (
        await db().query(
          `SELECT outcome, data_class FROM proposition_resolutions WHERE proposition_id = $1`,
          [id],
        )
      ).rows[0];
    const recorded = bin.filter((p) => p.lifecycle === 'RESOLVED');
    const disputed = bin.filter((p) => p.lifecycle === 'DISPUTED');
    const open = bin.filter((p) => p.lifecycle === 'ACTIVE');
    expect(recorded.length * disputed.length * open.length).toBeGreaterThan(0);
    for (const p of recorded)
      expect(await res(p.propositionId)).toMatchObject({
        outcome: p.recordedOutcome,
        data_class: 'SYNTHETIC',
      });
    for (const p of [...disputed, ...open]) expect(await res(p.propositionId)).toBeUndefined(); // never fabricated
    const { rows } = await db().query(
      `SELECT DISTINCT status FROM catalog_entity_state WHERE entity_id = ANY ($1)`,
      [disputed.map((p) => p.propositionId)],
    );
    expect(rows.map((r) => r.status)).toEqual(['DISPUTED']);
  });

  it('scores every eligible published version, traded or not, idempotently and per dataset', async () => {
    const { scoreSignals, evaluationReport } = await import('../src/intel/scoring');
    const eligible = await count(
      db(),
      `SELECT count(*) AS n FROM signal_versions v JOIN signals s ON s.signal_id = v.signal_id
         LEFT JOIN proposition_resolutions r ON r.proposition_id = s.proposition_id
        WHERE (v.publication->>'publishable')::boolean IS TRUE AND (
          (s.strategy = 'PRICE_SCALP' AND (v.content->>'generatedAt')::timestamptz + make_interval(secs => (v.content->>'maxHoldSeconds')::int) <= $1)
          OR (s.strategy = 'PROBABILITY_VALUE' AND r.outcome IN ('YES', 'NO', 'VOID')))`,
      [FAR.toISOString()],
    );
    expect(eligible).toBeGreaterThan(20);
    const r1 = await scoreSignals(db(), provider(), FAR, {
      runId: `score-${randomUUID()}`,
      limit: 5000,
    });
    expect(r1.evaluated + r1.skipped).toBe(eligible);
    expect(r1.skipped).toBe(0);
    expect(await count(db(), `SELECT count(*) AS n FROM signal_evaluations`)).toBe(eligible);
    // Not only traded forecasts: untriggered and never-paper-traded versions are scored too.
    expect(
      await count(db(), `SELECT count(*) AS n FROM signal_evaluations WHERE NOT triggered`),
    ).toBeGreaterThan(0);
    expect(
      await count(
        db(),
        `SELECT count(*) AS n FROM signal_evaluations e WHERE NOT EXISTS (SELECT 1 FROM signal_paper_links l WHERE l.signal_id = e.signal_id)`,
      ),
    ).toBe(eligible);
    const r2 = await scoreSignals(db(), provider(), FAR, {
      runId: `score-${randomUUID()}`,
      limit: 5000,
    });
    expect(r2.evaluated).toBe(0); // idempotent per (signal, version, methodology)

    const live = await evaluationReport(db(), 'strategy');
    expect(live.datasets.map((d) => `${d.dataClass}|${d.mode}`)).toEqual([
      'SYNTHETIC|LIVE_SYNTHETIC',
    ]);
    // Signals can only be LIVE_SYNTHETIC (DB CHECK), so live evaluation can never absorb replay data;
    // replay forecasts are scored separately by /performance (intel.test.ts).
    await expect(
      db().query(`UPDATE signals SET mode = 'REPLAY' WHERE false`),
    ).rejects.toMatchObject({ code: '42501' });
    // Thin cohorts report counts only; every reported cohort carries its sample-size flags.
    const byAsset = await evaluationReport(db(), 'asset');
    const cohorts = byAsset.datasets[0]!.signalQuality as {
      n: number;
      suppressed: boolean;
      insufficientSample: boolean;
      triggerRate: string | null;
      triggerRateCi: unknown;
    }[];
    expect(cohorts.length).toBeGreaterThan(1);
    for (const c of cohorts) {
      expect(c.suppressed).toBe(c.n < 10);
      expect(c.insufficientSample).toBe(c.n < 30);
      if (c.suppressed) expect(c.triggerRate === null && c.triggerRateCi === null).toBe(true);
      else expect(c.triggerRate).not.toBeNull();
    }
    expect(cohorts.some((c) => c.suppressed)).toBe(true);

    // Data classes are never mixed. A non-synthetic forecast is excluded from the synthetic scores and
    // counted; a non-synthetic evaluation becomes its own dataset and leaves the synthetic one unchanged.
    const { client } = await registeredClient(t.app);
    const perfBefore = (await client.get('/performance')).json();
    const { rows: resolved } = await db().query(
      `SELECT proposition_id FROM proposition_resolutions WHERE outcome IN ('YES', 'NO') LIMIT 1`,
    );
    await db().query(
      `INSERT INTO forecasts (mode, run_id, proposition_id, probability_yes, probability_low, probability_high, model_version, horizon_seconds, as_of, data_class)
       VALUES ('REPLAY', 'mix-test', $1, '0.99', '0.98', '1', 'mix-test', 3600, $2, 'VENUE_API')`,
      [resolved[0].proposition_id, FAR.toISOString()],
    );
    const perfAfter = (await client.get('/performance')).json();
    expect(perfAfter.excludedNonSynthetic).toBe(1);
    expect(perfAfter.forecasting).toEqual(perfBefore.forecasting);
    expect(perfAfter.warnings.join(' ')).toMatch(/never combined/);
    const { rows: unscored } = await db().query(
      `SELECT v.signal_id, v.version FROM signal_versions v WHERE NOT EXISTS
         (SELECT 1 FROM signal_evaluations e WHERE e.signal_id = v.signal_id AND e.version = v.version) LIMIT 1`,
    );
    const evCols = (
      await db().query(
        `SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS c FROM information_schema.columns
          WHERE table_name = 'signal_evaluations' AND column_name NOT IN ('signal_id', 'version', 'data_class')`,
      )
    ).rows[0].c as string;
    await db().query(
      `INSERT INTO signal_evaluations (signal_id, version, data_class, ${evCols})
       SELECT $1, $2, 'VENUE_API', ${evCols} FROM signal_evaluations LIMIT 1`,
      [unscored[0].signal_id, unscored[0].version],
    );
    const mixed = await evaluationReport(db(), 'strategy');
    expect(mixed.datasets.map((d) => `${d.dataClass}|${d.mode}`).sort()).toEqual([
      'SYNTHETIC|LIVE_SYNTHETIC',
      'VENUE_API|LIVE_SYNTHETIC',
    ]);
    expect(mixed.datasets.find((d) => d.dataClass === 'SYNTHETIC')).toEqual(live.datasets[0]);
  }, 120_000);
});

describe('user lists: keyset pagination and tenant isolation', () => {
  type C = Awaited<ReturnType<typeof registeredClient>>['client'];
  async function walk(client: C, base: string, key: string, limit: number) {
    const ids: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const sep = base.includes('?') ? '&' : '?';
      const res = await client.get(
        `${base}${sep}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`,
      );
      expect(res.statusCode).toBe(200);
      const body = res.json();
      ids.push(...body.items.map((i: Record<string, string>) => i[key]));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor && pages < 500);
    return { ids, pages };
  }

  it('signals, watchlist and alerts each list every row exactly once', async () => {
    const { client } = alertUser;
    // The feed defaults to live signals; at this clock (2031) all have expired, so walk the history.
    expect((await client.get('/signals?limit=9')).json().items).toHaveLength(0);
    const sig = await walk(client, '/signals?live=false', 'signalId', 9);
    expect(sig.pages).toBeGreaterThan(2);
    expect(new Set(sig.ids).size).toBe(sig.ids.length);
    expect(sig.ids.length).toBe(await count(db(), `SELECT count(*) AS n FROM signals`));
    const wl = await walk(client, '/watchlist', 'proposition_id', 4);
    expect(new Set(wl.ids).size).toBe(wl.ids.length);
    expect(wl.ids.length).toBe(
      await count(db(), `SELECT count(*) AS n FROM watchlist_items WHERE user_id = $1 AND active`, [
        alertUser.userId,
      ]),
    );
    expect(wl.pages).toBeGreaterThan(2);
    const al = await walk(client, '/alerts', 'id', 6);
    expect(al.ids).toHaveLength(20);
    expect(new Set(al.ids).size).toBe(20);
  });

  it('another user sees none of these rows and cannot act on them', async () => {
    const other = await registeredClient(t.app);
    expect((await other.client.get('/alerts?limit=100')).json().items).toHaveLength(0);
    expect((await other.client.get('/watchlist?limit=100')).json().items).toHaveLength(0);
    const { rows } = await db().query(`SELECT id FROM alerts WHERE user_id = $1 LIMIT 1`, [
      alertUser.userId,
    ]);
    const id = rows[0].id as string;
    for (const path of ['browser-attempt', 'browser-status'])
      expect(
        (
          await other.client.post(`/alerts/${id}/${path}`, {
            permission: 'granted',
            status: 'API_INVOKED',
          })
        ).statusCode,
      ).toBe(404);
    expect((await other.client.post(`/alerts/${id}/read`, {})).statusCode).toBe(404);
    // A cursor minted for one user's list does not reveal anything to another.
    const page = (await alertUser.client.get('/alerts?limit=2')).json();
    expect(
      (await other.client.get(`/alerts?limit=2&cursor=${page.nextCursor}`)).json().items,
    ).toHaveLength(0);
    // The owner's browser attempt is decided once (forward-only). At this clock (2031) the alert has
    // expired, so the server refuses the browser notification whatever the permission.
    const own = await alertUser.client.post(`/alerts/${id}/browser-attempt`, {
      permission: 'granted',
    });
    expect(own.json()).toMatchObject({ invoke: false, status: 'SKIPPED_EXPIRED' });
    expect(
      (
        await alertUser.client.post(`/alerts/${id}/browser-attempt`, { permission: 'granted' })
      ).json(),
    ).toMatchObject({ invoke: false, status: 'SKIPPED_EXPIRED' });
    // No outcome can be reported for an attempt that was never claimed.
    expect(
      (
        await alertUser.client.post(`/alerts/${id}/browser-status`, { status: 'API_INVOKED' })
      ).json(),
    ).toMatchObject({ recorded: false });
    for (const body of [{ status: 'SHOWN' }, { status: 'PWNED' }])
      expect((await alertUser.client.post(`/alerts/${id}/browser-status`, body)).statusCode).toBe(
        400,
      );
    expect(
      (await alertUser.client.post(`/alerts/${id}/browser-attempt`, { permission: 'maybe' }))
        .statusCode,
    ).toBe(400);
  });
});
