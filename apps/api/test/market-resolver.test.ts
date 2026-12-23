import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CompositeMarketDataProvider,
  createSyntheticMarketData,
  MarketNotFoundError,
  MockMarketDataProvider,
  ProviderUnavailableError,
  type MarketDataProvider,
} from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import { runWorkerOnce } from '../src/intel/jobs';
import { createIntelUniverse } from '../src/intel/universe';
import { appendResolutionEvent, resolveFromSyntheticProvider } from '../src/loop/resolution';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';
import {
  count,
  exitRequest,
  FIXED_NOW,
  makeApp,
  probabilityEntry,
  registeredClient,
  type Client,
  type TestContext,
} from './helpers';

/**
 * Automatic SYNTHETIC resolution of many markets, and the closing time of what it settles. The markets asked
 * here closed in the year 2000 and every run happens in that year, so nothing else in this database (shared
 * with paper-loop.test.ts) is ever eligible. Each test resolves what it created before it ends.
 */
const DB_URL = isolatedUrl(TEST_DATABASE_URL, 'loop');
const ADMIN_URL = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'loop');
const NOW_2000 = new Date('2000-06-01T00:00:00Z');
const TEMPLATE = 'mock-helix-launch-q2-2027';
const BATCH = 200;

let t: TestContext;
let admin: Db;
let forecastId: string;
let client: Client;

type Answer = 'YES' | 'NO_SUCH_OUTCOME' | 'VOID' | 'OPEN' | 'UNKNOWN' | 'DOWN' | 'SILENT';
let answers = new Map<string, Answer>();
let asked: string[] = [];
/** How often a market was asked again whose resolution is recorded: the check whether the source works. */
let controls = 0;
let recorded = new Set<string>();
/** What the source says about such a market. */
let known: Answer = 'VOID';
/** The state of the source as a whole. By default it works, whatever single markets do. */
let source: 'UP' | 'DOWN' | 'SILENT' = 'UP';
let onAsk: ((marketId: string) => void) | null = null;
const provider = {
  venue: 'mock',
  dataClass: 'SYNTHETIC',
  getResolution: async (marketId: string) => {
    const control = recorded.has(marketId) || asked.includes(marketId);
    if (control) controls += 1;
    else {
      asked.push(marketId);
      onAsk?.(marketId);
    }
    const a = source !== 'UP' ? source : control ? known : (answers.get(marketId) ?? 'OPEN');
    if (a === 'UNKNOWN') throw new MarketNotFoundError(marketId);
    if (a === 'DOWN') throw new ProviderUnavailableError('mock', new Error('refused'));
    if (a === 'SILENT') return new Promise(() => undefined);
    return {
      marketId,
      status: a === 'OPEN' ? 'CLOSED' : a === 'VOID' ? 'VOIDED' : 'RESOLVED',
      resolvedOutcomeId: a === 'YES' ? 'yes' : a === 'NO_SUCH_OUTCOME' ? 'perhaps' : null,
      resolutionSource: 'Fictional source',
      rulesHash: 'x',
    };
  },
} as unknown as MarketDataProvider;

beforeAll(async () => {
  t = await makeApp({
    env: { DATABASE_URL: DB_URL, INTEL_UNIVERSE: 'medium', INTEL_PIPELINE_MODE: 'off' },
  });
  admin = createPool(testConfig({ DATABASE_URL: ADMIN_URL }));
  client = (await registeredClient(t.app)).client;
  const f = await client.post('/forecasts', {
    idempotencyKey: randomUUID(),
    marketId: TEMPLATE,
    outcomeId: 'yes',
    probabilityYes: '0.5',
  });
  expect(f.statusCode).toBe(201);
  forecastId = f.json().forecast.id;
  // The venue has resolved a market before.
  await markets(1, '1999-01-01T00:00:00Z', 'YES');
  expect(await run()).toEqual({ checked: 1, recorded: 1 });
});
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

