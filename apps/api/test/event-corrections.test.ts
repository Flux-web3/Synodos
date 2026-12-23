import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPool, withTransaction, type Db } from '../src/db/pool';
import { enqueueFundamentalSource } from '../src/intel/eventIngestion';
import { hasPreMoveConfidenceEvidence } from '../src/intel/fundamentalAttribution';
import {
  recordEventAssetLink,
  recordSourceObservation,
  writeCanonicalEvent,
  type CanonicalEventInput,
} from '../src/intel/fundamentalEvents';
import { runWorkerOnce, type JobKind } from '../src/intel/jobs';
import { appendResolutionEvent } from '../src/loop/resolution';
import { BLS, FED, offlineFetch, USGS } from './fixtures/official-feeds';
import {
  makeApp,
  probabilityEntry,
  registeredClient,
  type Client,
  type TestContext,
} from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';
import { changedTables, tableSnapshot } from './table-snapshot';

/**
 * Corrections of an official source: a new version of the same event, found by the ID the source keeps for the
 * entry. Every scan goes through the queue, the handlers of the application and the real adapters; only the
 * feeds are offline files. Shares a database with event-study.integration.test.ts, which uses other sources.
 */
const RUNTIME = isolatedUrl(TEST_DATABASE_URL, 'eventstudy');
const OWNER = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'eventstudy');
const NOW = new Date('2026-12-12T16:30:00.000Z');
const SCAN: JobKind = 'INGEST_FUNDAMENTAL_EVENTS';
const SECRET = 's'.repeat(48);

let t: TestContext;
let owner: Db;
let client: Client;
let body = '';
let tag = '';

const bls = (
  ...entries: { id: string; title: string; start?: string; stamp?: string; more?: string[] }[]
) =>
  [
    'BEGIN:VCALENDAR',
    ...entries.flatMap((e) => [
      'BEGIN:VEVENT',
      `UID:${e.id}`,
      `DTSTAMP:${e.stamp ?? '20261201T120000Z'}`,
      `DTSTART;TZID=America/New_York:${e.start ?? '20270113T083000'}`,
      `SUMMARY:${e.title}`,
      ...(e.more ?? []),
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ].join('\r\n');
const fed = (id: string, title: string, at = 'Sat, 12 Dec 2026 16:00:00 GMT') =>
  `<?xml version="1.0"?><rss version="2.0"><channel><item><title>${title}</title>` +
  `<link>https://www.federalreserve.gov/newsevents/${id}.htm</link><guid>${id}</guid><pubDate>${at}</pubDate></item></channel></rss>`;
const usgs = (id: string, p: Record<string, unknown> = {}, coordinates = [10, 20, 30]) =>
  JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        id,
        properties: {
          mag: 6.1,
          place: 'Offline region',
          time: Date.parse('2026-12-10T04:00:00Z'),
          updated: Date.parse('2026-12-10T05:00:00Z'),
          url: `https://earthquake.usgs.gov/earthquakes/eventpage/${id}`,
          title: `M 6.1 ${id}`,
          status: 'reviewed',
          ...p,
        },
        geometry: { coordinates },
      },
    ],
  });
const updated = (hour: number) => Date.parse(`2026-12-10T${String(hour).padStart(2, '0')}:00:00Z`);

beforeAll(async () => {
  vi.stubGlobal(
    'fetch',
    offlineFetch(() => new Response(body)),
  );
  t = await makeApp({
    env: { DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: OWNER, CRON_SECRET: SECRET },
    now: () => NOW,
  });
  owner = createPool(testConfig({ DATABASE_URL: OWNER }));
  for (const source of [BLS, FED, USGS]) await enable(source);
  client = (await registeredClient(t.app)).client;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await owner?.end();
  await t?.close();
});
beforeEach(() => {
  tag = randomUUID().slice(0, 8);
});

