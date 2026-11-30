import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/pool';
import {
  claimJobs,
  claimJobsDetailed,
  enqueueJob,
  finishJob,
  heartbeat,
  releaseJob,
  runWorkerOnce,
  type JobKind,
} from '../src/intel/jobs';
import { setQueueLimit } from '../src/intel/ops';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl } from './env';
import { count, makeApp, type TestContext } from './helpers';

/**
 * Build 4 Workstream B — the per-queue running limit is a HARD invariant across independent workers.
 *
 * Detector: a test-only DEFERRED constraint trigger (installed as owner in this file's own database) runs at
 * every commit that leaves a job RUNNING, serialises on one advisory lock, and records a violation whenever a
 * queue's live RUNNING count exceeds its shared limit. Because it counts committed state under a lock at
 * commit time, it observes overruns that point-in-time sampling would miss. Real child processes contend
 * through PostgreSQL only.
 */

const DB_URL = isolatedUrl(TEST_DATABASE_URL, 'fairness');
const ADMIN_URL = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'fairness');
const NOW = new Date('2026-12-03T09:00:00Z');
const K: JobKind = 'EVALUATE_SIGNALS';
const K2: JobKind = 'PURGE_JOBS';
let t: TestContext;
let admin: pg.Pool;
const db = () => t.db as Db;
const plus = (ms: number, base = NOW) => new Date(base.getTime() + ms);

async function enq(queue: string, n: number, kind: JobKind = K, at = NOW) {
  for (let i = 0; i < n; i += 1)
    await enqueueJob(
      db(),
      kind,
      {},
      { dedupeKey: `${queue}-${randomUUID()}`, runAfter: at, queue },
    );
}
const running = (queue: string, at = NOW) =>
  count(
    db(),
    `SELECT count(*) AS n FROM jobs WHERE queue = $1 AND status = 'RUNNING' AND locked_until >= $2`,
    [queue, at.toISOString()],
  );
const violations = () => count(db(), `SELECT count(*) AS n FROM fairness_violations`);
async function limit(queue: string, n: number) {
  await setQueueLimit(db(), queue, n);
}
/** Settle every open job so tests start from an empty queue state. */
async function settleAll() {
  await admin.query(
    `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), lease_token = NULL, locked_until = NULL
      WHERE status IN ('QUEUED', 'RUNNING')`,
  );
}

function worker(env: Record<string, string>) {
  const p = spawn(process.execPath, ['--import', 'tsx', 'test/fixtures/claim-loop.ts'], {
    env: { ...process.env, DATABASE_URL: DB_URL, NOW: NOW.toISOString(), ...env },
  });
  let out = '';
  p.stdout.on('data', (d) => (out += String(d)));
  p.stderr.on('data', (d) => (out += String(d)));
  return once(p, 'exit').then(([code]) => {
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    if (code !== 0 || !line) throw new Error(`worker failed (${code}): ${out.slice(-500)}`);
    return JSON.parse(line.slice(7)) as {
      claimed: string[];
      finished: number;
      holding: number;
      reasons: Record<string, number>;
    };
  });
}

beforeAll(async () => {
  t = await makeApp({
    now: () => NOW,
    env: { DATABASE_URL: DB_URL, INTEL_PIPELINE_MODE: 'off', DATABASE_POOL_MAX: '20' },
  });
  admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
  await admin.query(`
    CREATE TABLE fairness_violations (id serial PRIMARY KEY, queue text, running int, lim int, at timestamptz DEFAULT clock_timestamp());
    CREATE FUNCTION fairness_check() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE n int; l int;
    BEGIN
      PERFORM pg_advisory_xact_lock(4242);
      IF NEW.status = 'RUNNING' THEN
        SELECT count(*) INTO n FROM jobs WHERE queue = NEW.queue AND status = 'RUNNING' AND locked_until >= NEW.started_at;
        SELECT COALESCE((SELECT max_running FROM queue_limits WHERE queue = NEW.queue),
                        (SELECT max_running FROM queue_limits WHERE queue = '*')) INTO l;
        IF n > l THEN INSERT INTO fairness_violations (queue, running, lim) VALUES (NEW.queue, n, l); END IF;
      END IF;
      RETURN NULL;
    END $f$;
    CREATE CONSTRAINT TRIGGER fairness_check AFTER UPDATE ON jobs DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION fairness_check();
    GRANT SELECT, INSERT ON fairness_violations TO synodos_app;
    GRANT USAGE ON SEQUENCE fairness_violations_id_seq TO synodos_app;`);
});
afterAll(async () => {
  await admin?.end();
  await t?.close();
});
beforeEach(async () => {
  await settleAll();
  await admin.query(`TRUNCATE fairness_violations`);
});