const run = async (limit?: number, db: Db = t.db, timeoutMs = 1_000, maxMs?: number) => {
  recorded = new Set(await resolved());
  asked = [];
  controls = 0;
  return resolveFromSyntheticProvider(db, provider, timeoutMs, NOW_2000, limit, maxMs);
};
/** Closed SYNTHETIC markets, each with a forecast, closing one second after another from `firstClose`. */
async function markets(
  n: number,
  firstClose: string,
  answer: Answer = 'OPEN',
  venue = 'mock',
): Promise<string[]> {
  const tag = randomUUID().slice(0, 8);
  const ids = Array.from({ length: n }, (_, i) => `r-${tag}-${String(i).padStart(4, '0')}`);
  await admin.query(
    `INSERT INTO markets SELECT r.* FROM markets m, unnest($2::text[]) WITH ORDINALITY AS u(id, i),
       LATERAL jsonb_populate_record(m, jsonb_build_object('market_id', u.id, 'venue_market_id', u.id,
         'venue_id', $4::text, 'close_time', $3::timestamptz + u.i * interval '1 second')) r
      WHERE m.market_id = $1`,
    [TEMPLATE, ids, firstClose, venue],
  );
  await admin.query(
    `INSERT INTO user_forecasts SELECT r.* FROM user_forecasts f, unnest($2::text[]) AS u(id),
       LATERAL jsonb_populate_record(f, jsonb_build_object('id', gen_random_uuid(),
         'idempotency_key', gen_random_uuid(), 'market_id', u.id)) r
      WHERE f.id = $1`,
    [forecastId, ids],
  );
  for (const id of ids) answers.set(id, answer);
  return ids;
}
const resolved = async (ids: string[] | null = null) =>
  (
    await t.db.query<{ market_id: string }>(
      `SELECT market_id FROM market_resolution_events WHERE $1::text[] IS NULL OR market_id = ANY ($1) ORDER BY market_id`,
      [ids],
    )
  ).rows.map((r) => r.market_id);
/** Exactly one event, one settlement job and one audit entry for each market. */
const expectOnce = async (ids: string[]) => {
  const { rows } = await admin.query(
    `SELECT m.id,
       (SELECT count(*)::int FROM market_resolution_events e WHERE e.market_id = m.id) AS events,
       (SELECT count(*)::int FROM jobs j WHERE j.kind = 'SETTLE_MARKET' AND j.payload->>'marketId' = m.id) AS jobs,
       (SELECT count(*)::int FROM audit_events a WHERE a.action = 'market.resolution_recorded'
          AND a.metadata->>'marketId' = m.id) AS audits
       FROM unnest($1::text[]) AS m(id)`,
    [ids],
  );
  expect(rows).toEqual(ids.map((id) => ({ id, events: 1, jobs: 1, audits: 1 })));
};
const checkpoint = async (venue = 'mock') =>
  (
    await t.db.query(
      `SELECT state, completed, failed, details FROM pipeline_checkpoints WHERE name = $1`,
      [`resolve-markets:${venue}`],
    )
  ).rows[0];

afterEach(async () => {
  source = 'UP';
  known = 'VOID';
  onAsk = null;
  for (const id of answers.keys()) answers.set(id, 'VOID');
  for (let i = 0; i < 20 && (await run()).checked > 0; i += 1);
  expect((await run()).checked).toBe(0);
  answers = new Map();
  // Each test starts with the oldest market.
  await admin.query(
    `UPDATE pipeline_checkpoints SET cursor = NULL WHERE name LIKE 'resolve-markets:%'`,
  );
  for (let i = 0; i < 50; i += 1) {
    const r = await runWorkerOnce(t.db, t.app.intel.handlers, NOW_2000, {
      limit: 50,
      kinds: ['SETTLE_MARKET'],
      clock: () => NOW_2000,
    });
    if (r.claimed === 0) break;
  }
});