async function enable(source: string) {
  await owner.query(
    `INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, can_ingest,
       can_store_metadata, can_store_headline, can_derive, can_display_title, can_display_derived,
       can_retain_history, can_historical_replay, attribution_text, terms_reference, terms_evidence_sha256)
     VALUES ($1, 1, 'APPROVED', '2026-01-01', '2099-01-01', true, true, true, true, true, true, true, true,
       'Offline attribution', 'https://example.org/terms', $2)`,
    [source, 'a'.repeat(64)],
  );
  await owner.query('UPDATE intel_content_sources SET enabled = true WHERE source_id = $1', [
    source,
  ]);
}
/** Another source, whose reports are written directly. */
async function newSource(sourceClass: string) {
  const id = 'corrections-' + randomUUID();
  await owner.query(
    `INSERT INTO intel_content_sources (source_id, display_name, source_class, homepage_url, enabled)
     VALUES ($1, 'Other source', $2, 'https://example.org', false)`,
    [id, sourceClass],
  );
  await enable(id);
  return id;
}
/** Work off the queued scans of a source; each must succeed at once. */
async function scan(source: string, feed: string, scans = 1) {
  body = feed;
  const ids = Array.from({ length: scans }, () => randomUUID());
  for (const scanId of ids) await enqueueFundamentalSource(t.db, source, NOW, { scanId });
  const work = () =>
    runWorkerOnce(t.db, t.app.intel.handlers, NOW, { kinds: [SCAN], clock: () => NOW });
  await Promise.all(ids.map(work));
  const { rows } = await owner.query(
    `SELECT DISTINCT status, last_error FROM jobs WHERE kind = $1 AND payload->>'scanId' = ANY ($2)`,
    [SCAN, ids],
  );
  expect(rows).toEqual([{ status: 'SUCCEEDED', last_error: null }]);
  const last = await owner.query(`SELECT details FROM pipeline_checkpoints WHERE name = $1`, [
    `fundamental:${source}`,
  ]);
  expect(last.rows[0].details).toMatchObject({ rejected: 0, unreadable: [] });
}
type Version = {
  event_id: string;
  version: number;
  title: string;
  status: string;
  at: string;
  lineage: string;
  confidence: string;
};
/** Every version of every event that an entry whose ID contains the mark has contributed to, oldest first. */
const history = async (mark = tag): Promise<Version[]> =>
  (
    await owner.query<Version>(
      `SELECT v.event_id::text, v.version, v.title, v.status, v.source_confidence AS confidence,
              to_char(v.event_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS at,
              (SELECT string_agg(eo.lineage_type, ',' ORDER BY eo.lineage_type) FROM intel_event_observations eo
                WHERE eo.event_id = v.event_id AND eo.event_version = v.version) AS lineage
         FROM intel_event_versions v JOIN intel_events e USING (event_id)
        WHERE v.event_id IN (SELECT eo.event_id FROM intel_event_observations eo
                               JOIN intel_source_observations o USING (observation_id)
                              WHERE position($1 in o.source_event_id) > 0)
        ORDER BY e.created_at, v.event_id, v.version`,
      [mark],
    )
  ).rows;
/** The rows of the versions as they are stored, with what supports them. */
const raw = async (eventId: string, upTo: number) =>
  (
    await owner.query(
      `SELECT v::text AS version, (SELECT string_agg(eo::text, '|' ORDER BY eo::text) FROM intel_event_observations eo
                                    WHERE eo.event_id = v.event_id AND eo.event_version = v.version) AS sources
         FROM intel_event_versions v WHERE v.event_id = $1 AND v.version <= $2 ORDER BY v.version`,
      [eventId, upTo],
    )
  ).rows;
const observations = async (mark = tag) =>
  Number(
    (
      await owner.query(
        `SELECT count(*) AS n FROM intel_source_observations WHERE position($1 in source_event_id) > 0`,
        [mark],
      )
    ).rows[0].n,
  );
const shown = async (eventId: string) =>
  (await client.get('/fundamental/events?limit=100'))
    .json()
    .items.filter((e: { eventId: string }) => e.eventId === eventId);

