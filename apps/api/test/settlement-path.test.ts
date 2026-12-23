import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dec } from '@synodos/domain';
import { createSyntheticMarketData } from '@synodos/venues';
import { createPool, type Db } from '../src/db/pool';
import type { JobContext, JobRow } from '../src/intel/jobs';
import { settlePropositions } from '../src/intel/settlement';
import { createIntelUniverse } from '../src/intel/universe';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  FIXED_NOW,
  count,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

/**
 * Settlement by proposition (the older path): what it does when a position changes while it waits, when a
 * market does not state its payout, and when one of several propositions cannot be settled.
 */
const URL_ = isolatedUrl(TEST_DATABASE_URL, 'settlement');
const AT = new Date('2027-03-31T16:06:00Z');
const now = new Date(FIXED_NOW);
let t: TestContext;
let admin: Db;
/** Two propositions that are due at AT, each with a market a paper entry can use. */
let first: { market_id: string; proposition_id: string };
let second: typeof first;

const provider = createSyntheticMarketData({
  now: () => now,
  universeSeeds: createIntelUniverse(testConfig().INTEL_UNIVERSE).seeds,
});

beforeAll(async () => {
  t = await makeApp({ now: () => now, provider, env: { DATABASE_URL: URL_ } });
  admin = createPool(
    testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'settlement') }),
  );
  await t.app.intel.runNow();
  const { rows } = await t.db.query<typeof first>(
    `SELECT DISTINCT ON (l.proposition_id) l.market_id, l.proposition_id FROM venue_listings l
       JOIN propositions p USING (proposition_id)
      WHERE p.mode = 'LIVE_SYNTHETIC' AND p.kind = 'THRESHOLD' AND l.venue_id = 'mock'
        AND p.observe_at <= $1 AND p.observe_at > $2
      ORDER BY l.proposition_id, l.market_id`,
    [AT.toISOString(), now.toISOString()],
  );
  expect(rows.length).toBeGreaterThanOrEqual(2);
  [first, second] = rows as [typeof first, typeof first];
});
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

const open = async (marketId: string) => {
  const { client } = await registeredClient(t.app);
  const { asks } = await provider.getOrderBook(marketId, 'yes');
  const ask = asks[0]!.price;
  const value = dec(ask).plus('0.1').toFixed();
  const r = await client.post(
    '/paper/entries',
    probabilityEntry({
      marketId,
      quantity: '10',
      limitPrice: ask,
      idempotencyKey: randomUUID(),
      probability: {
        value,
        source: 'USER_ESTIMATE',
        uncertaintyLow: dec(value).minus('0.05').toFixed(),
        uncertaintyHigh: dec(value).plus('0.05').toFixed(),
      },
    }),
  );
  expect(r.statusCode, r.body).toBe(201);
  expect(r.json().reportStatus, r.body).toBe('OPEN');
  return r.json().reportId as string;
};
const settlements = async (reportId: string) =>
  (
    await t.db.query<{ outcome: string; quantity: string; payout: string }>(
      `SELECT outcome, quantity::text, payout::text FROM paper_settlements WHERE report_id = $1`,
      [reportId],
    )
  ).rows;
const status = async (reportId: string) =>
  (await t.db.query(`SELECT status FROM trade_reports WHERE id = $1`, [reportId])).rows[0].status;
const job = () =>
  t.app.intel.handlers.SETTLE_PROPOSITIONS!({} as JobRow, { now: () => AT } as JobContext);

describe('settlement by proposition', () => {
  it('a market without a stated payout is not settled, holds back no other, and the job fails until it is', async () => {
    const broken = await open(first.market_id);
    const sound = await open(second.market_id);
    const { rows } = await admin.query<{ canonical: { outcomes: { payoutIfTrue?: string }[] } }>(
      `SELECT canonical FROM markets WHERE market_id = $1`,
      [first.market_id],
    );
    const original = rows[0]!.canonical;
    const store = (c: unknown) =>
      admin.query(`UPDATE markets SET canonical = $2 WHERE market_id = $1`, [
        first.market_id,
        JSON.stringify(c),
      ]);
    await store({
      ...original,
      outcomes: original.outcomes.map(({ payoutIfTrue: _dropped, ...o }) => o),
    });

    await expect(job()).rejects.toThrow('1 proposition(s) could not be settled');
    expect(await settlements(broken)).toEqual([]);
    expect(await status(broken)).toBe('OPEN');
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM proposition_resolutions WHERE proposition_id = $1`,
        [first.proposition_id],
      ),
    ).toBe(0);
    expect(await settlements(sound)).toHaveLength(1);
    expect(await status(sound)).toBe('SETTLED');

    await store(original);
    await job();
    expect(await settlements(broken)).toHaveLength(1);
    expect(await status(broken)).toBe('SETTLED');
    expect(await settlements(sound)).toHaveLength(1);
  });

  it('pays only what is still held when part was sold while it waited for the report', async () => {
    const id = await open(first.market_id);
    const exit = await t.db.connect();
    try {
      await exit.query('BEGIN');
      await exit.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [id]);
      await exit.query(
        `UPDATE positions SET quantity = 4, cost_basis = cost_basis * 0.4 WHERE report_id = $1`,
        [id],
      );
      const settling = settlePropositions(t.db, AT);
      for (;;) {
        const n = await count(
          admin,
          `SELECT count(*) AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid)
            WHERE NOT l.granted AND a.datname = current_database()`,
        );
        if (n > 0) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      await exit.query('COMMIT');
      expect((await settling).settledReports).toBe(1);
    } finally {
      exit.release();
    }
    const [paid] = await settlements(id);
    expect(dec(paid!.quantity).toFixed()).toBe('4');
    expect(['0', '4']).toContain(dec(paid!.payout).toFixed());
    expect((await settlePropositions(t.db, AT)).settledReports).toBe(0);
  });
});