describe('one market without a usable answer does not stop the others', () => {
  it('a mixed batch: every market that has an answer is resolved, every other one is named', async () => {
    const ids = await markets(8, '2000-01-01T00:00:00Z');
    const kinds: Answer[] = [
      'UNKNOWN',
      'YES',
      'NO_SUCH_OUTCOME',
      'DOWN',
      'VOID',
      'OPEN',
      'SILENT',
      'YES',
    ];
    kinds.forEach((a, i) => answers.set(ids[i]!, a));
    const r = await run(undefined, t.db, 50);
    expect(asked).toEqual(ids); // oldest first, each once
    expect(controls).toBe(2); // once for DOWN and once for SILENT, not for the ones that were answered
    expect(r).toEqual({
      checked: 8,
      recorded: 3,
      unanswered: [
        { marketId: ids[0], reason: 'NOT_FOUND' },
        { marketId: ids[2], reason: 'INVALID_ANSWER' },
        { marketId: ids[3], reason: 'UNAVAILABLE' },
        { marketId: ids[6], reason: 'UNAVAILABLE' },
      ],
    });
    const done = [ids[1]!, ids[4]!, ids[7]!];
    expect(await resolved(ids)).toEqual(done);
    await expectOnce(done);
    // Operators see it: the checkpoint is part of the operations page.
    expect(await checkpoint()).toMatchObject({
      state: 'COMPLETED',
      completed: 4,
      failed: 4,
      details: { recorded: 3 },
    });
    // Run again and again: only what is left is asked, and nothing is recorded twice.
    for (let i = 0; i < 3; i += 1) {
      expect(await run(undefined, t.db, 50)).toMatchObject({ checked: 5, recorded: 0 });
      expect([...asked].sort()).toEqual(ids.filter((id) => !done.includes(id)));
    }
    await expectOnce(done);
    // Once the source knows them, the ones left out are resolved like any other.
    for (const id of ids) answers.set(id, 'YES');
    expect(await run()).toEqual({ checked: 5, recorded: 5 });
    await expectOnce(ids);
  });

  it('with the real synthetic adapter, as a job of the queue: an unknown market first, then a resolved one', async () => {
    const [unknown] = await markets(1, '2000-01-01T00:00:00Z');
    const seed = createIntelUniverse('medium').seeds.mock[0]!;
    const [known] = await markets(1, '2000-01-02T00:00:00Z');
    const w = await makeApp({
      env: { DATABASE_URL: DB_URL, INTEL_PIPELINE_MODE: 'off' },
      now: () => NOW_2000,
      provider: createSyntheticMarketData({
        now: () => NOW_2000,
        universeSeeds: {
          mock: [
            {
              ...seed,
              id: known!,
              status: 'RESOLVED',
              resolvedOutcome: 'yes',
            },
          ],
          mock_alt: [],
        },
      }),
    });
    try {
      const key = `resolve-test:${randomUUID()}`;
      await admin.query(
        `INSERT INTO jobs (kind, payload, dedupe_key, run_after) VALUES ('RESOLVE_MARKETS', '{}', $1, $2)`,
        [key, NOW_2000],
      );
      await runWorkerOnce(w.db, w.app.intel.handlers, NOW_2000, {
        kinds: ['RESOLVE_MARKETS'],
        clock: () => NOW_2000,
      });
      const { rows } = await admin.query(
        `SELECT status, attempts FROM jobs WHERE dedupe_key = $1`,
        [key],
      );
      expect(rows).toEqual([{ status: 'SUCCEEDED', attempts: 1 }]);
      expect(await resolved([unknown!, known!])).toEqual([known]);
    } finally {
      await w.close();
    }
  });

  it('markets that the source does not know are no outage, however many there are', async () => {
    const ids = await markets(6, '2000-01-01T00:00:00Z', 'UNKNOWN');
    expect(await run()).toEqual({
      checked: 6,
      recorded: 0,
      unanswered: ids.map((marketId) => ({ marketId, reason: 'NOT_FOUND' })),
    });
    expect(await checkpoint()).toMatchObject({ state: 'COMPLETED', completed: 0, failed: 6 });
  });

  it.each(['DOWN', 'SILENT'] as const)(
    'markets in a row without an answer (%s) are no outage while the source works, however many',
    async (how) => {
      const ids = await markets(12, '2000-01-01T00:00:00Z', how);
      answers.set(ids[11]!, 'YES');
      expect(await run(undefined, t.db, 30)).toEqual({
        checked: 12,
        recorded: 1,
        unanswered: ids.slice(0, 11).map((marketId) => ({ marketId, reason: 'UNAVAILABLE' })),
      });
      expect(asked).toEqual(ids);
      expect(await checkpoint()).toMatchObject({ state: 'COMPLETED', completed: 1, failed: 11 });
      await expectOnce([ids[11]!]);
    },
  );

  it('one silent market left over does not fail every run, and is resolved when it answers again', async () => {
    const [id] = await markets(1, '2000-01-01T00:00:00Z', 'DOWN');
    for (let i = 0; i < 4; i += 1) {
      expect(await run()).toEqual({
        checked: 1,
        recorded: 0,
        unanswered: [{ marketId: id, reason: 'UNAVAILABLE' }],
      });
      expect(controls).toBe(1);
      // Not hidden either: it is a failure on the operations page in every run.
      expect(await checkpoint()).toMatchObject({ state: 'COMPLETED', completed: 0, failed: 1 });
    }
    answers.set(id!, 'YES');
    expect(await run()).toEqual({ checked: 1, recorded: 1 });
    expect(controls).toBe(0);
    await expectOnce([id!]);
  });

  it.each(['DOWN', 'SILENT'] as const)(
    'an outage (%s) stops the run at the first market and fails it, also with one market to ask',
    async (how) => {
      const ids = await markets(3, '2000-01-01T00:00:00Z', 'YES');
      source = how;
      // Each attempt costs one market and one control question, not a timeout for every market …
      for (const id of ids) {
        await expect(run(undefined, t.db, 30)).rejects.toBeInstanceOf(ProviderUnavailableError);
        expect([asked, controls]).toEqual([[id], 1]);
        expect(await checkpoint()).toMatchObject({ state: 'FAILED', completed: 0, failed: 1 });
      }
      expect(await resolved(ids)).toEqual([]);
      // … and once the source is back, the next run resolves all of them.
      source = 'UP';
      expect(await run()).toEqual({ checked: 3, recorded: 3 });
      await expectOnce(ids);
      const [single] = await markets(1, '2000-01-01T00:00:00Z', 'YES');
      source = how;
      await expect(run(undefined, t.db, 30)).rejects.toBeInstanceOf(ProviderUnavailableError);
      expect(await checkpoint()).toMatchObject({ state: 'FAILED' });
      source = 'UP';
      expect(await run()).toEqual({ checked: 1, recorded: 1 });
      await expectOnce([single!]);
    },
  );

  it('an outage in the middle of a mixed batch: what was resolved stays, the retry goes on behind it', async () => {
    const ids = await markets(8, '2000-01-01T00:00:00Z', 'YES');
    answers.set(ids[0]!, 'DOWN');
    answers.set(ids[2]!, 'UNKNOWN');
    onAsk = (id) => {
      if (id === ids[4]) source = 'DOWN';
    };
    await expect(run()).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(asked).toEqual(ids.slice(0, 5));
    expect(await resolved(ids)).toEqual([ids[1], ids[3]]);
    expect(await checkpoint()).toMatchObject({
      state: 'FAILED',
      completed: 2,
      failed: 3,
      details: { recorded: 2 },
    });
    onAsk = null;
    source = 'UP';
    // Behind the market at which it stopped, then round to the ones left out before.
    expect(await run()).toMatchObject({ checked: 6, recorded: 4 });
    expect(asked).toEqual([ids[5], ids[6], ids[7], ids[0], ids[2], ids[4]]);
    for (const id of [ids[0]!, ids[2]!]) answers.set(id, 'YES');
    expect(await run()).toEqual({ checked: 2, recorded: 2 });
    await expectOnce(ids);
  });

  it('a market that brings the source down each time does not keep the others from being resolved', async () => {
    const ids = await markets(4, '2000-01-01T00:00:00Z', 'YES');
    onAsk = (id) => {
      source = id === ids[0] ? 'DOWN' : 'UP';
    };
    await expect(run()).rejects.toBeInstanceOf(ProviderUnavailableError);
    await expect(run()).rejects.toBeInstanceOf(ProviderUnavailableError); // round to the first again
    expect(asked).toEqual([ids[1], ids[2], ids[3], ids[0]]);
    await expectOnce(ids.slice(1));
  });

  it.each(['DOWN', 'SILENT', 'UNKNOWN', 'OPEN'] as const)(
    'a source that no longer gives a result it has given before (%s) is in trouble, not the market',
    async (how) => {
      const ids = await markets(3, '2000-01-01T00:00:00Z', 'YES');
      answers.set(ids[0]!, 'DOWN');
      known = how;
      await expect(run(undefined, t.db, 200)).rejects.toBeInstanceOf(ProviderUnavailableError);
      expect([asked, controls]).toEqual([[ids[0]], 1]);
      expect(await checkpoint()).toMatchObject({ state: 'FAILED', completed: 0, failed: 1 });
      // Nothing is lost by that: the retry starts behind it.
      known = 'VOID';
      expect(await run()).toMatchObject({ checked: 3, recorded: 2 });
      await expectOnce(ids.slice(1));
    },
  );

  it('only a result that came from the source itself shows that it works, not one an operator recorded', async () => {
    const [byOperator, silent] = await markets(2, '2000-01-01T00:00:00Z', 'DOWN');
    await appendResolutionEvent(
      t.db,
      {
        marketId: byOperator!,
        status: 'VOID',
        source: 'SYNTHETIC_FIXTURE',
        evidenceRef: 'operator',
        supersedesEventId: null,
        dedupeKey: `test:${randomUUID()}`,
        recordedBy: 'test',
        resolvedAt: NOW_2000,
      },
      NOW_2000,
    );
    const calls: string[] = [];
    const tracked = {
      ...provider,
      // The source never had a result for the market of the operator.
      getResolution: (id: string) => {
        calls.push(id);
        return id === byOperator
          ? Promise.reject(new ProviderUnavailableError('mock'))
          : provider.getResolution(id);
      },
    } as unknown as MarketDataProvider;
    await run(0);
    expect(await resolveFromSyntheticProvider(t.db, tracked, 1_000, NOW_2000)).toEqual({
      checked: 1,
      recorded: 0,
      unanswered: [{ marketId: silent, reason: 'UNAVAILABLE' }],
    });
    expect(calls).toHaveLength(2);
    expect(calls).not.toContain(byOperator);
  });

  it.each([
    ['nothing', () => null],
    ['a status that does not exist', (id: string) => ({ marketId: id, status: 'MAINTENANCE' })],
    ['a winner without a name', (id: string) => ({ marketId: id, status: 'RESOLVED' })],
    [
      'another market',
      () => ({ marketId: 'another', status: 'RESOLVED', resolvedOutcomeId: 'yes' }),
    ],
  ] as const)('an answer without use (%s) is never recorded', async (_name, answer) => {
    const ids = await markets(3, '2000-01-01T00:00:00Z', 'YES');
    let everywhere = false;
    const odd = {
      ...provider,
      getResolution: async (id: string) =>
        everywhere || id === ids[0] ? answer(id) : provider.getResolution(id),
    } as unknown as MarketDataProvider;
    // From one market: it is named, the others go on.
    expect(await resolveFromSyntheticProvider(t.db, odd, 1_000, NOW_2000, 2)).toEqual({
      checked: 2,
      recorded: 1,
      unanswered: [{ marketId: ids[0], reason: 'INVALID_ANSWER' }],
    });
    // From all: the source is in trouble, although it answers.
    everywhere = true;
    await expect(resolveFromSyntheticProvider(t.db, odd, 1_000, NOW_2000)).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
    expect(await resolved(ids)).toEqual([ids[1]]);
  });

  describe('through the router of the application, only the last step to the venue replaced', () => {
    /** A venue of the application whose server, for the given markets, does what `reply` says. */
    class Venue extends MockMarketDataProvider {
      readonly calls: string[] = [];
      constructor(
        venue: 'mock' | 'mock_alt',
        private readonly ids: readonly string[],
        public reply: (id: string) => Promise<Answer>,
      ) {
        super({ venue });
      }
      override owns(id: string) {
        return this.ids.includes(id);
      }
      override async getResolution(id: string) {
        this.calls.push(id);
        const a = await this.reply(id);
        return {
          marketId: id,
          status: a === 'YES' ? ('RESOLVED' as const) : ('CLOSED' as const),
          resolvedOutcomeId: a === 'YES' ? 'yes' : null,
          resolutionSource: 'Fictional source',
          rulesHash: 'x',
        };
      }
    }
    const refuse = (why: string) => async (): Promise<Answer> => {
      throw new ProviderUnavailableError('mock', new Error(why));
    };
    const ask = (...venues: Venue[]) =>
      resolveFromSyntheticProvider(t.db, new CompositeMarketDataProvider(venues), 200, NOW_2000);

    it.each([
      ['connection refused', refuse('ECONNREFUSED')],
      ['HTTP 401', refuse('HTTP 401')],
      ['HTTP 403', refuse('HTTP 403')],
      ['HTTP 429', refuse('HTTP 429')],
      ['HTTP 503, maintenance', refuse('HTTP 503')],
      ['no answer at all', () => new Promise<Answer>(() => undefined)],
    ] as const)('a venue that is down (%s) is noticed, and recovers', async (_name, reply) => {
      const ids = await markets(4, '2000-01-01T00:00:00Z', 'YES');
      const [before] = ids;
      const venue = new Venue('mock', ids, async (id) => (id === before ? 'YES' : 'OPEN'));
      expect(await ask(venue)).toEqual({ checked: 4, recorded: 1 });
      venue.calls.length = 0;
      venue.reply = reply;
      await expect(ask(venue)).rejects.toBeInstanceOf(ProviderUnavailableError);
      // The second question really reaches the venue, and is about a market it has.
      expect(venue.calls).toEqual([ids[1], before]);
      expect(await checkpoint()).toMatchObject({ state: 'FAILED', completed: 0, failed: 1 });
      venue.reply = async () => 'YES';
      expect(await ask(venue)).toEqual({ checked: 3, recorded: 3 });
      await expectOnce(ids);
    });

    it('a venue that is down holds back no market of another one, however many older ones it has', async () => {
      const down = await markets(BATCH + 5, '2000-01-01T00:00:00Z', 'OPEN', 'mock_alt');
      const up = await markets(3, '2000-02-01T00:00:00Z');
      const alt = new Venue('mock_alt', down, refuse('HTTP 503'));
      const mock = new Venue('mock', up, async () => 'YES');
      // This venue has never resolved anything: whether it works is not known, and that is not called a success.
      await expect(ask(alt, mock)).rejects.toBeInstanceOf(ProviderUnavailableError);
      await expectOnce(up);
      expect(alt.calls).toEqual([down[0]]);
      expect(await checkpoint('mock')).toMatchObject({ state: 'COMPLETED', completed: 3 });
      expect(await checkpoint('mock_alt')).toMatchObject({ state: 'FAILED', failed: 1 });
      // One of its markets stays broken: the next run starts behind it, and from then on it is an isolated one.
      alt.reply = async (id) => (id === down[0] ? refuse('HTTP 500')() : 'YES');
      expect(await ask(alt, mock)).toEqual({ checked: BATCH, recorded: BATCH });
      expect(await ask(alt, mock)).toEqual({
        checked: 5,
        recorded: 4,
        unanswered: [{ marketId: down[0], reason: 'UNAVAILABLE' }],
      });
      await expectOnce(down.slice(1));
    });
  });

  it('runs cut off at any point: no market is lost, starved or recorded twice', async () => {
    const ids = await markets(30, '2000-01-01T00:00:00Z');
    let seed = 7;
    const chance = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    for (const id of ids)
      answers.set(id, chance() < 0.3 ? 'DOWN' : chance() < 0.5 ? 'YES' : 'OPEN');
    const order: string[] = [];
    let cut = 0;
    for (let i = 0; i < 60; i += 1) {
      // The connection is lost for good after some statements, as if the worker had died there.
      let left = i % 3 === 2 ? Infinity : Math.floor(chance() * 40);
      const dying = new Proxy(t.db, {
        get(target, key) {
          const v = Reflect.get(target, key) as unknown;
          if (key !== 'query' && key !== 'connect')
            return typeof v === 'function' ? v.bind(target) : v;
          return async (...args: unknown[]) => {
            if ((left -= 1) < 0) throw Object.assign(new Error('gone'), { code: '08006' });
            return (v as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      }) as Db;
      await run(5, dying).catch(() => (cut += 1));
      order.push(...asked);
    }
    expect(cut).toBeGreaterThan(10);
    const yes = ids.filter((id) => answers.get(id) === 'YES');
    await expectOnce(yes);
    // Strictly in turn: after a market comes the same one, if the run was cut off before it was noted, or the
    // next one that is not resolved yet. Nothing is ever passed over, wherever the runs were cut off.
    const passedOver = order.slice(1).flatMap((id, i) => {
      const between: string[] = [];
      if (id !== order[i])
        for (let k = ids.indexOf(order[i]!) + 1; ids[k % ids.length] !== id; k += 1)
          between.push(ids[k % ids.length]!);
      return between.filter((x) => answers.get(x) !== 'YES' || order.indexOf(x) > i);
    });
    expect(passedOver).toEqual([]);
    // The 20 runs that were not cut off ask 5 each: three full rounds and more.
    for (const id of ids.filter((x) => answers.get(x) !== 'YES'))
      expect(order.filter((x) => x === id).length).toBeGreaterThanOrEqual(3);
  });

  it('nothing to ask: the source is not contacted, even in an outage, and the position is kept', async () => {
    source = 'DOWN';
    for (let i = 0; i < 3; i += 1) {
      expect(await run()).toEqual({ checked: 0, recorded: 0 });
      expect([asked, controls]).toEqual([[], 0]);
      expect(await checkpoint()).toMatchObject({ state: 'COMPLETED', completed: 0, failed: 0 });
    }
    source = 'UP';
    const ids = await markets(3, '2000-01-01T00:00:00Z');
    await run(1);
    for (const id of ids) answers.set(id, 'VOID');
    await run(2); // the other two
    await run(); // the first one
    expect(await run()).toEqual({ checked: 0, recorded: 0 });
    // A market that closes earlier than the last one asked is found by going round.
    const [early] = await markets(1, '1999-01-01T00:00:00Z', 'YES');
    expect(await run()).toEqual({ checked: 1, recorded: 1 });
    await expectOnce([early!]);
  });

  it('a run ends when its time is over, without a failure, and the next one goes on from there', async () => {
    const ids = await markets(6, '2000-01-01T00:00:00Z', 'SILENT');
    answers.set(ids[5]!, 'YES');
    const seen: string[] = [];
    let runs = 0;
    for (; seen.length < 6; runs += 1) {
      const r = await run(undefined, t.db, 40, 50); // time for one silent market, then it is over
      expect(r.checked).toBeLessThan(6);
      expect(await checkpoint()).toMatchObject({ state: 'COMPLETED' });
      seen.push(...asked);
    }
    expect(runs).toBeGreaterThan(1);
    expect(seen.slice(0, 6)).toEqual(ids);
    await expectOnce([ids[5]!]);
  });

  it('as a job of the queue: an outage is retried, single silent markets are not', async () => {
    const [silent] = await markets(1, '2000-01-01T00:00:00Z', 'DOWN');
    const w = await makeApp({
      env: { DATABASE_URL: DB_URL, INTEL_PIPELINE_MODE: 'off' },
      now: () => NOW_2000,
      provider,
    });
    const job = async () => {
      const key = `resolve-test:${randomUUID()}`;
      await admin.query(
        `INSERT INTO jobs (kind, payload, dedupe_key, run_after) VALUES ('RESOLVE_MARKETS', '{}', $1, $2)`,
        [key, NOW_2000],
      );
      await runWorkerOnce(w.db, w.app.intel.handlers, NOW_2000, {
        kinds: ['RESOLVE_MARKETS'],
        clock: () => NOW_2000,
      });
      const { rows } = await admin.query(
        `UPDATE jobs SET max_attempts = attempts WHERE dedupe_key = $1
         RETURNING status, attempts, last_error_category AS error`,
        [key],
      );
      return rows[0];
    };
    try {
      expect(await job()).toEqual({ status: 'SUCCEEDED', attempts: 1, error: null });
      source = 'DOWN';
      expect(await job()).toEqual({
        status: 'QUEUED',
        attempts: 1,
        error: 'PROVIDER_UNAVAILABLE',
      });
      expect(await resolved([silent!])).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it('an error of the database fails the run and is repeated behind that market; nothing is half written', async () => {
    const ids = await markets(3, '2000-01-01T00:00:00Z', 'YES');
    const failing = new Proxy(t.db, {
      get(target, key) {
        if (key !== 'connect') {
          const v = Reflect.get(target, key) as unknown;
          return typeof v === 'function' ? v.bind(target) : v;
        }
        return async () => {
          throw Object.assign(new Error('connection lost'), { code: '08006' });
        };
      },
    }) as Db;
    await expect(run(undefined, failing)).rejects.toThrow('connection lost');
    expect(await resolved(ids)).toEqual([]);
    expect(await run()).toEqual({ checked: 3, recorded: 3 });
    expect(asked).toEqual([ids[1], ids[2], ids[0]]);
    await expectOnce(ids);
  });
});

describe('more eligible markets than one run asks', () => {
  it('a full batch of older markets that stay unresolved does not hold back a newer one', async () => {
    const old = await markets(BATCH, '2000-01-01T00:00:00Z');
    const [newer] = await markets(1, '2000-02-01T00:00:00Z', 'YES');
    expect(await run()).toEqual({ checked: BATCH, recorded: 0 });
    expect(asked).toEqual(old);
    expect(await run()).toEqual({ checked: BATCH, recorded: 1 });
    expect(asked[0]).toBe(newer);
    await expectOnce([newer!]);
  });

  it('pages: each market is asked equally often, whatever stays unresolved, and new ones get their turn', async () => {
    const ids = await markets(7, '2000-01-01T00:00:00Z');
    const seen: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      expect((await run(3)).checked).toBe(3);
      expect(new Set(asked).size).toBe(3); // going round never asks one market twice in a run
      seen.push(...asked);
    }
    // 7 runs × 3 = 3 full rounds, each in the same order, without a gap or a repetition.
    expect(seen).toEqual([...ids, ...ids, ...ids]);
    // One that closes between them and one that closes last are both asked within one round.
    const [middle] = await markets(1, '2000-01-01T00:00:03.500Z', 'YES');
    const [last] = await markets(1, '2000-03-01T00:00:00Z', 'YES');
    for (let i = 0; i < 3; i += 1) await run(3);
    await expectOnce([middle!, last!]);
  });

  it('markets that close at the same moment are paged by their id, none is skipped', async () => {
    const at = '2000-01-01T00:00:00.123456Z';
    const ids = (await markets(5, at)).sort();
    await admin.query(`UPDATE markets SET close_time = $2 WHERE market_id = ANY ($1)`, [ids, at]);
    const seen: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      await run(2);
      seen.push(...asked);
    }
    expect(seen).toEqual([...ids, ...ids]);
  });

  it('two runs at the same time record each resolution once', async () => {
    const ids = await markets(6, '2000-01-01T00:00:00Z', 'YES');
    const both = await Promise.all([run(4), run(4), run(4)]);
    expect(both.every((r) => r.unanswered === undefined)).toBe(true);
    await run(4);
    await expectOnce(ids);
  });
});

describe('the closing time of a trade that a market resolution settled', () => {
  const usable = createIntelUniverse('medium')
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
    .map((m) => m.id); // paper-loop.test.ts takes them from the other end
  const resolve = async (
    marketId: string,
    status: 'RESOLVED' | 'VOID' | 'DISPUTED',
    outcomeId: string | null,
    supersedesEventId: string | null = null,
  ) => {
    const { event } = await appendResolutionEvent(
      t.db,
      {
        marketId,
        status,
        outcomeId,
        source: 'SYNTHETIC_FIXTURE',
        evidenceRef: 'closing-time test',
        supersedesEventId,
        dedupeKey: `test:${randomUUID()}`,
        recordedBy: 'test',
        resolvedAt: FIXED_NOW,
      },
      FIXED_NOW,
    );
    await runWorkerOnce(t.db, t.app.intel.handlers, FIXED_NOW, {
      kinds: ['SETTLE_MARKET'],
      clock: () => FIXED_NOW,
    });
    return event.event_id;
  };
  const open = async () => {
    const marketId = usable.pop()!;
    const { client: c } = await registeredClient(t.app);
    const e = await c.post(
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
    return { c, marketId, reportId: e.json().reportId as string };
  };
  /** The status and closing time everywhere a user can read them. */
  const read = async (c: Client, reportId: string) => {
    const detail = (await c.get(`/reports/${reportId}`)).json();
    const list = (await c.get('/reports')).json();
    const item = (list.items ?? list.reports).find(
      (r: { reportId: string }) => r.reportId === reportId,
    );
    const [head, ...lines] = (await c.get('/reports/export.csv')).body.trim().split('\r\n');
    const col = (line: string, name: string) => line.split(',')[head!.split(',').indexOf(name)]!;
    const line = lines.find((l) => l.includes(reportId))!;
    const { rows } = await admin.query<{ closed_at: Date | null }>(
      `SELECT closed_at FROM positions WHERE report_id = $1`,
      [reportId],
    );
    const position = rows[0]!.closed_at?.toISOString() ?? null;
    expect(detail.report.closedAt).toBe(position);
    expect(item.closedAt).toBe(position);
    expect(col(line, 'closed_at')).toBe(position ?? '');
    expect([item.status, col(line, 'status')]).toEqual([
      detail.report.status,
      detail.report.status,
    ]);
    expect(detail.integrity.status).toBe('VERIFIED');
    return { status: detail.report.status as string, closedAt: position };
  };

  it.each([
    ['RESOLVED', 'yes'],
    ['RESOLVED', 'no'],
    ['VOID', null],
  ] as const)('%s %s: report, list, CSV and position agree', async (status, outcome) => {
    const { c, marketId, reportId } = await open();
    expect(await read(c, reportId)).toEqual({ status: 'OPEN', closedAt: null });
    await resolve(marketId, status, outcome);
    const after = await read(c, reportId);
    expect(after.status).toBe('SETTLED');
    expect(after.closedAt).not.toBeNull();
  });

  it('a dispute leaves it open; the settlement after it closes it; repeats and corrections keep that time', async () => {
    const { c, marketId, reportId } = await open();
    const x = await c.post(`/paper/reports/${reportId}/exit`, exitRequest({ quantity: '4' }));
    expect(x.json()).toMatchObject({ reportStatus: 'OPEN' });
    const e1 = await resolve(marketId, 'DISPUTED', null);
    expect(await read(c, reportId)).toEqual({ status: 'RESOLUTION_REVIEW', closedAt: null });
    const e2 = await resolve(marketId, 'RESOLVED', 'yes', e1);
    const settled = await read(c, reportId);
    expect(settled.status).toBe('SETTLED');
    expect(settled.closedAt).not.toBeNull();
    await admin.query(
      `UPDATE jobs SET status = 'QUEUED', attempts = 0, lease_token = NULL WHERE dedupe_key = $1`,
      [`settle-market:${e2}`],
    );
    await runWorkerOnce(t.db, t.app.intel.handlers, FIXED_NOW, {
      kinds: ['SETTLE_MARKET'],
      clock: () => FIXED_NOW,
    });
    expect(await read(c, reportId)).toEqual(settled);
    await resolve(marketId, 'RESOLVED', 'no', e2);
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM market_settlements WHERE report_id = $1 AND kind = 'CORRECTION'`,
        [reportId],
      ),
    ).toBe(1);
    expect(await read(c, reportId)).toEqual(settled);
  });
});