describe('a correction is a new version of the same event', () => {
  it.each<[string, string, (id: string) => [string, string], Partial<Version>, Partial<Version>]>([
    [
      'BLS title',
      BLS,
      (id) => [
        bls({ id, title: `Price index ${id}` }),
        bls({ id, title: `Producer prices ${id}` }),
      ],
      { title: 'Price index #', at: '2027-01-13 13:30' },
      { title: 'Producer prices #', at: '2027-01-13 13:30' },
    ],
    [
      'BLS day',
      BLS,
      (id) => [
        bls({ id, title: `Jobs ${id}` }),
        bls({ id, title: `Jobs ${id}`, start: '20270210T083000' }),
      ],
      { title: 'Jobs #', at: '2027-01-13 13:30' },
      { title: 'Jobs #', at: '2027-02-10 13:30' },
    ],
    [
      'BLS time on the same day',
      BLS,
      (id) => [
        bls({ id, title: `Jobs ${id}` }),
        bls({ id, title: `Jobs ${id}`, start: '20270113T100000' }),
      ],
      { at: '2027-01-13 13:30' },
      { at: '2027-01-13 15:00' },
    ],
    [
      'Federal Reserve title',
      FED,
      (id) => [fed(id, `Statment ${id}`), fed(id, `Statement ${id}`)],
      { title: 'Statment #', status: 'CORROBORATED' },
      { title: 'Statement #', status: 'CORROBORATED' },
    ],
    [
      'Federal Reserve date',
      FED,
      (id) => [fed(id, `Minutes ${id}`), fed(id, `Minutes ${id}`, 'Fri, 11 Dec 2026 16:00:00 GMT')],
      { at: '2026-12-12 16:00' },
      { at: '2026-12-11 16:00' },
    ],
    [
      'USGS magnitude, title and origin time',
      USGS,
      (id) => [
        usgs(id),
        usgs(id, {
          mag: 5.9,
          title: `M 5.9 ${id}`,
          time: Date.parse('2026-12-09T23:59:00Z'),
          updated: updated(6),
        }),
      ],
      { title: 'M 6.1 #', at: '2026-12-10 04:00' },
      { title: 'M 5.9 #', at: '2026-12-09 23:59' },
    ],
    [
      'USGS place and depth, neither in the title',
      USGS,
      (id) => [usgs(id), usgs(id, { place: 'Another region', updated: updated(6) }, [10, 20, 35])],
      { title: 'M 6.1 #' },
      { title: 'M 6.1 #' },
    ],
  ])('%s', async (_name, source, feeds, first, second) => {
    const id = `c-${tag}`;
    const [before, after] = feeds(id);
    const named = (v: Partial<Version>) =>
      v.title ? { ...v, title: v.title.replace('#', id) } : v;
    await scan(source, before);
    const [v1, ...none] = await history();
    expect(none).toEqual([]);
    expect(v1).toMatchObject({
      version: 1,
      lineage: 'ORIGINATES',
      confidence: 'PRIMARY_CONFIRMED',
    });
    expect(v1).toMatchObject(named(first));
    const stored = await raw(v1!.event_id, 1);

    await scan(source, after);
    const versions = await history();
    expect(versions).toHaveLength(2);
    expect(versions[1]).toMatchObject({
      event_id: v1!.event_id,
      version: 2,
      lineage: 'CORRECTS',
      confidence: 'PRIMARY_CONFIRMED',
      ...named(second),
    });
    // The first version and its source are untouched, and each version names its own observation.
    expect(await raw(v1!.event_id, 1)).toEqual(stored);
    expect(await observations()).toBe(2);
    // Readers get the event once, as it is now.
    const seen = await shown(v1!.event_id);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ version: 2, title: versions[1]!.title });

    // Every further scan of the same feed, also several at once, adds nothing.
    await scan(source, after);
    await scan(source, after, 3);
    expect(await history()).toEqual(versions);
    expect(await observations()).toBe(2);
  });

  it('corrected facts are in the new version, the old ones stay in the old one', async () => {
    const id = `facts-${tag}`;
    await scan(USGS, usgs(id, { felt: 3 }));
    await scan(USGS, usgs(id, { felt: 40, tsunami: 1, updated: updated(6) }));
    const { rows } = await owner.query(
      `SELECT v.version, f->>'factType' AS fact, f->>'valueText' AS value, o.source_updated_at AS updated
         FROM intel_event_versions v, jsonb_array_elements(v.facts) f
         JOIN intel_source_observations o ON o.observation_id = (f->>'observationId')::uuid
        WHERE v.title = $1 AND f->>'factType' IN ('FELT_REPORT_COUNT', 'TSUNAMI_FLAG') ORDER BY 1, 2`,
      [`M 6.1 ${id}`],
    );
    expect(rows).toEqual([
      { version: 1, fact: 'FELT_REPORT_COUNT', value: '3', updated: new Date(updated(5)) },
      { version: 2, fact: 'FELT_REPORT_COUNT', value: '40', updated: new Date(updated(6)) },
      { version: 2, fact: 'TSUNAMI_FLAG', value: '1', updated: new Date(updated(6)) },
    ]);
  });

  it('several corrections, and one that goes back to the first text, are each a version', async () => {
    const id = `c-${tag}`;
    // The Federal Reserve gives no time of its corrections, so the observation of the first text returns too.
    for (const title of ['A', 'B', 'A', 'B', 'C']) {
      await scan(FED, fed(id, `${title} ${id}`));
      await scan(FED, fed(id, `${title} ${id}`));
    }
    const versions = await history();
    expect(new Set(versions.map((v) => v.event_id)).size).toBe(1);
    expect(versions.map((v) => [v.version, v.title, v.lineage])).toEqual([
      [1, `A ${id}`, 'ORIGINATES'],
      [2, `B ${id}`, 'CORRECTS'],
      [3, `A ${id}`, 'CORRECTS'],
      [4, `B ${id}`, 'CORRECTS'],
      [5, `C ${id}`, 'CORRECTS'],
    ]);
    expect(await observations()).toBe(3);
  });

  it('a confirmation is an update and a cancellation a retraction, not a correction', async () => {
    const id = `u-${tag}`;
    await scan(USGS, usgs(id, { status: 'automatic' }));
    await scan(USGS, usgs(id, { updated: updated(6) }));
    expect((await history()).map((v) => [v.version, v.status, v.lineage])).toEqual([
      [1, 'REPORTED_UNCONFIRMED', 'ORIGINATES'],
      [2, 'CORROBORATED', 'UPDATES'],
    ]);
    const cancelled = `x-${tag}-x`;
    await scan(BLS, bls({ id: cancelled, title: `Jobs ${cancelled}` }));
    await scan(
      BLS,
      bls({ id: cancelled, title: `CANCELLED Jobs ${cancelled}`, more: ['STATUS:CANCELLED'] }),
    );
    const versions = await history(cancelled);
    expect(versions.map((v) => [v.version, v.status, v.lineage])).toEqual([
      [1, 'SCHEDULED', 'ORIGINATES'],
      [2, 'RETRACTED', 'RETRACTS'],
    ]);
    expect(new Set(versions.map((v) => v.event_id)).size).toBe(1);
  });

  it('the same entry with a new time stamp only is kept as an observation, not as a version', async () => {
    const id = `s-${tag}`;
    await scan(BLS, bls({ id, title: `Jobs ${id}`, stamp: '20261201T120000Z' }));
    await scan(BLS, bls({ id, title: `Jobs ${id}`, stamp: '20261202T120000Z' }));
    expect(await history()).toHaveLength(1);
    expect(await observations()).toBe(2);
  });

  it('an older state that arrives late changes nothing', async () => {
    const id = `l-${tag}`;
    await scan(USGS, usgs(id, { updated: updated(5) }));
    await scan(USGS, usgs(id, { mag: 6.4, title: `M 6.4 ${id}`, updated: updated(9) }));
    const versions = await history();
    expect(versions).toHaveLength(2);
    // One that was never seen, and the first one again.
    await scan(USGS, usgs(id, { mag: 6.2, title: `M 6.2 ${id}`, updated: updated(7) }));
    await scan(USGS, usgs(id, { updated: updated(5) }));
    expect(await history()).toEqual(versions);
    expect(await observations()).toBe(3);
    // A newer one still counts.
    await scan(USGS, usgs(id, { mag: 6.5, title: `M 6.5 ${id}`, updated: updated(10) }));
    expect((await history()).map((v) => v.title)).toEqual([
      `M 6.1 ${id}`,
      `M 6.4 ${id}`,
      `M 6.5 ${id}`,
    ]);
  });

  it('a correction found by several scans at the same time is one version', async () => {
    const id = `p-${tag}`;
    await scan(BLS, bls({ id, title: `Before ${id}` }), 3);
    await scan(BLS, bls({ id, title: `After ${id}`, start: '20270301T083000' }), 3);
    expect((await history()).map((v) => [v.version, v.title])).toEqual([
      [1, `Before ${id}`],
      [2, `After ${id}`],
    ]);
  });
});

