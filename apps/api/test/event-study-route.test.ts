import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool, type Db } from '../src/db/pool';
import { makeApp, registeredClient, type Client, type TestContext } from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';
import { changedTables, tableSnapshot } from './table-snapshot';

/**
 * POST /fundamental/event-studies as a client meets it: who may call it, what it refuses and how, repeated and
 * simultaneous requests, a failing database, and what one user can learn of another. The rules of the study
 * itself (rights, crosswalks, windows) are in event-study.integration.test.ts.
 */
const NOW = new Date('2026-12-12T16:30:00.000Z');
const URL_ = '/fundamental/event-studies';
const HEX = (c: string) => c.repeat(64);
/** Close prices of six five-minute bars; the event is published with the third one. */
const CLOSES = [100, 110, 125, 130, 100, 150];
const TIMES = ['15:50', '15:55', '16:00', '16:05', '16:10', '16:15'];

describe('POST /fundamental/event-studies', () => {
  let t: TestContext;
  let owner: Db;
  let alice: Client;
  let bob: Client;
  let body: Record<string, unknown>;
  const eventId = randomUUID();
  const crosswalkId = randomUUID();

  const marketPolicy = (version: string, status: 'GRANTED' | 'UNKNOWN') =>
    owner.query(
      `INSERT INTO data_source_policies (source_id, version, status, policy, recorded_at)
       VALUES ('route-market', $1, $2, $3, clock_timestamp())`,
      [
        version,
        status,
        JSON.stringify({
          sourceId: 'route-market',
          version,
          dataClass: 'SYNTHETIC',
          status,
          purposes: ['STORAGE', 'FEATURE_CALCULATION', 'CUSTOMER_DISPLAY'],
          approvalReference: 'INTERNAL-SYNTHETIC-TEST',
          expiresAt: '2099-01-01T00:00:00.000Z',
        }),
      ],
    );

  beforeAll(async () => {
    const db = isolatedUrl(TEST_DATABASE_URL, 'studyroute');
    const admin = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'studyroute');
    t = await makeApp({
      env: { DATABASE_URL: db, DATABASE_MIGRATION_URL: admin },
      now: () => NOW,
    });
    owner = createPool(testConfig({ DATABASE_URL: admin }));
    const [observation, link] = [randomUUID(), randomUUID()];
    const rows: [string, unknown[]][] = [
      [
        `INSERT INTO intel_content_sources (source_id, display_name, source_class, homepage_url, enabled)
         VALUES ('route-source', 'Route fixture', 'SYNTHETIC_FIXTURE', 'https://example.org', true)`,
        [],
      ],
      [
        `INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, can_ingest,
           can_store_metadata, can_store_headline, can_derive, can_display_title, can_display_derived,
           can_retain_history, can_historical_replay, attribution_text, terms_reference, terms_evidence_sha256)
         VALUES ('route-source', 1, 'APPROVED', '2026-01-01', '2099-01-01', true, true, true, true, true, true,
           true, true, 'Synthetic', 'https://example.org/terms', $1)`,
        [HEX('a')],
      ],
      [
        `INSERT INTO intel_assets (asset_id, symbol, name, chain_id, contract_address, identity_status, identity_evidence)
         VALUES ('route-asset', 'RTE', 'Route Coin', 'eip155:1', '0xroute', 'VERIFIED', 'Synthetic fixture')`,
        [],
      ],
      [
        `INSERT INTO underlying_assets (asset_id, symbol, name, data_class)
         VALUES ('route-underlying', 'RTE', 'Route Coin', 'SYNTHETIC')`,
        [],
      ],
      [
        `INSERT INTO instruments (instrument_id, asset_id, kind, exchange, price_unit, base_unit, quote_unit, source_id, data_class)
         VALUES ('route-spot', 'route-underlying', 'SPOT', 'Test', 'USD', 'RTE', 'USD', 'route-market', 'SYNTHETIC')`,
        [],
      ],
      [
        `INSERT INTO intel_source_observations (observation_id, source_id, rights_version, source_event_id, publisher,
           headline, content_sha256, language, observed_category, published_at, event_occurred_at, first_seen_at,
           ingested_at, data_class)
         VALUES ($1, 'route-source', 1, 'n-1', 'Fixture', 'Route upgrade', $2, 'en', 'PROTOCOL_UPGRADE',
           '2026-12-12T16:00Z', '2026-12-12T00:00Z', '2026-12-12T16:01Z', '2026-12-12T16:02Z', 'SYNTHETIC')`,
        [observation, HEX('b')],
      ],
      [
        `INSERT INTO intel_events (event_id, canonical_key, canonical_key_version) VALUES ($1, $2, 'event-key-v1')`,
        [eventId, HEX('c')],
      ],
      [
        `INSERT INTO intel_event_versions (event_id, version, category, status, severity, source_confidence, title,
           event_occurred_at, time_precision, content_sha256)
         VALUES ($1, 1, 'PROTOCOL_UPGRADE', 'REPORTED_UNCONFIRMED', 'MEDIUM', 'SINGLE_SOURCE', 'Route upgrade',
           '2026-12-12T00:00Z', 'DATE', $2)`,
        [eventId, HEX('d')],
      ],
      [
        `INSERT INTO intel_event_observations (event_id, event_version, observation_id, lineage_type)
         VALUES ($1, 1, $2, 'ORIGINATES')`,
        [eventId, observation],
      ],
      [
        `INSERT INTO intel_event_asset_links (link_id, link_fingerprint, event_id, event_version, asset_id, relationship,
           mechanism, confidence)
         VALUES ($1, $2, $3, 1, 'route-asset', 'DIRECT', 'The upgrade changes the asset', 'HIGH')`,
        [link, HEX('e'), eventId],
      ],
      [
        `INSERT INTO intel_event_asset_link_evidence (link_id, observation_id) VALUES ($1, $2)`,
        [link, observation],
      ],
      [
        `INSERT INTO intel_asset_instrument_crosswalk (crosswalk_id, asset_id, instrument_id, relationship,
           verification_status, evidence_url, evidence_sha256, valid_from)
         VALUES ($1, 'route-asset', 'route-spot', 'SAME_ASSET_SPOT', 'VERIFIED', 'https://example.org/i', $2, '2026-01-01')`,
        [crosswalkId, HEX('f')],
      ],
      ...CLOSES.map((c, i): [string, unknown[]] => [
        `INSERT INTO market_observations (instrument_id, timeframe_sec, observed_at, received_at, open, high, low, close,
           base_volume, quote_turnover, trade_count, units, source_id, data_class, transform_version)
         VALUES ('route-spot', 300, $1::timestamptz, $1::timestamptz + interval '1 second', $2, $3, $4, $2, 10, $5, 10,
           '{}', 'route-market', 'SYNTHETIC', 'v1')`,
        [`2026-12-12T${TIMES[i]}:00Z`, c, c + 15, c - 10, 1000 * (i + 1)],
      ]),
    ];
    for (const [text, params] of rows) await owner.query(text, params);
    await marketPolicy('v1', 'GRANTED');
    alice = (await registeredClient(t.app)).client;
    bob = (await registeredClient(t.app)).client;
    body = {
      eventId,
      eventVersion: 1,
      crosswalkId,
      timeframeSec: 300,
      preBars: 3,
      postBars: 3,
      anchorBasis: 'FIRST_PUBLISHED',
    };
  });
  afterAll(async () => {
    await owner?.end();
    await t?.close();
  });

  let caller = 0;
  /** Every call comes from an address of its own, so only the test of the limit meets it. */
  const send = (
    o: {
      as?: Client | null;
      payload?: unknown;
      headers?: Record<string, string | undefined>;
      from?: string;
    } = {},
  ) => {
    const headers: Record<string, string> = {};
    const all = {
      'x-synodos-csrf': '1',
      origin: 'http://localhost:3000',
      'content-type': 'application/json',
      cookie: (o.as === undefined ? alice : o.as)?.cookie ?? undefined,
      ...o.headers,
    };
    for (const [k, v] of Object.entries(all)) if (v !== undefined) headers[k] = v;
    caller += 1;
    const payload = o.payload === undefined ? body : o.payload;
    return t.app.inject({
      method: 'POST',
      url: URL_,
      headers,
      remoteAddress: o.from ?? `10.1.${caller >> 8}.${caller & 255}`,
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });
  };
  type Res = Awaited<ReturnType<typeof send>>;
  /** The one error envelope of the API, with nothing else in it. */
  const expectError = (r: Res, status: number, code: string, message?: string | RegExp) => {
    expect([r.statusCode, r.json().error?.code], r.body).toEqual([status, code]);
    const { error, ...rest } = r.json();
    expect(rest).toEqual({});
    expect(error.requestId).toBe(r.headers['x-request-id']);
    expect(
      Object.keys(error).filter((k) => !['code', 'message', 'details', 'requestId'].includes(k)),
    ).toEqual([]);
    if (message) expect(error.message).toMatch(message);
  };
  const runs = async () =>
    (
      await owner.query(
        `SELECT (SELECT count(*) FROM intel_event_study_runs)::int AS runs,
                (SELECT count(*) FROM intel_event_study_results)::int AS results`,
      )
    ).rows[0] as { runs: number; results: number };
  const untouched = { runs: 0, results: 0 };
  // Append-only for everybody; only the owner of the test database can empty them between two tests.
  beforeEach(() =>
    owner.query(`
      ALTER TABLE intel_event_study_results DISABLE TRIGGER USER;
      ALTER TABLE intel_event_study_runs DISABLE TRIGGER USER;
      DELETE FROM intel_event_study_results;
      DELETE FROM intel_event_study_runs;
      ALTER TABLE intel_event_study_results ENABLE TRIGGER USER;
      ALTER TABLE intel_event_study_runs ENABLE TRIGGER USER`),
  );

  it('needs a valid session, the request header and the origin of the application', async () => {
    const { client: gone } = await registeredClient(t.app);
    const old = gone.cookie!;
    expect((await gone.post('/auth/logout')).statusCode).toBeLessThan(300);
    const before = await tableSnapshot(owner);
    const no = { as: null };
    expectError(await send(no), 401, 'UNAUTHENTICATED');
    expectError(await send({ headers: { cookie: old } }), 401, 'UNAUTHENTICATED');
    expectError(
      await send({ headers: { cookie: `synodos_session=${'x'.repeat(43)}` } }),
      401,
      'UNAUTHENTICATED',
    );
    // Not signed in: the answer is the same for a body that could not be processed.
    expectError(await send({ ...no, payload: {} }), 401, 'UNAUTHENTICATED');
    expectError(await send({ headers: { 'x-synodos-csrf': undefined } }), 403, 'CSRF_REJECTED');
    expectError(await send({ headers: { origin: 'https://other.example' } }), 403, 'CSRF_REJECTED');
    expect(changedTables(before, await tableSnapshot(owner))).toEqual([]);
  });

  it('refuses every malformed request with 400, names the field, and stores nothing', async () => {
    const fields: [string, unknown[]][] = [
      ['eventId', [undefined, null, 7, '', 'not-a-uuid', `${eventId}'--`]],
      ['eventVersion', [undefined, null, '1', 0, -1, 1.5, 2 ** 31]],
      ['crosswalkId', [undefined, null, 'x']],
      ['timeframeSec', [undefined, '300', 59, 86_401, 60.5]],
      ['preBars', [undefined, 2, 501, 3.5]],
      ['postBars', [undefined, 2, 501]],
      ['anchorBasis', [undefined, 'first_published', 'INGESTED']],
    ];
    for (const [field, values] of fields)
      for (const value of values) {
        const r = await send({ payload: { ...body, [field]: value } });
        expectError(r, 400, 'VALIDATION_FAILED', 'Request validation failed');
        expect(r.json().error.details, `${field} = ${String(value)}`).toEqual([
          { path: field, message: expect.any(String) },
        ]);
      }
    // A field nobody knows is refused, not ignored: `userId` here must not look as if it had an effect.
    expectError(await send({ payload: { ...body, userId: 'x' } }), 400, 'VALIDATION_FAILED');
    for (const payload of ['{"eventId":', '', 'null', '[]', '"text"'])
      expectError(await send({ payload }), 400, 'VALIDATION_FAILED');
    expectError(
      await send({ headers: { 'content-type': 'text/plain' } }),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await send({ payload: { ...body, pad: 'x'.repeat(300_000) } }),
      413,
      'VALIDATION_FAILED',
    );
    expect(await runs()).toEqual(untouched);
  });

  it('answers each reason for not making a study with one status, one code and no study', async () => {
    const cases: [Record<string, unknown>, number, string, string][] = [
      [{ eventId: randomUUID() }, 404, 'NOT_FOUND', 'Event version not found.'],
      [{ eventVersion: 2 }, 404, 'NOT_FOUND', 'Event version not found.'],
      [
        { crosswalkId: randomUUID() },
        404,
        'NOT_FOUND',
        'No verified asset/instrument crosswalk exists.',
      ],
      [
        { anchorBasis: 'EVENT_OCCURRED' }, // only the day of the event is known
        400,
        'VALIDATION_FAILED',
        'Event-occurrence anchors require an exact timestamp.',
      ],
      [{ postBars: 4 }, 409, 'CONFLICT', 'Historical window is incomplete or contains gaps.'],
      [{ timeframeSec: 60 }, 409, 'CONFLICT', 'Historical window is incomplete or contains gaps.'],
    ];
    for (const [change, status, code, message] of cases)
      expectError(await send({ payload: { ...body, ...change } }), status, code, message);
    expect(await runs()).toEqual(untouched);
  });

  it('returns the study it stored, with the numbers of the candles, and changes nothing else', async () => {
    const before = await tableSnapshot(owner);
    const r = await send();
    expect(r.statusCode, r.body).toBe(200);
    const study = r.json();
    const vol = (a: number, b: number, c: number) =>
      Math.abs(Math.log(b / a) - Math.log(c / b)) / 2;
    const near = (x: number) => expect.closeTo(x, 12);
    expect(study).toEqual({
      studyId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      idempotent: false,
      dataClass: 'SYNTHETIC',
      quality: {
        preReturn: near(0.25), // 100 → 125
        postReturn: near(0.2), // 125 → 150
        preQuoteTurnover: 6000,
        postQuoteTurnover: 15000,
        turnoverRatio: 2.5,
        preRealizedVol: near(vol(100, 110, 125)),
        postRealizedVol: near(vol(130, 100, 150)),
        realizedVolRatio: near(vol(130, 100, 150) / vol(100, 110, 125)),
        maxFavourableExcursion: near(0.32), // 165 against 125
        maxAdverseExcursion: near(-0.28), // 90 against 125
        preBarCount: 3,
        postBarCount: 3,
        qualityStatus: 'VALID',
        reasonCodes: [],
      },
      exact: {
        preReturn: '0.25',
        postReturn: '0.2',
        preQuoteTurnover: '6000',
        postQuoteTurnover: '15000',
        turnoverRatio: '2.5',
        preRealizedVol: '0.016261595853', // these three also calculated with 60 digits in another language,
        postRealizedVol: '0.333914686288',
        realizedVolRatio: '20.533943243384',
        maxFavourableExcursion: '0.32',
        maxAdverseExcursion: '-0.28',
      },
    });
    const { rows } = await owner.query(
      `SELECT r.study_id, r.event_id, r.event_version, r.crosswalk_id, r.instrument_id, r.source_id,
              r.source_policy_version, r.data_class, r.timeframe_sec, r.anchor_basis, r.event_anchor_at,
              r.window_spec, r.quality, x.horizon_sec, x.post_return::float8 AS post_return
         FROM intel_event_study_runs r JOIN intel_event_study_results x USING (study_id)`,
    );
    expect(rows).toEqual([
      {
        study_id: study.studyId,
        event_id: eventId,
        event_version: 1,
        crosswalk_id: crosswalkId,
        instrument_id: 'route-spot',
        source_id: 'route-market',
        source_policy_version: 'v1',
        data_class: 'SYNTHETIC',
        timeframe_sec: 300,
        anchor_basis: 'FIRST_PUBLISHED',
        event_anchor_at: new Date('2026-12-12T16:00:00Z'),
        window_spec: { preBars: 3, postBars: 3 },
        quality: study.quality,
        horizon_sec: 900,
        post_return: near(0.2),
      },
    ]);
    // No order, position, job, signal or alert: only the study.
    expect(changedTables(before, await tableSnapshot(owner))).toEqual([
      'intel_event_study_results',
      'intel_event_study_runs',
    ]);
  });

  it('a repeated request returns the first study, also when many arrive at once', async () => {
    // The first one takes its time before it has written everything, so the others certainly arrive meanwhile.
    await owner.query(`CREATE FUNCTION route_slow() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$;
      CREATE TRIGGER route_slow BEFORE INSERT ON intel_event_study_results
        FOR EACH ROW EXECUTE FUNCTION route_slow()`);
    const all = await Promise.all(
      Array.from({ length: 10 }, (_, i) => send({ as: i % 2 ? alice : bob })),
    ).finally(() => owner.query('DROP FUNCTION route_slow() CASCADE'));
    expect(all.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    const made = all.map((r) => r.json());
    expect(new Set(made.map((x) => x.studyId)).size).toBe(1);
    expect(made.filter((x) => !x.idempotent)).toHaveLength(1);
    expect(await runs()).toEqual({ runs: 1, results: 1 });
    const first = made.find((x) => !x.idempotent)!;
    expect((await send()).json()).toEqual({ ...first, idempotent: true });
    // Another question is another study.
    const other = (await send({ payload: { ...body, anchorBasis: 'FIRST_SEEN' } })).json();
    expect(other.studyId === first.studyId).toBe(false);
  });

  it.each([
    ['refuses the second write', `RAISE EXCEPTION 'internal detail of the database'`],
    ['ends the connection', `PERFORM pg_terminate_backend(pg_backend_pid())`],
  ])(
    'the database %s: 500 without details, nothing half stored, and a retry works',
    async (_n, fault) => {
      await owner.query(`CREATE FUNCTION route_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN ${fault}; RETURN NEW; END $$;
      CREATE TRIGGER route_fault BEFORE INSERT ON intel_event_study_results
        FOR EACH ROW EXECUTE FUNCTION route_fault()`);
      try {
        const r = await send();
        expectError(r, 500, 'INTERNAL', /^Internal error$/);
        expect(await runs()).toEqual(untouched);
      } finally {
        await owner.query('DROP FUNCTION route_fault() CASCADE');
      }
      const r = await send();
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().idempotent).toBe(false);
      expect(await runs()).toEqual({ runs: 1, results: 1 });
    },
  );

  it('users share the study of public research data, but nothing of each other', async () => {
    const [a, b] = [(await send()).json(), await send({ as: bob })];
    expect(b.json()).toEqual({ ...a, idempotent: true }); // toEqual: no further field, so nothing of a user
    const { rows } = await owner.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name IN ('intel_event_study_runs', 'intel_event_study_results')
          AND column_name ~ 'user|account|email|portfolio|actor'`,
    );
    expect(rows).toEqual([]);
    const { rows: users } = await owner.query('SELECT id::text, email_normalized FROM users');
    expect(users.length).toBeGreaterThan(1);
    const { rows: runs_ } = await owner.query(
      'SELECT r::text AS run FROM intel_event_study_runs r',
    );
    for (const u of users)
      for (const secret of [u.id, u.email_normalized]) expect(runs_[0]!.run).not.toContain(secret);
    // Studies cannot be listed, and the application itself cannot alter or remove one.
    for (const url of [URL_, `${URL_}/${a.studyId}`])
      expect((await bob.get(url)).statusCode).toBe(404);
    await expect(t.db.query('DELETE FROM intel_event_study_runs')).rejects.toThrow(/permission/);
    await expect(
      t.db.query(`UPDATE intel_event_study_runs SET data_class = 'VENUE_API'`),
    ).rejects.toThrow(/permission/);
  });

  it('withdrawn data rights also close a study that exists, for every user', async () => {
    const first = (await send()).json();
    await marketPolicy('v2', 'UNKNOWN');
    for (const as of [alice, bob]) {
      const r = await send({ as });
      expectError(r, 403, 'DATA_RIGHTS_DENIED');
      expect(r.body).not.toContain(first.studyId);
    }
    await marketPolicy('v3', 'GRANTED');
    const again = (await send()).json(); // under the new permission it is a study of its own
    expect(again).toMatchObject({ idempotent: false, quality: first.quality });
    expect(again.studyId === first.studyId).toBe(false);
  });

  it('answers twelve requests a minute from one address, and then 429', async () => {
    const from = '10.9.9.9';
    for (let i = 0; i < 12; i += 1) expect((await send({ from })).statusCode).toBe(200);
    expectError(await send({ from }), 429, 'RATE_LIMITED', 'Too many requests');
    expect((await send({ from: '10.9.9.8' })).statusCode).toBe(200);
    expect(await runs()).toEqual({ runs: 1, results: 1 });
  });
});
