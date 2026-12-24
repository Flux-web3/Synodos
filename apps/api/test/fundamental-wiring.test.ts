import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPool, type Db } from '../src/db/pool';
import { enqueueFundamentalSource } from '../src/intel/eventIngestion';
import { enqueueJob, runWorkerOnce, type JobKind } from '../src/intel/jobs';
import { deadJobs, opsStatus, retryDeadJobs } from '../src/intel/ops';
import { BLS, FED, USGS, fedFeed, feed, offlineFetch, titles } from './fixtures/official-feeds';
import {
  FIXED_NOW,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';
import { changedTables, tableSnapshot } from './table-snapshot';

/**
 * The job INGEST_FUNDAMENTAL_EVENTS as it is wired in the running application. No handler is built here: every
 * job goes through the queue to the handlers of the API (`app.intel`) or of a real worker process. A lost line
 * in app.ts, processing.ts or worker.ts therefore fails these tests, whatever the parts do on their own.
 */
const K: JobKind = 'INGEST_FUNDAMENTAL_EVENTS';
const SOURCES = [BLS, FED, USGS];
const RUNTIME = isolatedUrl(TEST_DATABASE_URL, 'wiring');
const OWNER = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'wiring');
const POLL_MS: Record<string, number> = { [BLS]: 21_600_000, [FED]: 900_000, [USGS]: 300_000 };
/** Everything a stored event consists of, and the queue. */
const INGESTION_TABLES = [
  'intel_event_observations',
  'intel_event_versions',
  'intel_events',
  'intel_source_observations',
  'job_kind_stats',
  'jobs',
  'pipeline_checkpoints', // the last scan of each source; only rows named fundamental:<source>
];