describe('an ID that does not name one event is never guessed from', () => {
  it('two entries under one ID stay two events, also when only one of them is left', async () => {
    const id = `d-${tag}`;
    const one = { id, title: `Jobs ${id}`, start: '20270113T083000' };
    const two = { id, title: `Prices ${id}`, start: '20270114T083000' };
    for (let i = 0; i < 3; i += 1) await scan(BLS, bls(one, two));
    const both = await history();
    expect(both.map((v) => [v.version, v.title]).sort()).toEqual([
      [1, `Jobs ${id}`],
      [1, `Prices ${id}`],
    ]);
    for (const left of [one, two]) await scan(BLS, bls(left));
    expect(await history()).toEqual(both);
    // Corrected now, it could be either: a new event, as before, instead of a change to the wrong one.
    await scan(BLS, bls({ ...one, title: `Wages ${id}` }));
    const after = await history();
    expect(after).toHaveLength(3);
    expect(after).toEqual(expect.arrayContaining(both));
    expect(after.map((v) => [v.version, v.lineage])).toEqual(Array(3).fill([1, 'ORIGINATES']));
    // Where title and day still say which one it is, it is recognised.
    await scan(BLS, bls({ ...two, stamp: '20261205T120000Z' }));
    expect(await history()).toEqual(after);
  });

  it('two entries of the source in one event: moving one of them does not move the other', async () => {
    const title = `Jobs ${tag}`;
    const a = { id: `a-${tag}`, title };
    const b = { id: `b-${tag}`, title };
    await scan(BLS, bls(a, b));
    const before = await history();
    expect(new Set(before.map((v) => v.event_id)).size).toBe(1);
    await scan(BLS, bls(a, { ...b, start: '20270210T083000' }));
    const versions = await history();
    expect(versions.filter((v) => v.event_id === before[0]!.event_id)).toEqual(before);
    expect(versions.slice(before.length)).toMatchObject([{ version: 1, at: '2027-02-10 13:30' }]);
    await scan(BLS, bls(a, { ...b, start: '20270210T083000' }));
    expect(await history()).toEqual(versions);
  });

  it('IDs longer than the column that differ only at the end are different entries', async () => {
    const long = `${tag}-${'x'.repeat(260)}`;
    const a = { id: `${long}-1`, title: `Jobs ${tag}` };
    const b = { id: `${long}-2`, title: `Prices ${tag}` };
    await scan(BLS, bls(a, b));
    await scan(BLS, bls(a));
    await scan(BLS, bls(b));
    const versions = await history();
    expect(versions.map((v) => v.version)).toEqual([1, 1]);
    expect(new Set(versions.map((v) => v.event_id)).size).toBe(2);
    await scan(BLS, bls({ ...b, title: `Consumer prices ${tag}` }));
    expect((await history()).filter((v) => v.version === 2)).toMatchObject([
      { title: `Consumer prices ${tag}`, lineage: 'CORRECTS' },
    ]);
  });
});

