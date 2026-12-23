import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dec,
  EMPTY_POSITION,
  markToExecutableBid,
  toDecimalString,
  ZERO,
  type Decimal,
} from '@synodos/domain';
import { createPool, type Db } from '../src/db/pool';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  makeApp,
  probabilityEntry,
  registeredClient,
  type Client,
  type TestContext,
} from './helpers';
import {
  buy,
  exit,
  faults,
  inner,
  nextMarket,
  now,
  pausingDb,
  provider,
  resolve,
  settle,
  universe,
} from './tradeKit';

/** Portfolio P&L breakdown through the real trade, exit, settlement and correction paths. */
const DB_URL = isolatedUrl(TEST_DATABASE_URL, 'portfolio');
const env = { DATABASE_URL: DB_URL, INTEL_UNIVERSE: 'medium', INTEL_PIPELINE_MODE: 'off' };
let t: TestContext;
let admin: Db;
beforeAll(async () => {
  t = await makeApp({ now, provider, universe, env: { ...env, PROVIDER_TIMEOUT_MS: '300' } });
  admin = createPool(
    testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'portfolio') }),
  );
});
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

interface Row {
  key: string | null;
  label: string;
  reports: number;
  openPositions: number;
  unpricedPositions: number;
  partiallyPricedPositions: number;
  realizedPnl: string;
  unrealizedPnl: string | null;
  netPnl: string | null;
  feesPaid: string;
  corrections: string;
  openCostBasis: string;
  versions?: Row[];
}
interface View {
  startingCash: string;
  cash: string;
  realizedPnl: string;
  feesPaid: string;
  corrections: string;
  netPnl: string | null;
  snapshotAt: string;
  unrealizedPnl: {
    value: string | null;
    complete: boolean;
    openPositions: number;
    unpricedPositions: number;
    partiallyPricedPositions: number;
  };
  positions: {
    report_id: string;
    market_id: string;
    mark: { kind: string; reason?: string; liquidationValue?: string; fullyLiquidatable?: boolean };
  }[];
  breakdown: { venue: Row[]; market: Row[]; strategy: Row[] };
}
const view = async (c: Client): Promise<View> => {
  const r = await c.get('/portfolio?breakdown=true');
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};
const add = (rows: Row[], f: (r: Row) => string | null): string | null => {
  let s: Decimal | null = ZERO;
  for (const r of rows) {
    const v = f(r);
    s = s === null || v === null ? null : s.plus(dec(v));
  }
  return s && toDecimalString(s);
};
/** Re-adds the RESPONSE (not internal state): every breakdown must give the portfolio totals. */
function reconcile(v: View) {
  const { venue, market, strategy } = v.breakdown;
  for (const rows of [venue, market, strategy, strategy.flatMap((s) => s.versions!)]) {
    expect(add(rows, (r) => r.realizedPnl)).toBe(v.realizedPnl);
    expect(add(rows, (r) => r.feesPaid)).toBe(v.feesPaid);
    expect(add(rows, (r) => r.corrections)).toBe(v.corrections);
    expect(add(rows, (r) => r.unrealizedPnl)).toBe(v.unrealizedPnl.value);
    expect(add(rows, (r) => r.netPnl)).toBe(v.netPnl);
    // Cash = start + realized − cost of what is still open.
    expect(
      toDecimalString(
        dec(v.startingCash)
          .plus(dec(v.realizedPnl))
          .minus(dec(add(rows, (r) => r.openCostBasis)!)),
      ),
    ).toBe(v.cash);
  }
  if (v.netPnl !== null) {
    const sale = v.positions.reduce((a, p) => a.plus(dec(p.mark.liquidationValue!)), ZERO);
    expect(dec(v.startingCash).plus(dec(v.netPnl)).equals(dec(v.cash).plus(sale))).toBe(true);
  }
}
const rowFor = (v: View, m: string) => v.breakdown.market.find((r) => r.key === m)!;

