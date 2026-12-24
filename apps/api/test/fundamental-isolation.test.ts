import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { createPool, type Db } from '../src/db/pool';
import { enqueueFundamentalSource } from '../src/intel/eventIngestion';
import { requeueFailedScans, runWorkerOnce, type JobKind } from '../src/intel/jobs';
import { opsStatus } from '../src/intel/ops';
import { BLS, FED, USGS, fedFeed, offlineFetch } from './fixtures/official-feeds';
import { FIXED_NOW, makeApp, type TestContext } from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';

/**
 * One entry of an official source that the database refuses does not stop the others; a database that is in
 * trouble does. The errors are real ones: raised by PostgreSQL in the middle of the write, with the SQLSTATE of
 * the case. Every job runs through the queue with the handlers of the application, without a network.
 */
const K: JobKind = 'INGEST_FUNDAMENTAL_EVENTS';
const RUNTIME = isolatedUrl(TEST_DATABASE_URL, 'isolation');
const OWNER = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'isolation');
const MIN = 60_000;
/** The tables an entry goes through, in this order, and the column by which the test knows the entry. */
const STEPS = {
  intel_source_observations: 'NEW.headline',
  intel_event_versions: 'NEW.title',
  intel_event_observations:
    '(SELECT headline FROM intel_source_observations o WHERE o.observation_id = NEW.observation_id)',
};
type Step = keyof typeof STEPS;