describe('fundamental event job, wired as in the application', () => {
  let t: TestContext;
  let owner: Db;
  let clock = new Date(FIXED_NOW);
  let answer: (source: string) => Response | Promise<Response>;
  const fetched: string[] = [];

  beforeAll(async () => {
    // The adapters take `fetch` when the application is built, so the stand-in must be there before.
    vi.stubGlobal(
      'fetch',
      offlineFetch((source) => {
        fetched.push(source);
        return answer(source);
      }),
    );
    t = await makeApp({
      env: { DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: OWNER },
      now: () => clock,
    });
    owner = createPool(testConfig({ DATABASE_URL: OWNER }));
    // What the owner of a real installation does after reviewing the terms of a source.
    for (const source of SOURCES) {
      await owner.query(
        `INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, can_ingest,
           can_store_metadata, can_store_headline, can_derive, can_display_title, can_display_derived,
           can_retain_history, attribution_text, terms_reference, terms_evidence_sha256)
         VALUES ($1, 1, 'APPROVED', '2026-01-01', '2099-01-01', true, true, true, true, true, true, true,
           'Offline attribution', 'https://example.org/terms', $2)`,
        [source, 'a'.repeat(64)],
      );
      await owner.query('UPDATE intel_content_sources SET enabled = true WHERE source_id = $1', [
        source,
      ]);
    }
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await owner?.end();
    await t?.close();
  });
  beforeEach(() => {
    clock = new Date(FIXED_NOW);
    fetched.length = 0;
  });
  // A failed test must not leave work that another one would pick up.
  afterEach(() =>
    owner.query(
      `UPDATE jobs SET status = 'DEAD', lease_token = NULL, locked_until = NULL
        WHERE kind = $1 AND status IN ('QUEUED', 'RUNNING')`,
      [K],
    ),
  );

  const queue = async (source: string, scanId: string = randomUUID(), now = clock) => {
    expect(await enqueueFundamentalSource(t.db, source, now, { scanId })).toBe(true);
    return scanId;
  };
  /** The queue, claimed and worked off by the handlers the API was built with. */
  const work = (kinds: JobKind[] = [K]) =>
    runWorkerOnce(t.db, t.app.intel.handlers, clock, { kinds, clock: () => clock });
  const job = async (scanId: string) => {
    const { rows } = await t.db.query(
      `SELECT id::text, status, attempts, error_class, last_error_category, last_error, run_after
         FROM jobs WHERE kind = $1 AND payload->>'scanId' = $2 ORDER BY id`,
      [K, scanId],
    );
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };
  const stored = async (title: string) =>
    (
      await t.db.query(
        `SELECT o.source_id, o.data_class, v.version, v.category, v.status, s.homepage_url
           FROM intel_event_versions v
           JOIN intel_event_observations l ON l.event_id = v.event_id AND l.event_version = v.version
           JOIN intel_source_observations o USING (observation_id)
           JOIN intel_content_sources s USING (source_id)
          WHERE v.title = $1 AND o.headline = $1`,
        [title],
      )
    ).rows;
  const expectStored = async (tag: string) => {
    const seen = Object.fromEntries(
      await Promise.all(SOURCES.map(async (s) => [s, await stored(titles(tag)[s]!)] as const)),
    );
    const row = (source_id: string, category: string, status: string) => [
      expect.objectContaining({
        source_id,
        category,
        status,
        version: 1,
        data_class: 'PUBLIC_EXTERNAL',
      }),
    ];
    expect(seen).toEqual({
      [BLS]: row(BLS, 'MACRO', 'SCHEDULED'),
      [FED]: row(FED, 'MACRO', 'CORROBORATED'),
      [USGS]: row(USGS, 'NATURAL_HAZARD', 'CORROBORATED'),
    });
  };
  /** After a complete scan the next one of the same source waits in the queue, one interval later. */
  const nextScan = async (source: string, after: Date) => {
    const { rows } = await t.db.query(
      `SELECT EXTRACT(EPOCH FROM run_after - $3)::float8 * 1000 AS ms FROM jobs
        WHERE kind = $1 AND status = 'QUEUED' AND payload->>'sourceId' = $2 AND payload->>'cursor' IS NULL`,
      [K, source, after],
    );
    expect(rows).toHaveLength(1);
    return rows[0]!.ms as number;
  };

  it('the pipeline of the API runs the job of each official source, up to what a user can read', async () => {
    answer = (source) => new Response(feed(source, 'api'));
    const scans: string[] = [];
    for (const source of SOURCES) scans.push(await queue(source));
    await t.app.intel.runNow(); // the trigger of the server timer and of /internal/pipeline
    for (const scan of scans)
      expect(await job(scan)).toMatchObject({ status: 'SUCCEEDED', attempts: 1, last_error: null });
    expect([...fetched].sort()).toEqual([...SOURCES].sort());
    await expectStored('api');
    for (const source of SOURCES) expect(await nextScan(source, clock)).toBe(POLL_MS[source]);

    const { client } = await registeredClient(t.app);
    const res = await client.get('/fundamental/events?limit=50');
    expect(res.statusCode).toBe(200);
    for (const source of SOURCES)
      expect(res.json().items).toContainEqual(
        expect.objectContaining({
          title: titles('api')[source],
          sources: [
            expect.objectContaining({ sourceId: source, attribution: 'Offline attribution' }),
          ],
        }),
      );
  });

  it('a real worker process runs the job of each official source; an API that only schedules does not', async () => {
    const env = { DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: OWNER };
    const scans: string[] = [];
    for (const source of SOURCES) scans.push(await queue(source, undefined, new Date()));
    const api = await makeApp({
      env: { ...env, INTEL_PIPELINE_MODE: 'worker' },
      now: () => new Date(),
    });
    await api.app.intel.runNow();
    await api.close();
    for (const scan of scans)
      expect(await job(scan)).toMatchObject({ status: 'QUEUED', attempts: 0 });

    const started = new Date();
    const worker = spawn(
      process.execPath,
      ['--import', 'tsx', '--import', './test/fixtures/offline-official-feeds.ts', 'src/worker.ts'],
      {
        env: {
          ...process.env,
          ...env,
          APP_ENV: 'test',
          LOG_LEVEL: 'info',
          WEB_ORIGIN: 'http://localhost:3000',
          PUBLIC_WEB_URL: 'http://localhost:3000',
          MAIL_TRANSPORT: 'memory',
          WORKER_POLL_MS: '100',
          OFFLINE_FEED_TAG: 'worker',
        },
      },
    );
    let log = '';
    worker.stdout.on('data', (d) => (log += String(d)));
    worker.stderr.on('data', (d) => (log += String(d)));
    const exit = once(worker, 'exit');
    try {
      await vi.waitFor(
        async () => {
          for (const scan of scans)
            expect(await job(scan), log.slice(-2000)).toMatchObject({
              status: 'SUCCEEDED',
              attempts: 1,
            });
        },
        { timeout: 40_000, interval: 200 },
      );
    } finally {
      worker.kill('SIGTERM');
    }
    expect(await exit, log.slice(-2000)).toEqual([0, null]);
    expect(fetched).toEqual([]); // the requests were those of the other process
    await expectStored('worker');
    for (const source of SOURCES)
      expect(await nextScan(source, started)).toBeGreaterThanOrEqual(POLL_MS[source]!);
  }, 60_000);

  it('repeats: one job for one scan, one run for two workers, and nothing stored twice', async () => {
    answer = () => new Response(fedFeed('Repeated statement'));
    const scan = await queue(FED);
    expect(await enqueueFundamentalSource(t.db, FED, clock, { scanId: scan })).toBe(false);
    const runs = await Promise.all([work(), work(), work()]);
    expect(runs.reduce((n, r) => n + r.claimed, 0)).toBe(1);
    expect(fetched).toEqual([FED]);
    expect(await stored('Repeated statement')).toHaveLength(1);

    const again = await queue(FED); // the same feed, read by a later scan
    expect(await work()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(await job(again)).toMatchObject({ status: 'SUCCEEDED' });
    expect(fetched).toEqual([FED, FED]);
    expect(await stored('Repeated statement')).toHaveLength(1);
  });

  it('a source that does not answer: the failure is recorded, and the retry delivers once', async () => {
    answer = () => new Response('maintenance', { status: 503 });
    const scan = await queue(FED);
    expect(await work()).toMatchObject({ claimed: 1, succeeded: 0, failed: 1 });
    expect(await job(scan)).toMatchObject({
      status: 'QUEUED',
      attempts: 1,
      error_class: 'RETRYABLE',
      last_error: 'Official source responded with HTTP 503.',
      run_after: new Date(clock.getTime() + 5_000),
    });
    expect((await opsStatus(t.db, clock)).errorCategories).toContainEqual(
      expect.objectContaining({ kind: K, category: 'FeedUnavailableError' }),
    );
    answer = () => new Response(fedFeed('Delivered by the retry'));
    expect(await work()).toMatchObject({ claimed: 0 }); // not before its time
    clock = new Date(clock.getTime() + 5_000);
    expect(await work()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(await job(scan)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(await stored('Delivered by the retry')).toHaveLength(1);
  });

  it('a failure in the middle of a page: the retry adds what is missing and repeats nothing', async () => {
    answer = () => new Response(fedFeed('First of the page', 'Second of the page'));
    await owner.query(`CREATE FUNCTION wiring_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.headline = 'Second of the page' THEN RAISE EXCEPTION 'disk full'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER wiring_fault BEFORE INSERT ON intel_source_observations
        FOR EACH ROW EXECUTE FUNCTION wiring_fault()`);
    const scan = await queue(FED);
    try {
      expect(await work()).toMatchObject({ succeeded: 0, failed: 1 });
    } finally {
      await owner.query('DROP FUNCTION wiring_fault() CASCADE');
    }
    expect(await job(scan)).toMatchObject({ status: 'QUEUED', last_error: 'disk full' });
    expect(await stored('First of the page')).toHaveLength(1);
    expect(await stored('Second of the page')).toHaveLength(0);
    clock = new Date(clock.getTime() + 5_000);
    expect(await work()).toMatchObject({ succeeded: 1, failed: 0 });
    expect(await stored('First of the page')).toHaveLength(1);
    expect(await stored('Second of the page')).toHaveLength(1);
  });

  it('a source that stays down ends as a dead job that operators see and can start again', async () => {
    answer = () => new Response('maintenance', { status: 503 });
    const scan = await queue(FED);
    for (let i = 0; i < 5; i += 1) {
      expect(await work()).toMatchObject({ claimed: 1, succeeded: 0, failed: 1 });
      clock = new Date(clock.getTime() + 300_000);
    }
    expect(await work()).toMatchObject({ claimed: 0 });
    const dead = await job(scan);
    expect(dead).toMatchObject({ status: 'DEAD', attempts: 5 });
    expect(await deadJobs(t.db, { kind: K })).toContainEqual(
      expect.objectContaining({
        id: dead.id,
        attempts: 5,
        last_error: 'Official source responded with HTTP 503.',
      }),
    );
    answer = () => new Response(fedFeed('After the operator'));
    expect(await retryDeadJobs(t.db, { ids: [dead.id] })).toMatchObject({ requeued: 1 });
    clock = new Date(Date.now() + 1_000); // the retry is due at the time of the database
    expect(await work()).toMatchObject({ succeeded: 1 });
    expect(await stored('After the operator')).toHaveLength(1);
  });

  it('work that can never succeed ends at once, without a request and with its reason', async () => {
    const before = await tableSnapshot(owner);
    answer = () => {
      throw new Error('must not be asked');
    };
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ sourceId: 'invented-source' }, /No fundamental event adapter is registered/],
      [{ sourceId: 'not a source id' }, /Invalid string/],
      [{}, /sourceId|expected string/],
      [{ sourceId: FED, batchSize: 0 }, /batch size/],
      [{ sourceId: FED, batchSize: 51 }, /batch size/],
      [{ sourceId: FED, cursor: 'https://example.org/next?token=1' }, /Cursor must be opaque/],
    ];
    for (const [payload, reason] of bad) {
      const scanId = randomUUID();
      await enqueueJob(t.db, K, { ...payload, scanId }, { runAfter: clock });
      expect(await work()).toMatchObject({ claimed: 1, succeeded: 0, failed: 1 });
      const j = await job(scanId);
      expect(j).toMatchObject({ status: 'DEAD', attempts: 1, error_class: 'PERMANENT' });
      expect(j.last_error).toMatch(reason);
    }
    expect(fetched).toEqual([]);
    expect(changedTables(before, await tableSnapshot(owner))).toEqual([
      'job_kind_stats',
      'jobs',
      'pipeline_checkpoints',
    ]);
  });

  it('a source that was switched off is not asked, and its job does not count as done', async () => {
    answer = () => new Response(fedFeed('Not permitted'));
    await owner.query('UPDATE intel_content_sources SET enabled = false WHERE source_id = $1', [
      FED,
    ]);
    const scan = await queue(FED);
    try {
      expect(await work()).toMatchObject({ claimed: 1, succeeded: 0, failed: 1 });
    } finally {
      await owner.query('UPDATE intel_content_sources SET enabled = true WHERE source_id = $1', [
        FED,
      ]);
    }
    expect(await job(scan)).toMatchObject({ status: 'QUEUED', attempts: 1 });
    expect(fetched).toEqual([]);
    expect(await stored('Not permitted')).toHaveLength(0);
  });

  it.each([
    ['an error page', () => '<!doctype html><html><body>Service unavailable</body></html>'],
    ['an empty answer', () => ''],
    ['a cut-off feed', (source: string) => feed(source, 'cut').slice(0, -12)],
    [
      'a feed of which no entry can be read',
      (source: string) => feed(source, 'x').replace(/pubDate|DTSTART|"id"/g, 'renamed'),
    ],
  ])('%s instead of the feed is a failure, not a scan without news', async (_name, body) => {
    const results: Record<string, unknown> = {};
    for (const source of SOURCES) {
      answer = (s) => new Response(body(s));
      const scan = await queue(source);
      await work();
      const j = await job(scan);
      results[source] = { status: j.status, attempts: j.attempts, error: j.last_error !== null };
    }
    const failed = { status: 'QUEUED', attempts: 1, error: true };
    expect(results).toEqual({ [BLS]: failed, [FED]: failed, [USGS]: failed });
  });

  it('a feed without entries is a scan without news', async () => {
    const empty: Record<string, string> = {
      [BLS]: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n',
      [FED]: fedFeed(),
      [USGS]: '{"type":"FeatureCollection","features":[]}',
    };
    answer = (source) => new Response(empty[source]);
    for (const source of SOURCES) {
      const scan = await queue(source);
      expect(await work()).toMatchObject({ succeeded: 1, failed: 0 });
      expect(await job(scan)).toMatchObject({ status: 'SUCCEEDED' });
    }
  });

  it('changes nothing but events and the queue: no order, fill, settlement, signal or alert', async () => {
    // Work of every trading kind is waiting, next to an open position it could act on.
    const { client } = await registeredClient(t.app);
    const entry = await client.post('/paper/entries', probabilityEntry());
    expect(entry.statusCode, entry.body).toBe(201);
    const waiting: JobKind[] = [
      'EXECUTE_PAPER_ORDER',
      'MONITOR_PAPER_EXITS',
      'SETTLE_MARKET',
      'SETTLE_PROPOSITIONS',
      'RESOLVE_MARKETS',
      'GENERATE_SIGNALS',
      'DELIVER_ALERTS',
    ];
    for (const kind of waiting) await enqueueJob(t.db, kind, {}, { runAfter: clock });
    const others = async () =>
      (await owner.query(`SELECT j::text FROM jobs j WHERE kind <> $1 ORDER BY id`, [K])).rows;
    const trades = async () =>
      (await owner.query('SELECT count(*)::int AS n FROM fills')).rows[0]!.n as number;
    expect(await trades()).toBeGreaterThan(0);

    const checkpoints = async () =>
      (
        await owner.query(
          `SELECT c::text FROM pipeline_checkpoints c WHERE name NOT LIKE 'fundamental:%' ORDER BY name`,
        )
      ).rows;
    const [tables, queued, pipeline] = [
      await tableSnapshot(owner),
      await others(),
      await checkpoints(),
    ];
    // Titles that name a market the user holds must stay words.
    answer = (source) =>
      new Response(
        source === FED
          ? fedFeed('SELL mock-arvenia-election-2027 yes now', 'Market resolved: YES')
          : feed(source, 'isolation'),
      );
    for (const source of SOURCES) await queue(source);
    expect(await work()).toMatchObject({ claimed: 3, succeeded: 3, failed: 0 });
    expect(await stored('SELL mock-arvenia-election-2027 yes now')).toHaveLength(1);
    expect(changedTables(tables, await tableSnapshot(owner))).toEqual(INGESTION_TABLES);
    expect(await others()).toEqual(queued);
    expect(await checkpoints()).toEqual(pipeline);
    await owner.query(
      `UPDATE jobs SET status = 'DEAD' WHERE kind = ANY ($1) AND status = 'QUEUED'`,
      [waiting],
    );
  });
});
