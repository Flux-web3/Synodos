import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createSyntheticMarketData,
  MarketNotFoundError,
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
const provider = {
  venue: 'mock',
  dataClass: 'SYNTHETIC',
  getResolution: async (marketId: string) => {
    asked.push(marketId);
    const a = answers.get(marketId) ?? 'OPEN';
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
});
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

const run = (limit?: number, db: Db = t.db, timeoutMs = 1_000) => {
  asked = [];
  return resolveFromSyntheticProvider(db, provider, timeoutMs, NOW_2000, limit);
};
/** Closed SYNTHETIC markets, each with a forecast, closing one second after another from `firstClose`. */
async function markets(n: number, firstClose: string, answer: Answer = 'OPEN'): Promise<string[]> {
  const tag = randomUUID().slice(0, 8);
  const ids = Array.from({ length: n }, (_, i) => `r-${tag}-${String(i).padStart(4, '0')}`);
  await admin.query(
    `INSERT INTO markets SELECT r.* FROM markets m, unnest($2::text[]) WITH ORDINALITY AS u(id, i),
       LATERAL jsonb_populate_record(m, jsonb_build_object('market_id', u.id, 'venue_market_id', u.id,
         'close_time', $3::timestamptz + u.i * interval '1 second')) r
      WHERE m.market_id = $1`,
    [TEMPLATE, ids, firstClose],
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
const resolved = async (ids: string[]) =>
  (
    await t.db.query<{ market_id: string }>(
      `SELECT market_id FROM market_resolution_events WHERE market_id = ANY ($1) ORDER BY market_id`,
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
const checkpoint = async () =>
  (
    await t.db.query(
      `SELECT state, completed, failed, details FROM pipeline_checkpoints WHERE name = 'resolve-markets'`,
    )
  ).rows[0];

afterEach(async () => {
  for (const id of answers.keys()) answers.set(id, 'VOID');
  for (let i = 0; i < 20 && (await run()).checked > 0; i += 1);
  expect((await run()).checked).toBe(0);
  answers = new Map();
  // Each test starts with the oldest market.
  await admin.query(`UPDATE pipeline_checkpoints SET cursor = NULL WHERE name = 'resolve-markets'`);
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

  it('an outage is not hidden: the run fails, and the retries go on behind it instead of starting over', async () => {
    const ids = await markets(7, '2000-01-01T00:00:00Z', 'DOWN');
    answers.set(ids[6]!, 'YES');
    await expect(run()).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(asked).toEqual(ids.slice(0, 5)); // five in a row: no point in asking all others now
    expect(await checkpoint()).toMatchObject({ state: 'FAILED', failed: 5 });
    // The retry of the job reaches the market behind them, although the source is still down for the others.
    await expect(run()).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(asked).toEqual([...ids.slice(5), ...ids.slice(0, 5)]);
    await expectOnce([ids[6]!]);
    // A single market whose source is down is an outage too, not a successful run without news.
    for (const id of ids.slice(1, 6)) answers.set(id, 'YES');
    await run();
    expect(await resolved(ids)).toEqual(ids.slice(1));
    await expect(run()).rejects.toBeInstanceOf(ProviderUnavailableError);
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