describe('hard per-queue limit across independent worker processes', () => {
  it('1. four processes contending for one queue (mixed kinds and process caps) never exceed the limit', async () => {
    await limit('q:one', 4);
    await enq('q:one', 120, K);
    await enq('q:one', 120, K2);
    const results = await Promise.all([
      worker({ KINDS: K, CAP: '6', SEED: '1' }),
      worker({ KINDS: K2, CAP: '6', SEED: '2' }),
      worker({ CAP: '3', SEED: '3' }),
      worker({ CAP: '50', SEED: '4' }),
    ]);
    expect(await violations()).toBe(0);
    const all = results.flatMap((r) => r.claimed);
    expect(new Set(all).size).toBe(all.length); // no job handed to two workers
    expect(all.length).toBeGreaterThan(20); // real contention, real progress
    expect(await running('q:one')).toBeLessThanOrEqual(4);
    // Capacity refusals were observed and named.
    expect(results.reduce((s, r) => s + (r.reasons.QUEUE_AT_CAPACITY ?? 0), 0)).toBeGreaterThan(0);
  }, 120_000);

  it('2. several processes across several queues: each queue keeps its own limit and every queue progresses', async () => {
    await limit('q:a', 2);
    await limit('q:b', 3);
    await limit('q:c', 5);
    for (const q of ['q:a', 'q:b', 'q:c']) await enq(q, 60);
    const results = await Promise.all(
      [1, 2, 3, 4].map((s) => worker({ CAP: '10', SEED: String(s), BATCH: '4' })),
    );
    expect(await violations()).toBe(0);
    const ids = results.flatMap((r) => r.claimed);
    const { rows } = await db().query<{ queue: string; n: number }>(
      `SELECT queue, count(*)::int AS n FROM jobs WHERE id = ANY ($1::bigint[]) GROUP BY queue`,
      [ids],
    );
    for (const q of ['q:a', 'q:b', 'q:c'])
      expect(rows.find((r) => r.queue === q)?.n ?? 0).toBeGreaterThan(0);
  }, 120_000);
});

describe('crashes, leases and stale owners', () => {
  it('3–4. capacity held by a crashed worker returns only when its lease expires; the job is then reclaimed', async () => {
    await limit('q:crash', 2);
    await enq('q:crash', 3);
    const held = await claimJobs(db(), 'crashing', 5, NOW, { leaseMs: 10_000 });
    expect(held).toHaveLength(2);
    // The process "dies": no heartbeat, no finish. Within the lease the capacity is still taken.
    const blocked = await claimJobsDetailed(db(), 'other', 5, plus(5_000), { leaseMs: 10_000 });
    expect(blocked.jobs).toHaveLength(0);
    expect(blocked.queues.find((q) => q.queue === 'q:crash')?.reason).toBe('QUEUE_AT_CAPACITY');
    // After expiry, capacity is recovered and the abandoned jobs are reclaimed with new tokens.
    const after = await claimJobs(db(), 'other', 5, plus(11_000), { leaseMs: 10_000 });
    expect(after).toHaveLength(2);
    expect(after.every((j) => j.attempts === 2 || j.attempts === 1)).toBe(true);
    expect(after.filter((j) => held.some((h) => h.id === j.id))).toHaveLength(
      after.filter((j) => j.attempts === 2).length,
    );
    for (const h of held) expect(await heartbeat(db(), h, plus(11_500), 10_000)).toBe(false);
    expect(await running('q:crash', plus(11_000))).toBe(2);
    expect(await violations()).toBe(0);
  });

  it('5. a stale worker cannot release or finish a newer reservation of the same job', async () => {
    await limit('q:stale', 1);
    await enq('q:stale', 1);
    const [a] = await claimJobs(db(), 'A', 1, NOW, { leaseMs: 10_000 });
    const [b] = await claimJobs(db(), 'B', 1, plus(11_000), { leaseMs: 10_000 });
    expect(b!.id).toBe(a!.id);
    expect(await releaseJob(db(), a!, plus(11_500))).toBe(false);
    expect(await finishJob(db(), a!, { ok: true }, plus(11_600), 1)).toBe('STALE');
    expect(await running('q:stale', plus(11_000))).toBe(1); // B's reservation intact
    // The queue stays full for others until B finishes.
    expect(await claimJobs(db(), 'C', 1, plus(12_000), { leaseMs: 10_000 })).toHaveLength(0);
    expect(await finishJob(db(), b!, { ok: true }, plus(12_000), 1)).toBe('SUCCEEDED');
  });

  it('6. retries and duplicate claims: one job, eight simultaneous claimers, exactly one winner; a retry respects the limit', async () => {
    await limit('q:dup', 1);
    await enq('q:dup', 1);
    const got = await Promise.all(
      Array.from({ length: 8 }, (_, i) => claimJobs(db(), `w${i}`, 1, NOW, { leaseMs: 10_000 })),
    );
    expect(got.flat()).toHaveLength(1);
    // Duplicate enqueue is absorbed by the dedupe key.
    const key = `dup-${randomUUID()}`;
    expect(await enqueueJob(db(), K, {}, { dedupeKey: key, runAfter: NOW, queue: 'q:dup' })).toBe(
      true,
    );
    expect(await enqueueJob(db(), K, {}, { dedupeKey: key, runAfter: NOW, queue: 'q:dup' })).toBe(
      false,
    );
    // The first job fails and is requeued; its retry competes for the same single slot.
    const first = got.flat()[0]!;
    expect(await finishJob(db(), first, { error: new Error('transient') }, NOW, 1)).toBe('RETRY');
    const later = plus(6_000);
    const next = await claimJobs(db(), 'x', 5, later, { leaseMs: 10_000 });
    expect(next).toHaveLength(1);
    expect(await claimJobs(db(), 'y', 5, later, { leaseMs: 10_000 })).toHaveLength(0);
    expect(await violations()).toBe(0);
  });
});