describe('other sources and a corrected event', () => {
  const report = async (sourceId: string, title: string, at: string, sourceEntry = false) => {
    const id = `r-${tag}`;
    const { observationId } = await recordSourceObservation(
      t.db,
      {
        sourceId,
        sourceEventId: id,
        headline: title,
        contentSha256: (Buffer.from(title + at).toString('hex') + '0'.repeat(64)).slice(-64),
        observedCategory: 'MACRO',
        publishedAt: null,
        eventOccurredAt: at,
        sourceUpdatedAt: null,
        firstSeenAt: NOW.toISOString(),
        dataClass: 'LICENSED_EXTERNAL',
      },
      NOW,
    );
    const event: CanonicalEventInput = {
      category: 'MACRO',
      status: 'REPORTED_UNCONFIRMED',
      severity: 'UNKNOWN',
      title,
      eventOccurredAt: at,
      timePrecision: 'EXACT',
      facts: [{ factType: 'REPORT', subject: 'Other source', valueText: title, observationId }],
      sourceObservations: [{ observationId, lineageType: 'INDEPENDENT_CORROBORATION' }],
    };
    return withTransaction(t.db, (tx) =>
      writeCanonicalEvent(tx, event, NOW, undefined, { sourceEntry }),
    );
  };

  it('cannot undo the correction; whoever confirms it joins the event', async () => {
    const news = await newSource('LICENSED_NEWS');
    const id = `c-${tag}`;
    const title = `Jobs ${id}`;
    const [day1, day2] = ['2027-01-13T13:30:00.000Z', '2027-02-10T13:30:00.000Z'];
    await scan(BLS, bls({ id, title }));
    const early = await report(news, title, day1);
    expect(early.version).toBe(2); // same title and day: the same event, as before
    await scan(BLS, bls({ id, title, start: '20270210T083000' }));
    const corrected = await history(id);
    expect(corrected.map((v) => [v.event_id, v.version, v.at])).toEqual([
      [early.eventId, 1, '2027-01-13 13:30'],
      [early.eventId, 2, '2027-01-13 13:30'],
      [early.eventId, 3, '2027-02-10 13:30'],
    ]);

    // The same report again says nothing new.
    expect(await report(news, title, day1)).toMatchObject({
      eventId: early.eventId,
      version: 2,
      duplicateVersion: true,
    });
    // A new report of the old day is not evidence for the corrected event and does not change it back.
    const stale = await report(await newSource('LICENSED_NEWS'), title, day1);
    expect(stale.eventId).not.toBe(early.eventId);
    expect(stale.version).toBe(1);
    expect((await report(await newSource('LICENSED_NEWS'), title, day1)).eventId).toBe(
      stale.eventId,
    );
    expect(await history(id)).toEqual(corrected);
    // One of the new day belongs to it, although the event was created under the old one.
    const joined = await report(await newSource('LICENSED_NEWS'), title, day2);
    expect(joined).toMatchObject({ eventId: early.eventId, version: 4 });
    // And the official entry, read again, adds nothing on top of that.
    await scan(BLS, bls({ id, title, start: '20270210T083000' }));
    expect(await history(id)).toHaveLength(4);
  });

  it('each field on its own is enough for a new version of the event', async () => {
    const sourceId = await newSource('OFFICIAL_PRIMARY');
    const fact = (valueText: string) => (observationId: string) => ({
      facts: [{ factType: 'VALUE', subject: 'Notice', valueText, observationId }],
    });
    type Change =
      Partial<CanonicalEventInput> | ((observationId: string) => Partial<CanonicalEventInput>);
    const changes: [Change, string][] = [
      [fact('1'), 'ORIGINATES'],
      [fact('2'), 'CORRECTS'],
      [{ title: `Another notice ${tag}` }, 'CORRECTS'],
      [{ category: 'REGULATORY' }, 'CORRECTS'],
      [{ summary: 'A corrected summary.' }, 'CORRECTS'],
      [{ eventOccurredAt: '2027-03-01T00:00:00.000Z' }, 'CORRECTS'],
      [{ timePrecision: 'DATE' }, 'CORRECTS'],
      [{ geographies: ['Canada'] }, 'CORRECTS'],
      [{ severity: 'HIGH' }, 'UPDATES'],
      [{ status: 'ESCALATED' }, 'UPDATES'],
      [{ status: 'RETRACTED' }, 'RETRACTS'],
      [{ eventOccurredAt: null }, 'RETRACTS'], // without a date there is no key, but the entry is known
    ];
    let event: Omit<CanonicalEventInput, 'sourceObservations'> = {
      category: 'MACRO',
      status: 'CORROBORATED',
      severity: 'UNKNOWN',
      title: `Notice ${tag}`,
      eventOccurredAt: '2027-02-01T00:00:00.000Z',
      timePrecision: 'EXACT',
      geographies: ['United States'],
    };
    for (const [i, [change]] of changes.entries()) {
      const { observationId } = await recordSourceObservation(
        t.db,
        {
          sourceId,
          sourceEventId: `n-${tag}`,
          contentSha256: String(i).padStart(64, '0'),
          observedCategory: 'MACRO',
          firstSeenAt: NOW.toISOString(),
          dataClass: 'LICENSED_EXTERNAL',
        },
        NOW,
      );
      event = { ...event, ...(typeof change === 'function' ? change(observationId) : change) };
      const facts = event.facts!.map((f) => ({ ...f, observationId }));
      const written = await withTransaction(t.db, (tx) =>
        writeCanonicalEvent(
          tx,
          { ...event, facts, sourceObservations: [{ observationId, lineageType: 'ORIGINATES' }] },
          NOW,
          undefined,
          { sourceEntry: true },
        ),
      );
      expect(written).toMatchObject({
        version: i + 1,
        duplicateVersion: false,
        sourceConfidence: 'PRIMARY_CONFIRMED',
      });
    }
    const versions = await history();
    expect(new Set(versions.map((v) => v.event_id)).size).toBe(1);
    expect(versions.map((v) => v.lineage)).toEqual(changes.map(([, lineage]) => lineage));
  });

  it('only an official source corrects by its ID: another one with a new title is a new event, as before', async () => {
    const news = await newSource('LICENSED_NEWS');
    const a = await report(news, `First ${tag}`, '2027-01-13T13:30:00.000Z', true);
    const b = await report(news, `Second ${tag}`, '2027-01-13T13:30:00.000Z', true);
    expect(b.eventId).not.toBe(a.eventId);
  });

  it('a corrected statement of an official source is still the word of that source', () => {
    const evidence = (lineageType: string, sourceClass = 'MACRO_OFFICIAL') => [
      { sourceId: 's', sourceClass, lineageType, timing: 'SCANNER_KNOWN_BEFORE_MOVE' as const },
    ];
    for (const l of ['ORIGINATES', 'UPDATES', 'CORRECTS', 'RETRACTS'])
      expect(hasPreMoveConfidenceEvidence('PRIMARY_CONFIRMED', evidence(l)), l).toBe(true);
    expect(hasPreMoveConfidenceEvidence('PRIMARY_CONFIRMED', evidence('SYNDICATED_COPY'))).toBe(
      false,
    );
    expect(
      hasPreMoveConfidenceEvidence('PRIMARY_CONFIRMED', evidence('CORRECTS', 'LICENSED_NEWS')),
    ).toBe(false);
  });
});