describe('portfolio breakdown on real trade data', () => {
  it('reconciles across open, partly sold, sold, won, lost, void, corrected, disputed and unfilled trades', async () => {
    const { client, userId } = await registeredClient(t.app);
    const m = Object.fromEntries(
      ['open', 'part', 'sold', 'won', 'lost', 'void', 'corr', 'disp', 'none'].map((k) => [
        k,
        nextMarket(),
      ]),
    ) as Record<string, string>;
    const id: Record<string, string> = {};
    for (const k of ['open', 'part', 'sold', 'won', 'lost', 'void', 'corr', 'disp'])
      id[k] = await buy(client, m[k]!);
    // A limit below every ask never fills: a report with no position and no money.
    const none = await client.post(
      '/paper/entries',
      probabilityEntry({ marketId: m.none, quantity: '10', limitPrice: '0.02' }),
    );
    await exit(client, id.part!, '4');
    await exit(client, id.void!, '3');
    await exit(client, id.sold!);
    await resolve(t, m.won!, 'RESOLVED', 'yes');
    await resolve(t, m.lost!, 'RESOLVED', 'no');
    await resolve(t, m.void!, 'VOID', null);
    await resolve(t, m.disp!, 'DISPUTED', null);
    const first = await resolve(t, m.corr!, 'RESOLVED', 'yes');
    await settle(t);
    const before = await view(client);
    await resolve(t, m.corr!, 'RESOLVED', 'no', first);
    await settle(t);

    const v = await view(client);
    reconcile(before);
    reconcile(v);
    // The correction moves realized P&L by exactly the lost payout and is shown separately.
    expect(rowFor(v, m.corr!).corrections).toBe('-10');
    expect(v.corrections).toBe('-10');
    expect(dec(before.realizedPnl).minus(dec(v.realizedPnl)).toFixed()).toBe('10');
    expect(v.unrealizedPnl).toMatchObject({ complete: true, openPositions: 3 });
    expect(rowFor(v, m.disp!)).toMatchObject({ openPositions: 1, realizedPnl: '0' });
    const { rows: reports } = await admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM trade_reports WHERE user_id = $1',
      [userId],
    );
    expect(reports[0]!.n).toBe(none.statusCode === 201 ? 9 : 8);
    expect(v.breakdown.venue).toHaveLength(1);
    expect(v.breakdown.venue[0]).toMatchObject({ key: 'mock', reports: reports[0]!.n });

    // Each market row against an independent query per report.
    for (const k of ['open', 'part', 'sold', 'won', 'lost', 'void', 'corr', 'disp']) {
      const { rows } = await admin.query<{ r: string; f: string }>(
        `SELECT (SELECT SUM(realized_pnl) FROM ledger_entries WHERE report_id = $1)::text AS r,
                (SELECT SUM(fee_total) FROM fills WHERE report_id = $1)::text AS f`,
        [id[k]],
      );
      expect(rowFor(v, m[k]!).realizedPnl, k).toBe(toDecimalString(dec(rows[0]!.r)));
      expect(rowFor(v, m[k]!).feesPaid, k).toBe(toDecimalString(dec(rows[0]!.f)));
    }
    // The default response has the same totals and no breakdown.
    const plain = (await client.get('/portfolio')).json();
    expect(plain.breakdown).toBeUndefined();
    expect(plain.netPnl).toBe(v.netPnl);
    expect((await client.get('/portfolio?breakdown=yes')).statusCode).toBe(400);
  });

  it.each([
    ['ERROR', 'PRICE_UNAVAILABLE'],
    ['HANG', 'PRICE_UNAVAILABLE'],
    ['NO_BIDS', 'NO_BIDS'],
    ['STALE', 'PRICE_STALE'],
    ['FUTURE', 'PRICE_STALE'],
    ['FEES_UNKNOWN', 'FEES_UNKNOWN'],
  ] as const)(
    '%s: that market and the portfolio are unavailable, the other market is not',
    async (fault, reason) => {
      const { client } = await registeredClient(t.app);
      const [good, bad] = [nextMarket(), nextMarket()];
      await buy(client, good);
      const badReport = await buy(client, bad);
      const before = await view(client);
      expect(before.unrealizedPnl.complete).toBe(true);
      faults.set(bad, fault);
      try {
        const v = await view(client);
        reconcile(v);
        expect(v.unrealizedPnl).toMatchObject({
          value: null,
          complete: false,
          openPositions: 2,
          unpricedPositions: 1,
        });
        expect(v.netPnl).toBeNull();
        expect(rowFor(v, bad).unrealizedPnl).toBeNull();
        expect(rowFor(v, good)).toEqual(rowFor(before, good));
        expect([v.realizedPnl, v.cash, v.feesPaid]).toEqual([
          before.realizedPnl,
          before.cash,
          before.feesPaid,
        ]);
        expect(v.positions.find((p) => p.market_id === bad)!.mark).toEqual({
          kind: 'UNAVAILABLE',
          reason,
        });
        const report = (await client.get(`/reports/${badReport}`)).json();
        expect(report.postTrade.mark).toEqual({ kind: 'UNAVAILABLE', reason });
      } finally {
        faults.delete(bad);
      }
    },
  );

  it('thin bids give a partial valuation that counts the unsold part as zero', async () => {
    const { client } = await registeredClient(t.app);
    const m = nextMarket();
    await buy(client, m);
    const full = await view(client);
    faults.set(m, 'THIN');
    try {
      const v = await view(client);
      reconcile(v);
      expect(v.unrealizedPnl).toMatchObject({ complete: true, partiallyPricedPositions: 1 });
      expect(rowFor(v, m).partiallyPricedPositions).toBe(1);
      expect(v.positions[0]!.mark).toMatchObject({ kind: 'ESTIMATE', fullyLiquidatable: false });
      expect(dec(v.netPnl!).lessThan(dec(full.netPnl!))).toBe(true);
    } finally {
      faults.delete(m);
    }
  });

  it('several positions in one outcome share its bids, on the portfolio and on each report page', async () => {
    const { client } = await registeredClient(t.app);
    const m = nextMarket();
    const ids = [
      await buy(client, m),
      await buy(client, m),
      await buy(client, m, { quantity: '20' }),
    ];
    await exit(client, ids[1]!, '4'); // 10, 6 and 20 left
    const other = nextMarket();
    await buy(client, other);
    const before = await view(client);
    faults.set(m, 'THIN'); // one contract wanted, 36 held
    try {
      const v = await view(client);
      reconcile(v);
      const bid = (await inner.getOrderBook(m, 'yes')).bids[0]!.price;
      const whole = markToExecutableBid(
        { ...EMPTY_POSITION, quantity: dec('36') },
        [{ price: bid, quantity: '1' }],
        await inner.getFeeSchedule(m),
      ).liquidationValue;
      const marks = v.positions.filter((p) => p.market_id === m);
      expect(marks).toHaveLength(3);
      expect(marks.reduce((a, p) => a.plus(dec(p.mark.liquidationValue!)), ZERO).toFixed()).toBe(
        whole.toFixed(),
      );
      expect(rowFor(v, m)).toMatchObject({ openPositions: 3, partiallyPricedPositions: 3 });
      expect(rowFor(v, other)).toEqual(rowFor(before, other));
      for (const p of marks) {
        const report = (await client.get(`/reports/${p.report_id}`)).json();
        expect(report.postTrade.mark).toEqual(p.mark);
      }
    } finally {
      faults.delete(m);
    }
  });

  it('prices are not shown when the venue data rights do not allow it', async () => {
    const { client } = await registeredClient(t.app);
    await buy(client, nextMarket());
    const { rows } = await admin.query<{ policy: { policyId: string } }>(
      `SELECT policy FROM venue_data_rights_policies WHERE venue_id = 'mock' ORDER BY recorded_at DESC LIMIT 1`,
    );
    const insert = (policy: object, version: string) =>
      admin.query(
        `INSERT INTO venue_data_rights_policies (policy_id, version, venue_id, status, policy, recorded_at)
         VALUES ($1, $2, 'mock', $3, $4, clock_timestamp())`,
        [
          rows[0]!.policy.policyId,
          version,
          (policy as { status: string }).status,
          JSON.stringify({ ...policy, version }),
        ],
      );
    await insert({ ...rows[0]!.policy, status: 'BLOCKED_BY_TERMS' }, `blocked-${randomUUID()}`);
    try {
      const v = await view(client);
      expect(v.netPnl).toBeNull();
      expect(v.positions[0]!.mark).toEqual({
        kind: 'UNAVAILABLE',
        reason: 'DISPLAY_NOT_PERMITTED',
      });
    } finally {
      await insert(rows[0]!.policy, `restored-${randomUUID()}`);
    }
    expect((await view(client)).netPnl).not.toBeNull();
  });

  it('a new account has zero P&L and empty breakdowns', async () => {
    const { client } = await registeredClient(t.app);
    const v = await view(client);
    expect(v).toMatchObject({
      realizedPnl: '0',
      netPnl: '0',
      unrealizedPnl: { value: '0', complete: true },
      breakdown: { venue: [], market: [], strategy: [] },
    });
  });

  it("another user's trades never appear, and a session is required", async () => {
    const a = await registeredClient(t.app);
    const b = await registeredClient(t.app);
    const m = nextMarket();
    await buy(a.client, m);
    const v = await view(b.client);
    expect(v.positions).toEqual([]);
    expect(v.breakdown.market).toEqual([]);
    expect(JSON.stringify(v)).not.toContain(m);
    expect((await t.app.inject({ method: 'GET', url: '/portfolio' })).statusCode).toBe(401);
  });

  it('a ledger that does not reconcile is an error, not a figure', async () => {
    const { client } = await registeredClient(t.app);
    const report = await buy(client, nextMarket());
    await admin.query(`UPDATE positions SET fees_paid = fees_paid + 1 WHERE report_id = $1`, [
      report,
    ]);
    const r = await client.get('/portfolio');
    expect(r.statusCode).toBe(500);
    expect(r.json().error).toMatchObject({ code: 'INTERNAL', details: { invariant: 'I3' } });
    expect(r.body).not.toMatch(/realizedPnl/);
  });
});