describe('saturation, fairness and limit changes', () => {
  it('7. saturation: a full queue refuses with QUEUE_AT_CAPACITY and frees exactly as jobs finish', async () => {
    await limit('q:sat', 2);
    await enq('q:sat', 10);
    const a = await claimJobs(db(), 'w', 10, NOW);
    expect(a).toHaveLength(2);
    const r = await claimJobsDetailed(db(), 'w', 10, NOW);
    expect(r.jobs).toHaveLength(0);
    expect(r.queues).toEqual([
      expect.objectContaining({
        queue: 'q:sat',
        reason: 'QUEUE_AT_CAPACITY',
        running: 2,
        limit: 2,
      }),
    ]);
    await finishJob(db(), a[0]!, { ok: true }, NOW, 1);
    expect(await claimJobs(db(), 'w', 10, NOW)).toHaveLength(1);
    // The backlog is visible to operators, not silently dropped.
    const { opsStatus } = await import('../src/intel/ops');
    const q = (await opsStatus(db(), NOW)).queues.find((x) => x.queue === 'q:sat')!;
    expect(q).toMatchObject({ running: 2, limit: 2, due: 7 });
  });

  it('8. a high-volume queue cannot starve low-volume queues', async () => {
    await limit('q:busy', 8);
    await enq('q:busy', 300);
    for (const q of ['q:s1', 'q:s2', 'q:s3', 'q:s4', 'q:s5']) await enq(q, 2);
    const got = await claimJobs(db(), 'w', 20, NOW);
    const by = (q: string) => got.filter((j) => j.queue === q).length;
    for (const q of ['q:s1', 'q:s2', 'q:s3', 'q:s4', 'q:s5']) expect(by(q)).toBe(2);
    expect(by('q:busy')).toBe(8);
    // Sustained: as busy work completes it never exceeds its limit and small queues were all served first.
    for (const j of got) await finishJob(db(), j, { ok: true }, NOW, 1);
    const again = await claimJobs(db(), 'w', 20, NOW);
    expect(again.every((j) => j.queue === 'q:busy')).toBe(true);
    expect(again).toHaveLength(8);
    expect(await violations()).toBe(0);
  });

  it('9. changing a source limit while jobs are pending: no pre-emption, new claims wait for the new limit', async () => {
    await limit('source:x', 4);
    await enq('source:x', 20);
    const held = await claimJobs(db(), 'w', 10, NOW);
    expect(held).toHaveLength(4);
    await limit('source:x', 1);
    expect(await claimJobs(db(), 'w', 10, NOW)).toHaveLength(0);
    for (const j of held.slice(0, 2)) await finishJob(db(), j, { ok: true }, NOW, 1);
    expect(await claimJobs(db(), 'w', 10, NOW)).toHaveLength(0); // 2 running > 1
    for (const j of held.slice(2)) await finishJob(db(), j, { ok: true }, NOW, 1);
    expect(await claimJobs(db(), 'w', 10, NOW)).toHaveLength(1);
    await limit('source:x', 6);
    expect(await claimJobs(db(), 'w', 10, NOW)).toHaveLength(5);
    expect(await running('source:x')).toBe(6);
    // Every change is recorded and audited.
    expect(
      await count(db(), `SELECT count(*) AS n FROM queue_limit_events WHERE queue = 'source:x'`),
    ).toBe(3);
    expect(
      await count(
        db(),
        `SELECT count(*) AS n FROM audit_events WHERE action = 'ops.queue_limit_changed' AND entity_id = 'source:x'`,
      ),
    ).toBe(3);
    // The runtime role cannot rewrite the history of limit changes.
    await expect(db().query(`UPDATE queue_limit_events SET new_limit = 99`)).rejects.toMatchObject({
      code: '42501',
    });
    expect(await violations()).toBe(0);
  });

  it('a missing default limit fails closed (nothing is claimed)', async () => {
    await enq('q:nolimit', 3);
    await admin.query(`DELETE FROM queue_limits WHERE queue = '*'`);
    try {
      const r = await claimJobsDetailed(db(), 'w', 5, NOW);
      expect(r.jobs).toHaveLength(0);
      expect(r.queues[0]).toMatchObject({ reason: 'QUEUE_AT_CAPACITY', limit: 0 });
    } finally {
      await admin.query(`INSERT INTO queue_limits (queue, max_running) VALUES ('*', 8)`);
    }
  });
});