describe('an event that is already referenced', () => {
  it('studies, attributions, forecasts, orders, reports and settlements stay as they were recorded', async () => {
    const id = `ref-${tag}`;
    await scan(FED, fed(id, `Decision ${id}`));
    const [v1] = await history();
    const eventId = v1!.event_id;

    // A coin linked to version 1, and candles of a market for it.
    const asset = `asset-${id}`;
    const instrument = `spot-${id}`;
    const market = `market-${id}`;
    const crosswalkId = randomUUID();
    await owner.query(
      `INSERT INTO intel_assets (asset_id, symbol, name, chain_id, contract_address, identity_status, identity_evidence)
       VALUES ($1, 'TST', 'Test Coin', 'eip155:1', $2, 'VERIFIED', 'Synthetic fixture')`,
      [asset, `0x${randomUUID().replaceAll('-', '')}`],
    );
    await owner.query(
      `INSERT INTO underlying_assets (asset_id, symbol, name, data_class) VALUES ($1, 'TST', 'Test', 'SYNTHETIC')`,
      [`u-${id}`],
    );
    await owner.query(
      `INSERT INTO instruments (instrument_id, asset_id, kind, exchange, price_unit, base_unit, quote_unit, source_id, data_class)
       VALUES ($1, $2, 'SPOT', 'Test Exchange', 'USD', 'TST', 'USD', $3, 'SYNTHETIC')`,
      [instrument, `u-${id}`, market],
    );
    await owner.query(
      `INSERT INTO data_source_policies (source_id, version, status, policy) VALUES ($1, 'v1', 'GRANTED', $2)`,
      [
        market,
        JSON.stringify({
          sourceId: market,
          version: 'v1',
          dataClass: 'SYNTHETIC',
          status: 'GRANTED',
          purposes: ['INGESTION', 'STORAGE', 'FEATURE_CALCULATION', 'CUSTOMER_DISPLAY'],
          approvalReference: 'INTERNAL-SYNTHETIC-TEST',
          expiresAt: '2027-12-31T00:00:00.000Z',
          notes: 'Synthetic-only fixture',
        }),
      ],
    );
    await owner.query(
      `INSERT INTO intel_asset_instrument_crosswalk (crosswalk_id, asset_id, instrument_id, relationship,
         verification_status, evidence_url, evidence_sha256, valid_from)
       VALUES ($1, $2, $3, 'SAME_ASSET_SPOT', 'VERIFIED', 'https://example.org/identity', $4, '2026-01-01')`,
      [crosswalkId, asset, instrument, 'f'.repeat(64)],
    );
    for (const [i, close] of [100, 101, 102, 103, 105, 106].entries()) {
      const at = new Date(Date.parse('2026-12-12T15:50:00Z') + i * 300_000).toISOString();
      await owner.query(
        `INSERT INTO market_observations (instrument_id, timeframe_sec, observed_at, received_at, open, high, low, close,
           base_volume, quote_turnover, trade_count, units, source_id, data_class, transform_version)
         VALUES ($1, 300, $2, $2, $3, $3, $3, $3, 10, 1000, 10, $4, $5, 'SYNTHETIC', 'test-v1')`,
        [
          instrument,
          at,
          close,
          JSON.stringify({ price: 'USD', base: 'TST', quote: 'USD' }),
          market,
        ],
      );
    }
    const { rows: seen } = await owner.query<{ observation_id: string }>(
      `SELECT observation_id::text FROM intel_event_observations WHERE event_id = $1`,
      [eventId],
    );
    await recordEventAssetLink(
      t.db,
      {
        eventId,
        eventVersion: 1,
        assetId: asset,
        relationship: 'DIRECT',
        mechanism: 'Synthetic mechanism for this test',
        confidence: 'HIGH',
        evidenceObservationIds: [seen[0]!.observation_id],
      },
      NOW,
    );
    const study = async (eventVersion: number) =>
      client.post('/fundamental/event-studies', {
        eventId,
        eventVersion,
        crosswalkId,
        timeframeSec: 300,
        preBars: 3,
        postBars: 3,
        anchorBasis: 'FIRST_PUBLISHED',
      });
    const studied = await study(1);
    expect(studied.statusCode).toBe(200);
    const surgePayload = {
      surgeId: randomUUID(),
      instrumentId: instrument,
      anomalyType: 'VOLUME_SURGE',
      moveStartedAt: '2026-12-12T16:00:00.000Z',
      observedAt: '2026-12-12T16:15:00.000Z',
      timeframeSec: 300,
      volumeRatio: 2.5,
      currentQuoteTurnover: 3_000,
      baselineQuoteTurnover: 1_000,
    };
    const surge = () =>
      t.app.inject({
        method: 'POST',
        url: '/internal/vie/surges',
        headers: {
          authorization: `Bearer ${SECRET}`,
          'x-synodos-csrf': '1',
          origin: 'http://localhost:3000',
        },
        payload: surgePayload,
      });
    const attributed = await surge();
    expect(attributed.statusCode).toBe(200);
    expect(attributed.json().attribution.items).toMatchObject([{ eventId, version: 1 }]);

    // A forecast, an open position and a settled one, with their reports.
    const settledMarket = 'syn-syn-40-mar27';
    expect(
      (
        await client.post('/forecasts', {
          idempotencyKey: randomUUID(),
          marketId: settledMarket,
          outcomeId: 'yes',
          probabilityYes: '0.5',
        })
      ).statusCode,
    ).toBe(201);
    const reports: string[] = [];
    for (const marketId of ['mock-arvenia-election-2027', settledMarket]) {
      const e = await client.post(
        '/paper/entries',
        probabilityEntry({
          marketId,
          quantity: '10',
          limitPrice: '0.95',
          probability: {
            value: '0.97',
            source: 'USER_ESTIMATE',
            uncertaintyLow: null,
            uncertaintyHigh: null,
          },
        }),
      );
      expect(e.json()).toMatchObject({ reportStatus: 'OPEN' });
      reports.push(e.json().reportId);
    }
    await appendResolutionEvent(
      t.db,
      {
        marketId: settledMarket,
        status: 'RESOLVED',
        outcomeId: 'yes',
        source: 'SYNTHETIC_FIXTURE',
        evidenceRef: 'corrections test',
        supersedesEventId: null,
        dedupeKey: `corrections:${tag}`,
        recordedBy: 'test',
        resolvedAt: NOW,
      },
      NOW,
    );
    await runWorkerOnce(t.db, t.app.intel.handlers, NOW, {
      kinds: ['SETTLE_MARKET'],
      clock: () => NOW,
    });
    const read = async () =>
      Promise.all(reports.map(async (r) => (await client.get(`/reports/${r}`)).json()));
    const readBefore = await read();
    expect(readBefore.map((r) => r.report.status)).toEqual(['OPEN', 'SETTLED']);
    const pinned = await raw(eventId, 1);
    const before = await tableSnapshot(owner);

    // The source corrects title and day of the event.
    await scan(FED, fed(id, `Corrected decision ${id}`, 'Fri, 11 Dec 2026 12:00:00 GMT'));
    expect((await history()).map((v) => [v.event_id, v.version])).toEqual([
      [eventId, 1],
      [eventId, 2],
    ]);

    // Only the event, its source and the queue have changed. No study, attribution, forecast, order, fill,
    // report, settlement, ledger entry or resolution was added, removed or rewritten.
    expect(changedTables(before, await tableSnapshot(owner))).toEqual([
      'intel_event_observations',
      'intel_event_versions',
      'intel_source_observations',
      'job_kind_stats',
      'jobs',
      'pipeline_checkpoints',
    ]);
    expect(await raw(eventId, 1)).toEqual(pinned);
    expect(await read()).toEqual(readBefore);

    // The study still belongs to version 1 and is returned as it was made; version 2 has none.
    const again = (await study(1)).json();
    expect(again).toEqual({ ...studied.json(), idempotent: true });
    const { rows: runs } = await owner.query(
      `SELECT event_version FROM intel_event_study_runs WHERE event_id = $1`,
      [eventId],
    );
    expect(runs).toEqual([{ event_version: 1 }]);
    expect((await study(2)).statusCode).toBe(404); // the link to the coin was evidenced for version 1 only
    // The stored attribution keeps version 1. It is not passed off as the current context.
    expect((await surge()).statusCode).toBe(409);
    const { rows: stored } = await owner.query(
      `SELECT result FROM intel_vie_surge_attributions WHERE surge_id = $1`,
      [surgePayload.surgeId],
    );
    expect(stored).toEqual([{ result: attributed.json().attribution }]);
  });
});