describe('concurrent changes', () => {
  it('a fill and a settlement committed in the middle of a read do not change that read', async () => {
    const pausing = pausingDb('portfolio');
    const paused = await makeApp({ now, provider, universe, env, db: pausing.db });
    try {
      const { client } = await registeredClient(t.app);
      const [held, extra] = [nextMarket(), nextMarket()];
      await buy(client, held);
      const reader = Object.assign(Object.create(Object.getPrototypeOf(client)), client, {
        app: paused.app,
      }) as Client;
      const before = await view(client);
      let changed = false;
      pausing.pauseOnce(async () => {
        await buy(client, extra);
        await resolve(t, held, 'RESOLVED', 'yes');
        await settle(t);
        changed = true;
      });
      const during = await view(reader);
      expect(changed).toBe(true);
      expect({ ...during, snapshotAt: null }).toEqual({ ...before, snapshotAt: null });
      const after = await view(client);
      reconcile(after);
      expect(after.realizedPnl).not.toBe(before.realizedPnl);
      expect(after.breakdown.market).toHaveLength(2);
    } finally {
      await paused.app.close();
      await pausing.end();
    }
  });

  it('200 reads during trades, exits, settlements and corrections all reconcile', async () => {
    const { client } = await registeredClient(t.app);
    const seen = new Set<string>();
    let writing = true;
    const writer = (async () => {
      try {
        for (let i = 0; i < 8; i += 1) {
          const m = nextMarket();
          const report = await buy(client, m);
          await exit(client, report, '3');
          const first = await resolve(t, m, 'RESOLVED', 'yes');
          await settle(t);
          await resolve(t, m, 'RESOLVED', 'no', first);
          await settle(t);
        }
      } finally {
        writing = false;
      }
    })();
    let reads = 0;
    let duringWrites = 0;
    const read = async () => {
      while (reads < 200 || writing) {
        reads += 1;
        if (writing) duringWrites += 1;
        const v = await view(client);
        reconcile(v);
        seen.add(`${v.realizedPnl}|${v.cash}|${v.corrections}`);
      }
    };
    await Promise.all([writer, read(), read(), read(), read()]);
    expect(reads).toBeGreaterThanOrEqual(200);
    expect(duringWrites).toBeGreaterThan(20);
    expect(seen.size).toBeGreaterThan(10); // the reads really saw intermediate states
    expect((await view(client)).corrections).toBe('-56');
  }, 60_000);
});