describe('restart and recovery', () => {
  it('10. a worker that dies after its side effects but before acknowledging is recovered without duplicate signal versions', async () => {
    // Prepare data for a curated proposition (synthetic), then evaluate it.
    await t.app.intel.syncCatalog();
    await enqueueJob(
      db(),
      'INGEST_OBSERVATIONS',
      {},
      { dedupeKey: `ing-${randomUUID()}`, runAfter: NOW },
    );
    for (let i = 0; i < 20; i += 1) {
      const r = await runWorkerOnce(db(), t.app.intel.handlers, NOW, {
        kinds: ['INGEST_OBSERVATIONS', 'INGEST_INSTRUMENT', 'COMPUTE_FEATURES'],
        limit: 50,
        concurrency: 4,
      });
      if (!r.claimed) break;
    }
    const prop = 'prop-mck-gte-1550-2027-03-31';
    await enqueueJob(
      db(),
      'EVALUATE_PROPOSITION',
      { propositionId: prop, bucket: 1 },
      { dedupeKey: `eval-crash-${randomUUID()}`, runAfter: NOW, queue: 'category:Crypto' },
    );
    const [job] = await claimJobs(db(), 'doomed', 1, NOW, {
      kinds: ['EVALUATE_PROPOSITION'],
      leaseMs: 10_000,
    });
    // Run the real handler, then "crash": no finishJob. The job stays RUNNING with a lease.
    await t.app.intel.handlers.EVALUATE_PROPOSITION!(job!, {
      job: job!,
      workerId: 'doomed',
      now: () => NOW,
      signal: new AbortController().signal,
      complete: () =>
        Promise.reject(new Error('EVALUATE_PROPOSITION does not complete in-transaction')),
      fence: async (tx) => {
        const { fenceJob } = await import('../src/intel/jobs');
        await fenceJob(tx, job!, NOW);
      },
    });
    const versions = await count(
      db(),
      `SELECT count(*) AS n FROM signal_versions v JOIN signals s ON s.signal_id = v.signal_id WHERE s.proposition_id = $1`,
      [prop],
    );
    expect(versions).toBeGreaterThan(0);
    // A new worker after lease expiry re-runs the same job; the evaluation is idempotent.
    const r = await runWorkerOnce(db(), t.app.intel.handlers, plus(11_000), {
      kinds: ['EVALUATE_PROPOSITION'],
      limit: 5,
      leaseMs: 10_000,
    });
    expect(r.succeeded).toBe(1);
    expect(
      await count(
        db(),
        `SELECT count(*) AS n FROM signal_versions v JOIN signals s ON s.signal_id = v.signal_id WHERE s.proposition_id = $1`,
        [prop],
      ),
    ).toBe(versions);
    expect(
      await count(
        db(),
        `SELECT count(*) AS n FROM (SELECT signal_id, content_hash FROM signal_versions GROUP BY 1, 2 HAVING count(*) > 1) d`,
      ),
    ).toBe(0);
    const { rows } = await db().query(`SELECT status, attempts FROM jobs WHERE id = $1`, [job!.id]);
    expect(rows[0]).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
  });
});
