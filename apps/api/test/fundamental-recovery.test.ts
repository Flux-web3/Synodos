import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { createPool, type Db } from '../src/db/pool';
import { enqueueFundamentalSource } from '../src/intel/eventIngestion';
import {
  claimJobsDetailed,
  enqueueJob,
  requeueFailedScans,
  runWorkerOnce,
  schedulePipeline,
  type JobKind,
} from '../src/intel/jobs';
import { deadJobs, opsStatus, retryDeadJobs } from '../src/intel/ops';
import { BLS, FED, USGS, fedFeed, feed, offlineFetch, titles } from './fixtures/official-feeds';
import { FIXED_NOW, makeApp, type TestContext } from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';

/**
 * Official sources that fail for longer than the attempts of one job last (about 75 seconds): the scans go on
 * by themselves, one chain per source, and everybody who looks can see what is wrong. As in
 * fundamental-wiring.test.ts every job runs through the queue with the handlers of the application.
 */
const K: JobKind = 'INGEST_FUNDAMENTAL_EVENTS';
const RUNTIME = isolatedUrl(TEST_DATABASE_URL, 'recovery');
const OWNER = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'recovery');
const MIN = 60_000;

describe('recovery of official source scans', () => {
  let t: TestContext;
  let owner: Db;
  let clock = new Date(FIXED_NOW);
  let answer: (source: string) => Response | Promise<Response>;
  const fetched: { source: string; at: number }[] = [];
  let warn: MockInstance;
  let error: MockInstance;
  let info: MockInstance;

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      offlineFetch((source) => {
        fetched.push({ source, at: clock.getTime() });
        return answer(source);
      }),
    );
    t = await makeApp({
      env: { DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: OWNER },
      now: () => clock,
    });
    owner = createPool(testConfig({ DATABASE_URL: OWNER }));
    for (const source of [BLS, FED, USGS])
      await owner.query(
        `INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, can_ingest,
           can_store_metadata, can_store_headline, can_derive, can_display_title, can_display_derived,
           can_retain_history, attribution_text, terms_reference, terms_evidence_sha256)
         VALUES ($1, 1, 'APPROVED', '2026-01-01', '2099-01-01', true, true, true, true, true, true, true,
           'Offline attribution', 'https://example.org/terms', $2)`,
        [source, 'a'.repeat(64)],
      );
    warn = vi.spyOn(t.app.log, 'warn');
    error = vi.spyOn(t.app.log, 'error');
    info = vi.spyOn(t.app.log, 'info');
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await owner?.end();
    await t?.close();
  });
  beforeEach(async () => {
    clock = new Date(FIXED_NOW);
    fetched.length = 0;
    // Finished rows are nobody's work: a scan of an earlier test must not be started again in this one.
    await owner.query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), lease_token = NULL, locked_until = NULL`,
    );
    await owner.query(`DELETE FROM pipeline_checkpoints`);
    await owner.query(
      'UPDATE intel_content_sources SET enabled = true WHERE source_id = ANY ($1)',
      [[BLS, FED, USGS]],
    );
    for (const spy of [warn, error, info]) spy.mockClear();
  });

  const work = () =>
    runWorkerOnce(t.db, t.app.intel.handlers, clock, { kinds: [K], clock: () => clock });
  const down = () => new Response('maintenance', { status: 503 });
  /** Time passes; every 5 seconds the scheduler ticks and the queue is worked off, as in a worker. */
  async function pass(ms: number, step = 5_000) {
    for (const end = clock.getTime() + ms; clock.getTime() < end;) {
      clock = new Date(Math.min(end, clock.getTime() + step));
      await requeueFailedScans(t.db, clock);
      while ((await work()).claimed);
    }
  }
  const jobs = async (source: string, status?: string) =>
    (
      await t.db.query(
        `SELECT id::text, status, attempts, requeue_count, error_class, last_error, run_after, payload FROM jobs
          WHERE kind = $1 AND payload->>'sourceId' = $2 AND status = COALESCE($3, status)
            AND created_at >= $4 ORDER BY jobs.id`,
        [K, source, status ?? null, started],
      )
    ).rows;
  let started: Date;
  beforeEach(async () => {
    started = (await owner.query('SELECT clock_timestamp() AS at')).rows[0]!.at as Date;
  });
  const start = async (source: string, scanId: string = randomUUID()) =>
    expect(await enqueueFundamentalSource(t.db, source, clock, { scanId })).toBe(true);
  const count = async (title: string) =>
    (
      await t.db.query(
        'SELECT count(*)::int AS n FROM intel_source_observations WHERE headline = $1',
        [title],
      )
    ).rows[0]!.n as number;
  const state = async (source: string) =>
    (await opsStatus(t.db, clock)).fundamentalSources.find(
      (s: { source_id: string }) => s.source_id === source,
    );
  const scans = (spy: MockInstance) =>
    spy.mock.calls
      .map(([o, message]) => ({ ...(o as { fundamentalScan?: object })?.fundamentalScan, message }))
      .filter((l) => 'sourceId' in l);

  it('an outage longer than all attempts ends without an operator, and polling goes on', async () => {
    answer = down;
    await start(FED);
    await work();
    await pass(4 * MIN);
    // All five attempts are used: what used to be the end of every further scan of this source.
    expect(await jobs(FED)).toMatchObject([{ status: 'DEAD', attempts: 5, requeue_count: 0 }]);
    expect(fetched).toHaveLength(5);

    answer = () => new Response(fedFeed('After the outage'));
    await pass(10 * MIN);
    expect(await count('After the outage')).toBe(1);
    const [recovered, next, ...more] = await jobs(FED);
    expect(recovered).toMatchObject({ status: 'SUCCEEDED', attempts: 1, requeue_count: 1 });
    expect(next).toMatchObject({ status: 'QUEUED', attempts: 0, requeue_count: 0 });
    expect(more).toEqual([]);
    // The regular interval again, and the feed is read again when it has passed.
    const n = fetched.length;
    await pass(15 * MIN);
    expect(fetched).toHaveLength(n + 1);
    expect(await count('After the outage')).toBe(1);
    expect(await jobs(FED, 'QUEUED')).toHaveLength(1);
    expect(await jobs(FED, 'DEAD')).toEqual([]);
  });

  it('a time limit counts as an outage', async () => {
    answer = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
    await start(BLS);
    await work();
    expect((await jobs(BLS))[0]).toMatchObject({
      status: 'QUEUED',
      attempts: 1,
      last_error: 'Official source did not answer within 15000 ms.',
    });
    answer = () => new Response(feed(BLS, 'after-timeout'));
    await pass(5_000);
    expect(await count(titles('after-timeout')[BLS]!)).toBe(1);
    expect(await state(BLS)).toMatchObject({ outcome: 'PROCESSED', failed_attempts: 0 });
  });

  it('a day without an answer: one job, pauses that grow to an hour, and always visible', async () => {
    answer = down;
    await start(FED);
    await work();
    await pass(24 * 60 * MIN, 30_000);
    const rows = await jobs(FED);
    expect(rows).toHaveLength(1);
    // Rounds of five attempts: after 5, 10, 20, 40 and then every 60 minutes.
    const rounds = fetched
      .map((f) => f.at)
      .filter((at, i, all) => i === 0 || at - all[i - 1]! > 4 * MIN);
    const pauses = rounds.slice(1).map((at, i) => Math.round((at - rounds[i]!) / MIN));
    expect(pauses.slice(0, 5).every((p, i) => p >= [5, 10, 20, 40, 60][i]!)).toBe(true);
    expect(pauses.slice(0, 5).every((p, i) => p <= [5, 10, 20, 40, 60][i]! + 8)).toBe(true);
    expect(Math.max(...pauses)).toBeLessThanOrEqual(68);
    expect(rounds.length).toBeGreaterThan(22);
    expect(fetched.length).toBeLessThanOrEqual(rounds.length * 5);
    expect(rows[0]!.requeue_count).toBe(rounds.length - 1);
    expect(await state(FED)).toMatchObject({
      state: 'FAILED',
      outcome: 'UNAVAILABLE',
      failed_attempts: fetched.length,
      last_error_category: 'FeedUnavailableError',
    });
    expect((await opsStatus(t.db, clock)).errorCategories).toContainEqual(
      expect.objectContaining({ kind: K, category: 'FeedUnavailableError' }),
    );
    answer = () => new Response(fedFeed('After a day'));
    await pass(70 * MIN, 30_000);
    expect(await count('After a day')).toBe(1);
    expect(await state(FED)).toMatchObject({ outcome: 'PROCESSED', failed_attempts: 0 });
  }, 120_000);

  it('several schedulers and workers at once start a failed scan once and run it once', async () => {
    answer = down;
    await start(FED);
    await work();
    await pass(4 * MIN);
    fetched.length = 0;
    clock = new Date(clock.getTime() + 10 * MIN);
    answer = () => new Response(fedFeed('Delivered once'));
    const counts = await Promise.all(
      Array.from({ length: 8 }, () => requeueFailedScans(t.db, clock)),
    );
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    await Promise.all([work(), work(), work(), work()]);
    expect(fetched).toHaveLength(1);
    expect(await count('Delivered once')).toBe(1);
    expect(await jobs(FED)).toMatchObject([
      { status: 'SUCCEEDED', requeue_count: 1 },
      { status: 'QUEUED' },
    ]);
  });

  it('a scheduler that had to wait for another one does not start the scan a second time', async () => {
    answer = down;
    await start(FED);
    await work();
    await pass(4 * MIN);
    clock = new Date(clock.getTime() + 10 * MIN);
    const first = await t.db.connect();
    try {
      await first.query('BEGIN');
      expect(await requeueFailedScans(first, clock)).toBe(1);
      // Its clock is ahead, so for it even the pause after the restart would be over.
      const second = requeueFailedScans(t.db, new Date(clock.getTime() + 120 * MIN));
      await vi.waitFor(async () =>
        expect(
          // As the role that waits: another one that is no superuser may not see this.
          (
            await t.db.query(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            )
          ).rows[0]!.n,
        ).toBe(1),
      );
      await first.query('COMMIT');
      expect(await second).toBe(0);
    } finally {
      await first.query('ROLLBACK'); // only after a failure is there anything left to undo
      first.release();
    }
    expect(await jobs(FED)).toMatchObject([{ status: 'QUEUED', requeue_count: 1 }]);
  });

  it('of several failed scans of a source only the last starts again, and none while one waits', async () => {
    answer = down;
    for (let i = 0; i < 3; i += 1) {
      await enqueueFundamentalSource(t.db, FED, clock, { scanId: randomUUID() });
      for (let n = 0; n < 5; n += 1) {
        await work();
        clock = new Date(clock.getTime() + 5 * MIN);
      }
    }
    clock = new Date(clock.getTime() + 60 * MIN);
    expect(await jobs(FED, 'DEAD')).toHaveLength(3);
    const later = new Date(clock.getTime() + 60 * MIN);
    await enqueueFundamentalSource(t.db, FED, clock, { scanId: 'waiting', runAfter: later });
    expect(await requeueFailedScans(t.db, clock)).toBe(0);
    await owner.query(`UPDATE jobs SET status = 'SUCCEEDED' WHERE payload->>'scanId' = 'waiting'`);
    expect(await requeueFailedScans(t.db, clock)).toBe(1);
    expect((await jobs(FED)).map((j) => j.status)).toEqual(['DEAD', 'DEAD', 'QUEUED', 'SUCCEEDED']);
  });

  it('an operator who is faster, or starts a second scan, leaves one chain and not two', async () => {
    answer = down;
    await start(FED);
    await work();
    await pass(4 * MIN);
    const [dead] = await jobs(FED);
    await start(FED); // a scan by hand while the failed one waits for its restart
    answer = () => new Response(fedFeed('Two chains'));
    expect(await retryDeadJobs(t.db, { ids: [dead!.id] })).toMatchObject({ requeued: 1 });
    clock = new Date(Math.max(Date.now(), clock.getTime()) + 1_000); // due at the time of the database
    for (let i = 0; i < 2; i += 1) {
      const one = { kinds: [K], limit: 1, clock: () => clock };
      expect(await runWorkerOnce(t.db, t.app.intel.handlers, clock, one)).toMatchObject({
        succeeded: 1,
      });
      clock = new Date(clock.getTime() + 1_000);
    }
    expect(await jobs(FED, 'SUCCEEDED')).toHaveLength(2);
    expect(await jobs(FED, 'QUEUED')).toHaveLength(1);
    expect(await count('Two chains')).toBe(1);
  });

  it('two scans that end at the same moment leave exactly one next scan', async () => {
    answer = () => new Response(fedFeed('Side by side'));
    // Slow enough that the other one certainly comes before this one has committed.
    await owner.query(`CREATE FUNCTION slow_poll() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.run_after > now() - interval '1 year' AND NEW.payload->>'scanId' LIKE '20%'
        THEN PERFORM pg_sleep(0.3); END IF; RETURN NEW; END $$;
      CREATE TRIGGER slow_poll BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION slow_poll()`);
    try {
      await start(FED);
      await start(FED);
      const { jobs: claimed } = await claimJobsDetailed(t.db, 'both', 10, clock, { kinds: [K] });
      expect(claimed).toHaveLength(2);
      await Promise.all(
        claimed.map((j, i) =>
          t.app.intel.handlers[K]!(j, {
            now: () => new Date(clock.getTime() + i), // a millisecond apart, as in reality
            fence: async () => {},
            signal: new AbortController().signal,
          } as never),
        ),
      );
      expect(await jobs(FED, 'QUEUED')).toHaveLength(1);
      expect(await jobs(FED, 'RUNNING')).toHaveLength(2);
    } finally {
      await owner.query('DROP FUNCTION slow_poll() CASCADE');
    }
  });

  it('a feed that changed during the outage is read from its start', async () => {
    const many = Array.from({ length: 25 }, (_, i) => `Page story ${i}`);
    const pages = fedFeed(...many).replace(/2026 1\d+:/g, '2026 10:');
    answer = () => new Response(pages);
    await start(FED);
    await work(); // the first 20
    answer = down;
    await pass(4 * MIN); // the second page fails until its attempts are used up
    expect((await jobs(FED)).map((j) => j.status)).toEqual(['SUCCEEDED', 'DEAD']);
    answer = () => new Response(pages.replace('Page story 0<', 'A new first story<'));
    await pass(10 * MIN);
    expect(await count('A new first story')).toBe(1); // it is on the first page
    for (const title of many) expect(await count(title), title).toBe(1);
    expect(await jobs(FED, 'QUEUED')).toHaveLength(1);
    expect(await jobs(FED, 'DEAD')).toEqual([]);
  });

  it('one source that fails does not hold up the others', async () => {
    answer = (source) => (source === FED ? down() : new Response(feed(source, 'others')));
    for (const source of [BLS, FED, USGS]) await start(source);
    while ((await work()).claimed);
    await pass(20 * MIN);
    expect(await count(titles('others')[BLS]!)).toBe(1);
    expect(await count(titles('others')[USGS]!)).toBe(1);
    expect(fetched.filter((f) => f.source === USGS)).toHaveLength(5); // every five minutes, as always
    expect(await state(FED)).toMatchObject({ outcome: 'UNAVAILABLE' });
    expect(await state(USGS)).toMatchObject({ outcome: 'PROCESSED', state: 'COMPLETED' });
  });

  it('what can never succeed is not started again; what is switched off waits until it is on', async () => {
    answer = () => new Response(fedFeed('Switched on again'));
    await enqueueJob(t.db, K, { sourceId: 'invented-source' }, { runAfter: clock });
    await enqueueJob(t.db, K, { sourceId: FED, batchSize: 99 }, { runAfter: clock });
    await owner.query('UPDATE intel_content_sources SET enabled = false WHERE source_id = $1', [
      BLS,
    ]);
    await start(BLS);
    await work();
    await pass(3 * 60 * MIN, 30_000);
    expect(fetched).toEqual([]);
    expect(await jobs('invented-source')).toMatchObject([{ status: 'DEAD', requeue_count: 0 }]);
    expect(await jobs(FED)).toMatchObject([
      { status: 'DEAD', requeue_count: 0, error_class: 'PERMANENT' },
    ]);
    expect(await jobs(BLS)).toMatchObject([{ status: 'DEAD', requeue_count: 0, attempts: 5 }]);
    expect((await deadJobs(t.db, { kind: K })).length).toBeGreaterThanOrEqual(3);
    expect(scans(error)).toContainEqual(
      expect.objectContaining({
        sourceId: FED,
        permanent: true,
        message: expect.stringContaining('an operator must act'),
      }),
    );
    answer = () => new Response(feed(BLS, 'on-again'));
    await owner.query('UPDATE intel_content_sources SET enabled = true WHERE source_id = $1', [
      BLS,
    ]);
    await pass(5_000);
    expect(await count(titles('on-again')[BLS]!)).toBe(1);
  });

  it('a source nobody started is never started', async () => {
    answer = down;
    await requeueFailedScans(t.db, clock);
    await t.app.intel.runNow();
    expect(fetched).toEqual([]);
  });

  it('a worker that dies in its last attempt is replaced, and so is its scan', async () => {
    answer = down;
    await start(FED);
    for (let i = 0; i < 4; i += 1) {
      await work();
      clock = new Date(clock.getTime() + 5 * MIN);
    }
    const { jobs: held } = await claimJobsDetailed(t.db, 'dies', 1, clock, { kinds: [K] });
    expect(held[0]).toMatchObject({ attempts: 5 });
    answer = () => new Response(fedFeed('After the crash'));
    await pass(4 * MIN); // nobody reports the end of this attempt; its lease runs out
    expect(await jobs(FED)).toMatchObject([{ status: 'DEAD', error_class: 'LEASE_EXPIRED' }]);
    await pass(10 * MIN);
    expect(await count('After the crash')).toBe(1);
    expect(await jobs(FED, 'QUEUED')).toHaveLength(1);
  });

  it('the scheduler of the API and of a worker process both restart failed scans', async () => {
    // The API: `runNow` is what its timer calls.
    answer = down;
    await start(FED);
    await work();
    await pass(4 * MIN);
    clock = new Date(clock.getTime() + 10 * MIN);
    answer = () => new Response(fedFeed('By the API'));
    await t.app.intel.runNow();
    expect(await count('By the API')).toBe(1);

    // A worker process, started after another one had used up the attempts; the source is still down. It takes
    // over at the scan that failed and adds none.
    await owner.query(`UPDATE jobs SET status = 'SUCCEEDED' WHERE status IN ('QUEUED', 'RUNNING')`);
    const scan = randomUUID();
    await enqueueFundamentalSource(t.db, USGS, new Date(), { scanId: scan });
    await owner.query(
      `UPDATE jobs SET status = 'DEAD', attempts = 5, error_class = 'RETRYABLE', run_after = now() - interval '1 hour'
        WHERE payload->>'scanId' = $1`,
      [scan],
    );
    for (const [preload, tag] of [
      ['failing', ''],
      ['offline', 'restarted'],
    ] as const) {
      const worker = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          '--import',
          `./test/fixtures/${preload}-official-feeds.ts`,
          'src/worker.ts',
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: RUNTIME,
            DATABASE_MIGRATION_URL: OWNER,
            APP_ENV: 'test',
            LOG_LEVEL: 'info',
            WEB_ORIGIN: 'http://localhost:3000',
            PUBLIC_WEB_URL: 'http://localhost:3000',
            MAIL_TRANSPORT: 'memory',
            WORKER_POLL_MS: '100',
            OFFLINE_FEED_TAG: tag,
          },
        },
      );
      let log = '';
      worker.stdout.on('data', (d) => (log += String(d)));
      worker.stderr.on('data', (d) => (log += String(d)));
      const exit = once(worker, 'exit');
      try {
        await vi.waitFor(
          async () =>
            expect((await jobs(USGS))[0], log.slice(-2000)).toMatchObject(
              preload === 'failing'
                ? { status: 'QUEUED', attempts: 1, requeue_count: 1 }
                : { status: 'SUCCEEDED', requeue_count: 1 },
            ),
          { timeout: 40_000, interval: 100 },
        );
      } finally {
        worker.kill('SIGTERM');
      }
      expect(await exit, log.slice(-2000)).toEqual([0, null]);
      expect(log).toContain(
        preload === 'failing' ? '"outcome":"UNAVAILABLE"' : '"outcome":"PROCESSED"',
      );
    }
    expect(await count(titles('restarted')[USGS]!)).toBe(1);
    expect(await jobs(USGS)).toHaveLength(2); // the scan, and the next one
  }, 100_000);

  it('schedulePipeline is where it happens, for every process that schedules', async () => {
    answer = down;
    await start(FED);
    await work();
    await pass(4 * MIN);
    clock = new Date(clock.getTime() + 10 * MIN);
    await schedulePipeline(t.db, clock);
    expect(await jobs(FED)).toMatchObject([{ status: 'QUEUED', attempts: 0, requeue_count: 1 }]);
  });

  describe('five different ends of a scan', () => {
    const partial = () =>
      fedFeed('Readable A', 'No date', 'Readable B')
        .replace(/(<guid>No date<\/guid>)<pubDate>[^<]*/, '$1<pubDate>someday')
        .replace(
          '<guid>No date<',
          '<guid>https://user:hunter2@www.federalreserve.gov/x?key=abc123<',
        );
    const run = async (body: Response) => {
      answer = () => body;
      await start(FED);
      await work();
      return state(FED);
    };

    it('empty, unavailable, invalid, partly readable, processed', async () => {
      expect(await run(new Response(fedFeed()))).toMatchObject({
        state: 'COMPLETED',
        outcome: 'EMPTY',
        readable: 0,
        unreadable: 0,
      });
      expect(scans(info).at(-1)).toMatchObject({ sourceId: FED, outcome: 'EMPTY', entries: 0 });
      await owner.query(`UPDATE jobs SET status = 'SUCCEEDED'`);

      expect(await run(down())).toMatchObject({
        state: 'FAILED',
        outcome: 'UNAVAILABLE',
        failed_attempts: 1,
        last_success_at: expect.any(Date), // of the scan before
      });
      expect(scans(warn).at(-1)).toMatchObject({
        sourceId: FED,
        outcome: 'UNAVAILABLE',
        reason: 'Official source responded with HTTP 503.',
        attempt: 1,
        maxAttempts: 5,
      });
      await owner.query(`UPDATE jobs SET status = 'SUCCEEDED'`);

      expect(await run(new Response('<html>Sorry</html>'))).toMatchObject({
        state: 'FAILED',
        outcome: 'INVALID',
        failed_attempts: 2,
        last_error_category: 'FeedInvalidError',
      });
      expect(scans(warn).at(-1)).toMatchObject({ outcome: 'INVALID' });
      await owner.query(`UPDATE jobs SET status = 'SUCCEEDED'`);

      warn.mockClear();
      expect(await run(new Response(partial()))).toMatchObject({
        state: 'COMPLETED',
        outcome: 'PARTIAL',
        readable: 2,
        unreadable: 1,
        failed_attempts: 0,
        last_error_category: null,
      });
      expect(await count('Readable A')).toBe(1);
      expect(await count('Readable B')).toBe(1);
      expect(await count('No date')).toBe(0);
      expect(scans(warn)).toEqual([
        {
          sourceId: FED,
          jobId: expect.any(String),
          scanId: expect.any(String),
          outcome: 'PARTIAL',
          entries: 3,
          unreadable: 1,
          sample: [{ entry: 'entry 2: www.federalreserve.gov/x', reason: 'INVALID_DATE' }],
          message: 'official source: entries could not be read',
        },
      ]);
      await owner.query(`UPDATE jobs SET status = 'SUCCEEDED'`);

      expect(await run(new Response(fedFeed('All fine')))).toMatchObject({
        outcome: 'PROCESSED',
        readable: 1,
        unreadable: 0,
      });
      const written = JSON.stringify([
        warn.mock.calls,
        error.mock.calls,
        info.mock.calls,
        (await owner.query('SELECT * FROM pipeline_checkpoints')).rows,
      ]);
      expect(written).not.toMatch(/hunter2|abc123/);
    });

    it('a feed of several pages is reported once', async () => {
      const long = fedFeed(...Array.from({ length: 45 }, (_, i) => `Long ${i}`))
        .replace(/2026 1\d+:/g, '2026 10:')
        .replace('<title>Long 3</title>', '');
      answer = () => new Response(long);
      await start(FED);
      while ((await work()).claimed);
      expect(scans(warn)).toHaveLength(1);
      expect(scans(warn)[0]).toMatchObject({ entries: 45, unreadable: 1 });
      expect(await state(FED)).toMatchObject({
        state: 'COMPLETED',
        outcome: 'PARTIAL',
        readable: 44,
        unreadable: 1,
      });
    });

    it('a failure that is not of the source is not blamed on it', async () => {
      await owner.query('UPDATE intel_content_sources SET enabled = false WHERE source_id = $1', [
        FED,
      ]);
      expect(await run(new Response(fedFeed('x')))).toMatchObject({
        outcome: 'FAILED',
        state: 'FAILED',
      });
    });
  });
});