describe('an entry that the database refuses', () => {
  let t: TestContext;
  let owner: Db;
  let clock = new Date(FIXED_NOW);
  let answer: () => Response | Promise<Response>;
  let warn: MockInstance;
  let error: MockInstance;
  let started: Date;

  beforeAll(async () => {
    vi.stubGlobal(
      'fetch',
      offlineFetch(() => answer()),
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
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await owner?.end();
    await t?.close();
  });
  let day = 0;
  beforeEach(async () => {
    // A day for each test: the next scan is named after its time, and a name is used only once.
    clock = new Date(new Date(FIXED_NOW).getTime() + day++ * 24 * 60 * MIN);
    await owner.query(
      `UPDATE jobs SET status = 'SUCCEEDED', completed_at = now(), lease_token = NULL, locked_until = NULL`,
    );
    await owner.query('DELETE FROM pipeline_checkpoints');
    await owner.query(
      'UPDATE intel_content_sources SET enabled = true WHERE source_id = ANY ($1)',
      [[BLS, FED, USGS]],
    );
    started = (await owner.query('SELECT clock_timestamp() AS at')).rows[0]!.at as Date;
    warn.mockClear();
    error.mockClear();
  });
  const healDatabase = () => owner.query('DROP FUNCTION IF EXISTS isolation_fault() CASCADE');
  afterEach(healDatabase);

  /** From now on PostgreSQL refuses these entries at this step, each with its SQLSTATE. */
  async function refuse(step: Step, entries: Record<string, string>) {
    await healDatabase();
    const cases = Object.entries(entries)
      .map(
        ([title, state]) =>
          `IF ${STEPS[step]} = '${title}' THEN RAISE EXCEPTION 'refused: %', ${STEPS[step]} USING ERRCODE = '${state}'; END IF;`,
      )
      .join('\n');
    await owner.query(
      `CREATE FUNCTION isolation_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${cases} RETURN NEW; END $$;
       CREATE TRIGGER isolation_fault BEFORE INSERT ON ${step} FOR EACH ROW EXECUTE FUNCTION isolation_fault()`,
    );
  }
  const serve = (body: string) => (answer = () => new Response(body));
  /** Titles nobody else uses. All on one day, so 45 of them are valid too. */
  const feedOf = (n: number, tag = randomUUID().slice(0, 8)) => {
    const titles = Array.from({ length: n }, (_, i) => `Entry ${i + 1} of ${tag}`);
    serve(fedFeed(...titles).replace(/2026 1\d+:/g, '2026 10:'));
    return titles;
  };
  const start = (source = FED) =>
    enqueueFundamentalSource(t.db, source, clock, { scanId: randomUUID() });
  const work = (handlers = t.app.intel.handlers) =>
    runWorkerOnce(t.db, handlers, clock, { kinds: [K], clock: () => clock });
  /** All pages that are due. */
  const workOff = async () => {
    while ((await work()).claimed);
  };
  const jobs = async () =>
    (
      await t.db.query(
        `SELECT status, attempts, requeue_count, error_class, last_error, last_error_category, payload FROM jobs
          WHERE kind = $1 AND created_at >= $2 ORDER BY id`,
        [K, started],
      )
    ).rows;
  /** Per title: rows in the tables an entry fills. Half an entry would show here. */
  const rows = async (title: string) => {
    const { rows: found } = await t.db.query(
      `SELECT (SELECT count(*)::int FROM intel_source_observations WHERE headline = $1) AS observations,
              (SELECT count(*)::int FROM intel_event_versions WHERE title = $1) AS versions,
              (SELECT count(*)::int FROM intel_event_observations l
                 JOIN intel_source_observations o USING (observation_id) WHERE o.headline = $1) AS links`,
      [title],
    );
    return Object.values(found[0]!);
  };
  const COMPLETE = [1, 1, 1];
  const NOTHING = [0, 0, 0];
  const events = async () =>
    (await owner.query('SELECT count(*)::int AS n FROM intel_events')).rows[0]!.n as number;
  const orphans = async () =>
    (
      await owner.query(
        `SELECT count(*)::int AS n FROM intel_events e
          WHERE NOT EXISTS (SELECT 1 FROM intel_event_versions v WHERE v.event_id = e.event_id)`,
      )
    ).rows[0]!.n as number;
  const state = async (source = FED) =>
    (await opsStatus(t.db, clock)).fundamentalSources.find((s) => s.source_id === source);
  const kept = async (source = FED) =>
    (
      await t.db.query('SELECT details FROM pipeline_checkpoints WHERE name = $1', [
        `fundamental:${source}`,
      ])
    ).rows[0]!.details as { rejectedEntries: unknown[] };
  const logged = (spy: MockInstance) =>
    spy.mock.calls
      .filter(([about]) => (about as { fundamentalScan?: unknown })?.fundamentalScan)
      .map(([about, message]) => ({
        ...(about as { fundamentalScan: Record<string, unknown> }).fundamentalScan,
        message: message as string,
      }));

  it.each(Object.keys(STEPS) as Step[])(
    'refused at %s: nothing of it is stored, the others are, and the scan ends as partial',
    async (step) => {
      const [a, b, c] = feedOf(3) as [string, string, string];
      await refuse(step, { [b]: '23514' });
      const before = await events();
      await start();
      expect(await work()).toMatchObject({ claimed: 1, succeeded: 1, failed: 0 });
      expect([await rows(a), await rows(b), await rows(c)]).toEqual([COMPLETE, NOTHING, COMPLETE]);
      expect((await events()) - before).toBe(2);
      expect(await orphans()).toBe(0);
      expect(await state()).toMatchObject({
        state: 'COMPLETED',
        outcome: 'PARTIAL',
        readable: 3,
        unreadable: 0,
        stored: 2,
        rejected: 1,
        failed_attempts: 0,
        last_error_category: null,
      });
      // Which one and why, for the operator, in the log and in the table; not the message with its values.
      const sample = [{ entry: `item 2: ${b}`, reason: 'DB_23514' }];
      expect((await kept()).rejectedEntries).toEqual(sample);
      expect(logged(warn)).toEqual([
        {
          sourceId: FED,
          jobId: expect.any(String),
          scanId: expect.any(String),
          outcome: 'PARTIAL',
          stored: 2,
          rejected: 1,
          sample,
          message: 'official source: entries could not be stored',
        },
      ]);
      expect(logged(error)).toEqual([]);
      // The job is done and the source is asked again at its usual time.
      expect((await jobs()).map((j) => [j.status, j.attempts])).toEqual([
        ['SUCCEEDED', 1],
        ['QUEUED', 0],
      ]);
    },
  );

  it('the next scan stores what is missing and touches nothing else', async () => {
    const all = feedOf(4);
    await refuse('intel_event_versions', { [all[0]!]: '22001', [all[2]!]: '23505' });
    await start();
    await work();
    expect(await state()).toMatchObject({ outcome: 'PARTIAL', stored: 2, rejected: 2 });
    const ids = async () =>
      (
        await t.db.query(
          `SELECT o.headline, o.observation_id::text, l.event_id::text, o.recorded_at FROM intel_source_observations o
             JOIN intel_event_observations l USING (observation_id) WHERE o.headline = ANY ($1) ORDER BY 1`,
          [all],
        )
      ).rows;
    const first = await ids();
    expect(first.map((r) => r.headline)).toEqual([all[1], all[3]]);

    // Still refused: the same picture, no second warning for the entries that are stored.
    clock = new Date(clock.getTime() + 15 * MIN);
    await work();
    expect(await ids()).toEqual(first);
    expect(await state()).toMatchObject({ outcome: 'PARTIAL', stored: 2, rejected: 2 });

    await healDatabase();
    clock = new Date(clock.getTime() + 15 * MIN);
    await work();
    const later = await ids();
    expect(later).toHaveLength(4);
    expect(later).toEqual(expect.arrayContaining(first)); // same rows, same times
    for (const title of all) expect(await rows(title)).toEqual(COMPLETE);
    expect(await state()).toMatchObject({ outcome: 'PROCESSED', stored: 4, rejected: 0 });
    expect((await kept()).rejectedEntries).toEqual([]);
    expect((await jobs()).filter((j) => j.status === 'QUEUED')).toHaveLength(1);
  });

  it('several pages: refused entries of all of them are counted once and named at the end', async () => {
    const all = feedOf(45);
    const refused = { [all[1]!]: '23514', [all[24]!]: '22003', [all[44]!]: '23503' };
    await refuse('intel_source_observations', refused);
    await start();
    await workOff();
    expect(await state()).toMatchObject({
      state: 'COMPLETED',
      outcome: 'PARTIAL',
      readable: 45,
      stored: 42,
      rejected: 3,
    });
    expect((await kept()).rejectedEntries).toEqual([
      { entry: `item 2: ${all[1]}`, reason: 'DB_23514' },
      { entry: `item 5: ${all[24]}`, reason: 'DB_22003' },
      { entry: `item 5: ${all[44]}`, reason: 'DB_23503' },
    ]);
    for (const title of all) expect(await rows(title)).toEqual(refused[title] ? NOTHING : COMPLETE);
  });

  it('a last page of which nothing can be stored does not undo the pages before it', async () => {
    const all = feedOf(21);
    await refuse('intel_source_observations', { [all[20]!]: '23514' });
    await start();
    await workOff();
    expect(await state()).toMatchObject({
      state: 'COMPLETED',
      outcome: 'PARTIAL',
      stored: 20,
      rejected: 1,
    });
    expect((await jobs()).map((j) => j.status)).toEqual(['SUCCEEDED', 'SUCCEEDED', 'QUEUED']);
  });

  it('not one entry can be stored: that is a failed scan, which is retried and recovers', async () => {
    const all = feedOf(3);
    await refuse('intel_event_versions', Object.fromEntries(all.map((x) => [x, '23514'])));
    await start();
    expect(await work()).toMatchObject({ succeeded: 0, failed: 1 });
    const message = 'None of the 3 entries could be stored (first: DB_23514).';
    expect(await jobs()).toMatchObject([
      { status: 'QUEUED', attempts: 1, error_class: 'RETRYABLE', last_error: message },
    ]);
    expect(await state()).toMatchObject({
      state: 'FAILED',
      outcome: 'FAILED',
      stored: 0,
      rejected: 3,
      failed_attempts: 1,
      last_error_category: 'ENTRIES_REJECTED',
      last_success_at: null,
    });
    expect(logged(warn)).toMatchObject([
      { outcome: 'FAILED', message: 'official source: entries could not be stored' },
      { outcome: 'FAILED', message: 'official source: scan failed, it is retried' },
    ]);
    // Until its attempts are used up, then the scheduler starts it again in the same row.
    for (let i = 0; i < 4; i += 1) {
      clock = new Date(clock.getTime() + 5 * MIN);
      await work();
    }
    expect(await jobs()).toMatchObject([{ status: 'DEAD', attempts: 5 }]);
    await healDatabase();
    clock = new Date(clock.getTime() + 60 * MIN);
    await requeueFailedScans(t.db, clock);
    await work();
    for (const title of all) expect(await rows(title)).toEqual(COMPLETE);
    expect(await state()).toMatchObject({ outcome: 'PROCESSED', stored: 3, rejected: 0 });
    expect((await jobs()).map((j) => [j.status, j.requeue_count])).toEqual([
      ['SUCCEEDED', 1],
      ['QUEUED', 0],
    ]);
  });

  it.each([
    ['53100', 'the disk is full'],
    ['53300', 'too many connections'],
    ['08006', 'the connection is lost'],
    ['57P01', 'the server shuts down'],
    ['57014', 'the statement was cancelled'],
    ['40001', 'a serialization failure'],
    ['40P01', 'a deadlock'],
    ['25006', 'the database is read-only'],
    ['42501', 'a missing permission'],
    ['42P01', 'a missing table'],
    ['XX001', 'corrupted data'],
    ['P0001', 'an error nobody has classified'],
  ])('%s, %s: the scan fails and says why; nothing is skipped', async (sqlstate) => {
    const [a, b, c] = feedOf(3) as [string, string, string];
    await refuse('intel_event_versions', { [b]: sqlstate });
    await start();
    expect(await work()).toMatchObject({ succeeded: 0, failed: 1 });
    expect(await jobs()).toMatchObject([
      { status: 'QUEUED', attempts: 1, last_error_category: `DB_${sqlstate}` },
    ]);
    expect(await state()).toMatchObject({
      state: 'FAILED',
      outcome: 'FAILED',
      last_error_category: sqlstate,
    });
    expect([await rows(a), await rows(b), await rows(c)]).toEqual([COMPLETE, NOTHING, NOTHING]);
    await healDatabase();
    clock = new Date(clock.getTime() + 5_000);
    expect(await work()).toMatchObject({ succeeded: 1 });
    for (const title of [a, b, c]) expect(await rows(title)).toEqual(COMPLETE);
    expect(await state()).toMatchObject({ outcome: 'PROCESSED', stored: 3, rejected: 0 });
  });

  it('a refused entry followed by a database in trouble: the whole page is repeated, nothing twice', async () => {
    const [a, b, c, d] = feedOf(4) as [string, string, string, string];
    await refuse('intel_event_versions', { [b]: '23514', [d]: '53100' });
    await start();
    await work();
    expect(await state()).toMatchObject({ state: 'FAILED', last_error_category: '53100' });
    await refuse('intel_event_versions', { [b]: '23514' });
    clock = new Date(clock.getTime() + 5_000);
    await work();
    expect([await rows(a), await rows(b), await rows(c), await rows(d)]).toEqual([
      COMPLETE,
      NOTHING,
      COMPLETE,
      COMPLETE,
    ]);
    expect(await state()).toMatchObject({ outcome: 'PARTIAL', stored: 3, rejected: 1 });
  });

  it('a worker that stops after a page was stored: the page is worked off again and counts once', async () => {
    const all = feedOf(45);
    await refuse('intel_source_observations', { [all[3]!]: '23514', [all[30]!]: '23514' });
    await start();
    const real = t.app.intel.handlers[K]!;
    // Each page is committed, but the worker is gone before it can report the job as done.
    for (let i = 0; i < 8; i += 1) {
      await work({
        [K]: async (job, ctx) => {
          await real(job, ctx);
          if (job.attempts === 1) throw new Error('the worker stopped');
        },
      });
      clock = new Date(clock.getTime() + 10_000);
    }
    expect(await state()).toMatchObject({ outcome: 'PARTIAL', stored: 43, rejected: 2 });
    for (const [i, title] of all.entries())
      expect(await rows(title)).toEqual(i === 3 || i === 30 ? NOTHING : COMPLETE);
    // Three pages, each of them once, and one next scan.
    expect((await jobs()).map((j) => [j.status, j.attempts, j.payload.cursor])).toEqual([
      ['SUCCEEDED', 2, null],
      ['SUCCEEDED', 2, '20'],
      ['SUCCEEDED', 2, '40'],
      ['QUEUED', 0, null],
    ]);
  });

  it('a worker that lost its lease stores nothing more, and that is no refused entry', async () => {
    const [a, b] = feedOf(2) as [string, string];
    await start();
    const real = t.app.intel.handlers[K]!;
    await work({
      [K]: async (job, ctx) => {
        await owner.query('UPDATE jobs SET lease_token = $2 WHERE id = $1', [job.id, randomUUID()]);
        await real(job, ctx);
      },
    });
    expect([await rows(a), await rows(b)]).toEqual([NOTHING, NOTHING]);
    expect(logged(warn)).toEqual([]);
    expect(await state()).toBeUndefined();
  });

  it('two scans of one source at the same time: every entry once, the refused one in neither', async () => {
    const all = feedOf(12);
    await refuse('intel_event_versions', { [all[5]!]: '23514' });
    await start();
    await start();
    const done = await Promise.all([work(), work(), work()]);
    expect(done.reduce((n, r) => n + r.failed, 0)).toBe(0);
    await workOff();
    for (const [i, title] of all.entries())
      expect(await rows(title)).toEqual(i === 5 ? NOTHING : COMPLETE);
    expect((await jobs()).map((j) => j.status).sort()).toEqual([
      'QUEUED',
      'SUCCEEDED',
      'SUCCEEDED',
    ]);
  });

  it('a permission that is withdrawn during the scan stops it; it is not taken for a refused entry', async () => {
    const all = feedOf(3);
    const body = answer;
    answer = async () => {
      await owner.query('UPDATE intel_content_sources SET enabled = false WHERE source_id = $1', [
        FED,
      ]);
      return body();
    };
    await start();
    expect(await work()).toMatchObject({ succeeded: 0, failed: 1 });
    for (const title of all) expect(await rows(title)).toEqual(NOTHING);
    expect(await state()).toMatchObject({
      state: 'FAILED',
      last_error_category: 'SOURCE_DISABLED',
    });
    expect((await jobs()).map((j) => j.status)).toEqual(['QUEUED']);
  });

  it('text that PostgreSQL cannot store, as a source could really send it, costs only its own entry', async () => {
    const tag = randomUUID().slice(0, 8);
    const quake = (id: string, title: string) => ({
      id: `${id}-${tag}`,
      properties: {
        mag: 6.1,
        place: title,
        time: Date.parse('2026-11-20T04:00:00Z'),
        updated: Date.parse('2026-11-20T05:00:00Z'),
        url: `https://earthquake.usgs.gov/earthquakes/eventpage/${id}`,
        title,
        status: 'reviewed',
      },
      geometry: { coordinates: [10, 20, 30] },
    });
    serve(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          quake('good', `Good ${tag}`),
          quake('zero', `Zero \u0000 ${tag}`), // a zero byte is no text for PostgreSQL
          quake('half', `Half \ud83d ${tag}`), // half a character pair is no JSON for it
          quake('last', `Last ${tag}`),
        ],
      }),
    );
    await start(USGS);
    expect(await work()).toMatchObject({ succeeded: 1, failed: 0 });
    expect([await rows(`Good ${tag}`), await rows(`Last ${tag}`)]).toEqual([COMPLETE, COMPLETE]);
    const { rows: ids } = await t.db.query(
      `SELECT source_event_id FROM intel_source_observations WHERE source_event_id LIKE $1 ORDER BY 1`,
      [`%-${tag}`],
    );
    expect(ids.map((r) => r.source_event_id)).toEqual([`good-${tag}`, `last-${tag}`]);
    expect(await state(USGS)).toMatchObject({ outcome: 'PARTIAL', stored: 2, rejected: 2 });
    expect((await kept(USGS)).rejectedEntries).toEqual([
      { entry: `item 2: zero-${tag}`, reason: expect.stringMatching(/^DB_22/) },
      { entry: `item 3: half-${tag}`, reason: expect.stringMatching(/^DB_22/) },
    ]);
  });

  it('names a refused entry without what a link could carry, and at most 20 of them', async () => {
    const all = feedOf(30);
    const secret = 'https://user:hunter2@www.federalreserve.gov/x?key=abc123';
    const pair = `${'x'.repeat(119)}\u{1F30B}`; // the cut after 120 characters goes through this one
    const body = await (await answer()).text();
    serve(
      body
        .replace(`<guid>${all[0]}<`, `<guid>${secret}<`)
        .replace(`<guid>${all[1]}<`, `<guid>${pair}${pair}<`),
    );
    await refuse(
      'intel_source_observations',
      Object.fromEntries(all.slice(0, 25).map((x) => [x, '23514'])),
    );
    await start();
    await workOff();
    expect(await state()).toMatchObject({ outcome: 'PARTIAL', stored: 5, rejected: 25 });
    const { rejectedEntries } = await kept();
    expect(rejectedEntries).toHaveLength(20);
    expect(rejectedEntries[0]).toEqual({
      entry: 'item 1: www.federalreserve.gov/x',
      reason: 'DB_23514',
    });
    expect(rejectedEntries[1]).toEqual({
      entry: `item 2: ${'x'.repeat(119)}`,
      reason: 'DB_23514',
    });
    const written = JSON.stringify([warn.mock.calls, error.mock.calls, rejectedEntries]);
    expect(written).not.toMatch(/hunter2|abc123|refused:/);
  });
});
