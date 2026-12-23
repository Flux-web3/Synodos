import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dec,
  PAPER_FILL_MODEL_VERSION,
  toDecimalString,
  TRADE_RESULTS,
  ZERO,
  type Decimal,
  type ExecutionModels,
} from '@synodos/domain';
import { createPool, type Db } from '../src/db/pool';
import { REPORT_STATUSES } from '../src/reports/history';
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
  nextMarket,
  now,
  pausingDb,
  provider,
  resolve,
  settle,
  universe,
} from './tradeKit';

/** Trade history: filters, result, totals, paging and the complete export (specification step 4). */
const env = {
  DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, 'history'),
  INTEL_UNIVERSE: 'medium',
  INTEL_PIPELINE_MODE: 'off',
  PROVIDER_TIMEOUT_MS: '300',
};
let t: TestContext;
let admin: Db;
beforeAll(async () => {
  t = await makeApp({ now, provider, universe, env });
  admin = createPool(testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'history') }));
});
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

interface Item {
  reportId: string;
  createdAt: string;
  status: string;
  engine: string;
  tradeType: string;
  marketId: string;
  venue: string;
  category: string;
  strategyId: string;
  strategyVersion: string;
  executionModel: string;
  executionModelIsCurrent: boolean;
  result: string;
  realizedPnl: string;
  feesPaid: string;
  corrections: string;
  openCostBasis: string;
  openQuantity: string | null;
}
interface Totals {
  reports: number;
  openPositions: number;
  realizedPnl: string;
  feesPaid: string;
  corrections: string;
  openCostBasis: string;
}
interface PageBody {
  items: Item[];
  totals: Totals;
  executionModels: ExecutionModels;
  nextCursor: string | null;
}
type Filter = Record<string, string>;
const query = (f: Filter) => new URLSearchParams(f).toString();
const list = async (c: Client, f: Filter = {}): Promise<PageBody> => {
  const r = await c.get(`/reports?${query({ limit: '200', ...f })}`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};
const walk = async (c: Client, f: Filter = {}, between?: (page: number) => Promise<void>) => {
  const pages: PageBody[] = [];
  for (let cursor: string | null = null; ;) {
    const p: PageBody = await list(c, { ...f, ...(cursor && { cursor }) });
    pages.push(p);
    if (!p.nextCursor) break;
    cursor = p.nextCursor;
    await between?.(pages.length);
  }
  return { pages, items: pages.flatMap((p) => p.items) };
};
const total = (items: Item[]): Totals => {
  const s = (f: (i: Item) => string) =>
    toDecimalString(items.reduce<Decimal>((a, i) => a.plus(dec(f(i))), ZERO));
  return {
    reports: items.length,
    openPositions: items.filter((i) => i.openQuantity !== null && !dec(i.openQuantity).isZero())
      .length,
    realizedPnl: s((i) => i.realizedPnl),
    feesPaid: s((i) => i.feesPaid),
    corrections: s((i) => i.corrections),
    openCostBasis: s((i) => i.openCostBasis),
  };
};
/** Reads our own CSV (RFC 4180 quoting) back into objects. */
function parseCsv(csv: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (csv[i + 1] === '"') cell += csv[(i += 1)];
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === '\n') {
      rows.at(-1)!.push(cell);
      cell = '';
      if (ch === '\n') rows.push([]);
    } else if (ch !== '\r') cell += ch;
  }
  const [head, ...body] = rows.filter((r) => r.length > 0);
  return body.map((r) => {
    expect(r).toHaveLength(head!.length);
    return Object.fromEntries(head!.map((h, i) => [h, r[i]!]));
  });
}
const exported = async (c: Client, f: Filter = {}) => {
  const r = await c.get(`/reports/export.csv?${query(f)}`);
  expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
  const rows = parseCsv(r.body);
  expect(r.headers['x-synodos-export-rows']).toBe(String(rows.length));
  return rows;
};
const csvTotal = (rows: Record<string, string>[]) => {
  const s = (k: string) =>
    toDecimalString(rows.reduce<Decimal>((a, r) => a.plus(dec(r[k]!)), ZERO));
  return {
    reports: rows.length,
    openPositions: rows.filter((r) => r.open_quantity && r.open_quantity !== '0').length,
    realizedPnl: s('realized_pnl'),
    feesPaid: s('fees_paid'),
    corrections: s('corrections_included_in_realized'),
    openCostBasis: s('open_cost_basis'),
  };
};
const portfolio = async (c: Client) => (await c.get('/portfolio?breakdown=true')).json();

/** One user with every kind of result, through the real trade and settlement paths. */
async function everyResult() {
  const { client, userId } = await registeredClient(t.app);
  const market: Record<string, string> = {};
  const id: Record<string, string> = {};
  for (const k of ['open', 'part', 'won', 'lost', 'even', 'corr', 'disp']) {
    market[k] = nextMarket();
    id[k] = await buy(client, market[k]);
  }
  await exit(client, id.part!, '4');
  await resolve(t, market.won!, 'RESOLVED', 'yes');
  await resolve(t, market.lost!, 'RESOLVED', 'no');
  await resolve(t, market.even!, 'VOID', null);
  await resolve(t, market.disp!, 'DISPUTED', null);
  const first = await resolve(t, market.corr!, 'RESOLVED', 'yes');
  await settle(t);
  const second = await resolve(t, market.corr!, 'RESOLVED', 'no', first);
  await settle(t);
  // Fill-or-kill above the available depth: a report without a position.
  await client.put('/settings/risk-policy', {
    ...(await client.get('/settings')).json().riskPolicy,
    maxPositionNotional: '9000',
    maxLossPerTrade: '9000',
    maxMarketExposure: '9000',
    minFillRatio: '0.01',
    policyId: undefined,
    version: undefined,
  });
  const r = await client.post(
    '/paper/entries',
    probabilityEntry({ quantity: '5000', limitPrice: '0.45', timeInForce: 'FOK' }),
  );
  expect(r.json().reportStatus, r.body).toBe('UNFILLED');
  id.none = r.json().reportId;
  return { client, userId, market, id, second };
}

/**
 * Copies one user's reports (all kinds) up to `count`, with their ledger rows, positions and settlements.
 * Five reports share each microsecond, and all of them lie within one millisecond-sized window per 5,000.
 */
async function bulk(count: number) {
  const base = await everyResult();
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `INSERT INTO markets SELECT (jsonb_populate_record(m, jsonb_build_object(
        'market_id', 'alt-' || $1, 'venue_id', 'mock_alt', 'venue_market_id', 'alt-' || $1))).*
      FROM markets m WHERE market_id = $2`,
      [base.userId, base.market.open],
    );
    await c.query(
      `CREATE TEMP TABLE plan ON COMMIT DROP AS
       SELECT i, gen_random_uuid() AS id, gen_random_uuid() AS did,
              ($1::uuid[])[1 + i % cardinality($1::uuid[])] AS tpl,
              '2026-11-20T10:00:00Z'::timestamptz + (i / 5) * interval '1 microsecond' AS at,
              'strategy-' || (i / 7) % 3 AS sid, (i / 3) % 2 || '.0' AS ver,
              (ARRAY['politics', 'sport', 'weather'])[1 + (i / 2) % 3] AS cat,
              (i / 11) % 4 = 0 AS alt, (i / 13) % 3 = 0 AS scalp
         FROM generate_series(1, $2::int - $3::int) i`,
      [Object.values(base.id), count, Object.keys(base.id).length],
    );
    const patch = `CASE WHEN n.alt THEN jsonb_build_object('market_id', 'alt-' || $1::text) ELSE '{}' END`;
    const scalp = `CASE WHEN n.scalp THEN '{"engine":"SCALP","trade_type":"SCALP_MOMENTUM"}'::jsonb ELSE '{}' END`;
    await c.query(`INSERT INTO trade_decisions SELECT (jsonb_populate_record(d, jsonb_build_object('id', n.did))).*
      FROM plan n JOIN trade_reports r ON r.id = n.tpl JOIN trade_decisions d ON d.id = r.decision_id`);
    await c.query(
      `INSERT INTO trade_reports SELECT (jsonb_populate_record(r, jsonb_build_object(
        'id', n.id, 'decision_id', n.did, 'created_at', n.at) || ${patch} || ${scalp})).*
      FROM plan n JOIN trade_reports r ON r.id = n.tpl`,
      [base.userId],
    );
    await c.query(`INSERT INTO trade_report_versions SELECT n.id, 1, v.schema_version,
        v.snapshot || jsonb_build_object(
          'strategy', v.snapshot->'strategy' || jsonb_build_object('strategyId', n.sid, 'strategyVersion', n.ver),
          'market', v.snapshot->'market' || jsonb_build_object('category', n.cat)),
        v.snapshot_hash, n.at
      FROM plan n JOIN trade_report_versions v ON v.report_id = n.tpl AND v.version = 1`);
    await c.query(
      `INSERT INTO positions SELECT (jsonb_populate_record(p, jsonb_build_object(
        'id', gen_random_uuid(), 'report_id', n.id) || ${patch})).*
      FROM plan n JOIN positions p ON p.report_id = n.tpl`,
      [base.userId],
    );
    await c.query(`INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, fee_type, amount, realized_pnl, currency, report_id, memo)
      SELECT l.portfolio_id, l.user_id, l.entry_type, l.fee_type, l.amount, l.realized_pnl, l.currency, n.id, 'copy'
        FROM plan n JOIN ledger_entries l ON l.report_id = n.tpl`);
    await c.query(`INSERT INTO market_settlements (report_id, user_id, portfolio_id, market_id, resolution_event_id, kind, basis,
        quantity, cost_basis, payout_target, payout_delta, realized_pnl_delta, ledger_entry_id)
      SELECT n.id, s.user_id, s.portfolio_id, s.market_id, s.resolution_event_id, s.kind, s.basis,
        s.quantity, s.cost_basis, s.payout_target, s.payout_delta, s.realized_pnl_delta, s.ledger_entry_id
        FROM plan n JOIN market_settlements s ON s.report_id = n.tpl`);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  return base;
}

describe('history figures', () => {
  it('results, filters, totals and export agree with the portfolio for every kind of trade', async () => {
    const { client, id } = await everyResult();
    const all = await list(client);
    const result = Object.fromEntries(all.items.map((i) => [i.reportId, i.result]));
    expect(Object.fromEntries(Object.entries(id).map(([k, v]) => [k, result[v]]))).toEqual({
      open: 'OPEN',
      part: 'OPEN', // a partial exit does not end a trade
      won: 'WIN',
      lost: 'LOSS',
      even: 'BREAK_EVEN',
      corr: 'LOSS', // first settled as a win
      disp: 'OPEN',
      none: 'NO_FILL',
    });
    expect(all.totals).toEqual(total(all.items));
    const p = await portfolio(client);
    expect(all.totals).toMatchObject({
      reports: p.breakdown.venue[0].reports,
      openPositions: p.unrealizedPnl.openPositions,
      realizedPnl: p.realizedPnl,
      feesPaid: p.feesPaid,
      corrections: p.corrections,
      openCostBasis: p.breakdown.venue[0].openCostBasis,
    });
    expect(csvTotal(await exported(client))).toEqual(all.totals);
    for (const r of TRADE_RESULTS) {
      const expected = all.items.filter((i) => i.result === r);
      const got = await list(client, { result: r });
      expect(got.items, r).toEqual(expected);
      expect(got.totals, r).toEqual(total(expected));
      expect(csvTotal(await exported(client, { result: r })), r).toEqual(got.totals);
    }
    // One strategy in the breakdown = the same strategy filter; the same for its version.
    const [s] = p.breakdown.strategy;
    expect((await list(client, { strategy: s.key })).totals.realizedPnl).toBe(s.realizedPnl);
    expect(
      (await list(client, { strategy: s.key, strategyVersion: s.versions[0].key })).totals
        .realizedPnl,
    ).toBe(s.versions[0].realizedPnl);
  });

  it('page, history, JSON and CSV of one report show the same realized P&L and fees', async () => {
    const { client, id } = await everyResult();
    const items = Object.fromEntries((await list(client)).items.map((i) => [i.reportId, i]));
    for (const [k, reportId] of Object.entries(id)) {
      const row = items[reportId]!;
      const page = (await client.get(`/reports/${reportId}`)).json().postTrade;
      const json = (await client.get(`/reports/${reportId}/export.json`)).json().postTrade;
      const fills = parseCsv((await client.get(`/reports/${reportId}/export.csv`)).body);
      for (const x of [page, json]) {
        expect([x.realizedPnl, x.feesPaid], k).toEqual([row.realizedPnl, row.feesPaid]);
        expect(x.settlement.correctionsRealizedPnl, k).toBe(row.corrections);
      }
      expect(fills.length === 0, k).toBe(k === 'none');
      for (const f of fills)
        expect([f.report_realized_pnl, f.report_fees_paid], k).toEqual([
          row.realizedPnl,
          row.feesPaid,
        ]);
      const fees = fills.reduce<Decimal>((a, f) => a.plus(dec(f.fee_total!)), ZERO);
      expect(toDecimalString(fees), k).toBe(row.feesPaid);
    }
  });

  it('win → loss → win → void: result, filter, breakdown and export follow each correction', async () => {
    const { client } = await registeredClient(t.app);
    const m = nextMarket();
    const reportId = await buy(client, m);
    const cost = dec((await list(client)).items[0]!.openCostBasis);
    let head: string | null = null;
    const steps = [
      ['RESOLVED', 'yes', 'WIN', dec('10').minus(cost), '0'],
      // Disputed after settlement, then confirmed: a correction of zero.
      ['DISPUTED', null, 'WIN', dec('10').minus(cost), '0'],
      ['RESOLVED', 'yes', 'WIN', dec('10').minus(cost), '0'],
      ['RESOLVED', 'no', 'LOSS', cost.negated(), '-10'],
      ['RESOLVED', 'yes', 'WIN', dec('10').minus(cost), '0'],
      ['VOID', null, 'BREAK_EVEN', ZERO, toDecimalString(cost.minus(dec('10')))],
    ] as const;
    const stored = async () => ({
      ledger: (
        await admin.query<{ row: string }>(
          'SELECT to_jsonb(l)::text AS row FROM ledger_entries l WHERE report_id = $1 ORDER BY row',
          [reportId],
        )
      ).rows.map((r) => r.row),
      position: (
        await admin.query(
          'SELECT quantity, cost_basis, realized_pnl, fees_paid FROM positions WHERE report_id = $1',
          [reportId],
        )
      ).rows[0],
    });
    let earlier: Awaited<ReturnType<typeof stored>> | null = null;
    for (const [status, outcome, result, realized, corrections] of steps) {
      head = await resolve(t, m, status, outcome, head);
      await settle(t);
      // A correction only adds rows: earlier ledger rows and the closed position stay as they were.
      const current = await stored();
      if (earlier) {
        expect(current.ledger).toEqual(expect.arrayContaining(earlier.ledger));
        expect(current.position).toEqual(earlier.position);
      }
      earlier = current;
      const hit = await list(client, { result });
      expect(hit.items.map((i) => i.reportId)).toEqual([reportId]);
      expect(hit.totals).toMatchObject({ realizedPnl: toDecimalString(realized), corrections });
      for (const other of TRADE_RESULTS.filter((r) => r !== result))
        expect((await list(client, { result: other })).items).toEqual([]);
      const p = await portfolio(client);
      expect([p.realizedPnl, p.corrections, p.netPnl]).toEqual([
        toDecimalString(realized),
        corrections,
        toDecimalString(realized),
      ]);
      expect(p.breakdown.market[0]).toMatchObject({ realizedPnl: p.realizedPnl, corrections });
      expect(csvTotal(await exported(client, { result }))).toEqual(hit.totals);
    }
  });

  it('a trade keeps its entry category after the market category changes', async () => {
    const { client } = await registeredClient(t.app);
    const m = nextMarket();
    await buy(client, m);
    const [before] = (await list(client)).items;
    await admin.query(`UPDATE markets SET category = 'renamed-later' WHERE market_id = $1`, [m]);
    expect((await list(client, { category: before!.category })).items).toEqual([before]);
    expect((await list(client, { category: 'renamed-later' })).items).toEqual([]);
    expect((await exported(client))[0]!.category).toBe(before!.category);
  });

  it('missing prices do not touch the history or its export', async () => {
    const { client } = await registeredClient(t.app);
    const m = nextMarket();
    await buy(client, m);
    const before = [await list(client), await exported(client)];
    faults.set(m, 'ERROR');
    try {
      expect((await portfolio(client)).netPnl).toBeNull();
      const after = [await list(client), await exported(client)];
      expect(after.map((x) => ({ ...x, snapshotAt: null }))).toEqual(
        before.map((x) => ({ ...x, snapshotAt: null })),
      );
    } finally {
      faults.delete(m);
    }
  });

  it('keeps every decimal of values near the column limit, and the sign of the smallest unit', async () => {
    const { client, userId } = await registeredClient(t.app);
    const values = ['12345678901234.0123456789', '-0.0000000001', '0.0000000001'];
    const ids = [];
    for (const v of values) {
      const id = await buy(client, nextMarket());
      ids.push(id);
      // Rewrites one synthetic trade as closed with this result (owner connection, test only).
      const c = await admin.connect();
      try {
        await c.query(`BEGIN; SET LOCAL session_replication_role = replica`);
        await c.query(`DELETE FROM ledger_entries WHERE report_id = $1`, [id]);
        await c.query(
          `UPDATE positions SET quantity = 0, cost_basis = 0, fees_paid = 0, realized_pnl = $2, status = 'CLOSED', closed_at = now() WHERE report_id = $1`,
          [id, v],
        );
        await c.query(
          `INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, amount, realized_pnl, currency, report_id)
           SELECT portfolio_id, user_id, 'TRADE_SELL', $2, $2, 'USD', id FROM trade_reports WHERE id = $1`,
          [id, v],
        );
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    }
    const all = await list(client);
    const by = Object.fromEntries(all.items.map((i) => [i.reportId, [i.realizedPnl, i.result]]));
    expect(ids.map((i) => by[i])).toEqual([
      [values[0], 'WIN'],
      [values[1], 'LOSS'],
      [values[2], 'WIN'],
    ]);
    expect(all.totals.realizedPnl).toBe(values[0]);
    expect((await portfolio(client)).realizedPnl).toBe(values[0]);
    expect((await exported(client)).map((r) => r.realized_pnl).sort()).toEqual([...values].sort());
    expect(userId).toBeTruthy();
  });

  it('a report that does not reconcile is refused everywhere, not listed with a wrong figure', async () => {
    const { client } = await registeredClient(t.app);
    const id = await buy(client, nextMarket());
    await admin.query(`UPDATE positions SET fees_paid = fees_paid + 1 WHERE report_id = $1`, [id]);
    for (const url of ['/reports', '/reports/export.csv', '/portfolio']) {
      const r = await client.get(url);
      expect(r.statusCode, url).toBe(500);
      expect(r.json().error.code, url).toBe('INTERNAL');
    }
  });
});

describe('filters', () => {
  it.each([
    'result=WON',
    'status=NOPE',
    'tradeType=ARBITRAGE',
    'mode=LIVE',
    'venue=',
    'category=',
    'strategyVersion=1.0',
    'results=WIN', // misspelled: must not silently show everything
    'from=yesterday',
    'cursor=garbage',
    'limit=0',
  ])('refuses %s', async (q) => {
    const { client } = await registeredClient(t.app);
    expect((await client.get(`/reports?${q}`)).statusCode).toBe(400);
    if (!/cursor|limit/.test(q))
      expect((await client.get(`/reports/export.csv?${q}`)).statusCode).toBe(400);
  });

  it('1,000 reports: every filter splits them exactly; every pair is the intersection', async () => {
    const { client } = await bulk(1000);
    const { items } = await walk(client);
    expect(items).toHaveLength(1000);
    const all = (await list(client)).totals;
    expect(all).toEqual(total(items));
    const p = await portfolio(client);
    expect([all.realizedPnl, all.feesPaid, all.corrections]).toEqual([
      p.realizedPnl,
      p.feesPaid,
      p.corrections,
    ]);
    const facets = (await client.get('/reports?facets=true')).json().facets;
    const field = {
      venue: 'venue',
      category: 'category',
      strategy: 'strategyId',
      tradeType: 'tradeType',
      status: 'status',
      result: 'result',
    } as const;
    const values: Record<string, string[]> = {};
    for (const [name, f] of Object.entries(field))
      values[name] = [...new Set(items.map((i) => i[f]))].sort();
    expect(facets.venue).toEqual(values.venue);
    expect(facets.category).toEqual(values.category);
    expect(facets.strategy.map((s: { id: string }) => s.id)).toEqual(values.strategy);
    expect(values.venue).toEqual(['mock', 'mock_alt']);
    expect(values.result!.length).toBeGreaterThanOrEqual(5);
    expect(REPORT_STATUSES).toEqual(expect.arrayContaining(values.status!));

    const single = Object.entries(values).flatMap(([n, vs]) =>
      vs.map((v) => ({ [n]: v }) as Filter),
    );
    const pairs = single.flatMap((a, k) =>
      single
        .slice(k + 1)
        .flatMap((b) => (Object.keys(a)[0] === Object.keys(b)[0] ? [] : [{ ...a, ...b }])),
    );
    const matches = (f: Filter) => (i: Item) =>
      Object.entries(f).every(([n, v]) => i[field[n as keyof typeof field]] === v);
    const check = async (f: Filter) => {
      const expected = items.filter(matches(f));
      const got = await list(client, { ...f, limit: '5' });
      expect(got.totals, JSON.stringify(f)).toEqual(total(expected));
      expect(got.items, JSON.stringify(f)).toEqual(expected.slice(0, 5));
      return got.totals;
    };
    for (const name of Object.keys(field)) {
      let reports = 0;
      for (const v of values[name]!) reports += (await check({ [name]: v })).reports;
      expect(reports, name).toBe(1000);
    }
    const queue = [...pairs];
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (let f = queue.pop(); f; f = queue.pop()) await check(f);
      }),
    );
    expect(pairs.length).toBeGreaterThan(80);
    // All filters together, taken from a real row, and a version inside its strategy.
    const x = items.find((i) => i.venue === 'mock_alt' && i.result === 'LOSS')!;
    await check(Object.fromEntries(Object.entries(field).map(([n, f]) => [n, x[f]])) as Filter);
    for (const s of facets.strategy as { id: string; versions: string[] }[]) {
      const parts = [];
      for (const v of s.versions) {
        const got = await list(client, { strategy: s.id, strategyVersion: v });
        expect(got.totals).toEqual(
          total(items.filter((i) => i.strategyId === s.id && i.strategyVersion === v)),
        );
        parts.push(got.totals.reports);
      }
      expect(parts.reduce((a, b) => a + b, 0)).toBe(
        items.filter(matches({ strategy: s.id })).length,
      );
    }
    // A date window: from is included, to is not.
    const [from, to] = ['2026-11-20T10:00:00.000050Z', '2026-11-20T10:00:00.000100Z'];
    expect((await list(client, { from, to })).totals.reports).toBe(250);
  }, 60_000);
});

describe('paging and export of large histories', () => {
  it.each([1000, 1001, 2500])(
    '%i reports: each appears exactly once, in order',
    async (n) => {
      const { client, userId } = await bulk(n);
      const { rows } = await admin.query<{ id: string }>(
        'SELECT id FROM trade_reports WHERE user_id = $1 ORDER BY created_at DESC, id DESC',
        [userId],
      );
      const expected = rows.map((r) => r.id);
      expect(expected).toHaveLength(n);
      const { pages, items } = await walk(client);
      expect(items.map((i) => i.reportId)).toEqual(expected);
      expect(pages).toHaveLength(Math.ceil(n / 200));
      for (const p of pages) expect(p.totals).toEqual(total(items));
      const csv = await exported(client);
      expect(csv.map((r) => r.report_id)).toEqual(expected);
      expect(csvTotal(csv)).toEqual(pages[0]!.totals);
      expect(
        csv.every((r) => r.label === 'PAPER / SIMULATED' && r.data_class === 'SYNTHETIC'),
      ).toBe(true);
      expect(csv.every((r) => r.source && r.venue && r.strategy && r.strategy_version)).toBe(true);
      // Small pages that end inside a group with the same microsecond, with a filter.
      const some = await walk(client, { result: 'WIN', category: 'sport', limit: '7' });
      const wanted = items.filter((i) => i.result === 'WIN' && i.category === 'sport');
      expect(some.items).toEqual(wanted);
      expect(csvTotal(await exported(client, { result: 'WIN', category: 'sport' }))).toEqual(
        total(wanted),
      );
    },
    60_000,
  );

  it('trades opened between two pages cause no repeat and no gap', async () => {
    const { client } = await bulk(1000);
    const before = (await walk(client)).items.map((i) => i.reportId);
    let added = 0;
    const during = await walk(client, {}, async () => {
      if (added < 3) await buy(client, nextMarket());
      added += 1;
    });
    expect(during.items.map((i) => i.reportId)).toEqual(before);
    expect((await walk(client)).items).toHaveLength(1003);
  }, 60_000);

  it('a correction committed during an export is fully outside it; the next export has it', async () => {
    const pausing = pausingDb('history');
    const paused = await makeApp({ now, provider, universe, env, db: pausing.db });
    try {
      const { client, market, second } = await bulk(1000);
      const reader = Object.assign(Object.create(Object.getPrototypeOf(client)), client, {
        app: paused.app,
      }) as Client;
      const before = await exported(client);
      let changed = false;
      const change = async () => {
        await resolve(t, market.corr!, 'RESOLVED', 'yes', second);
        await settle(t);
        await buy(client, nextMarket());
        changed = true;
      };
      pausing.pauseOnce(change);
      const during = await exported(reader);
      expect(changed).toBe(true);
      expect(during).toEqual(before);
      const after = await exported(client);
      expect(after).toHaveLength(1001);
      expect(csvTotal(after)).toEqual((await list(client)).totals);
      expect(csvTotal(after).corrections).not.toBe(csvTotal(before).corrections);
      // The same for one page and its totals.
      let paged = false;
      pausing.pauseOnce(async () => {
        await buy(client, nextMarket());
        paged = true;
      });
      expect((await list(reader)).totals.reports).toBe(1001);
      expect(paged).toBe(true);
    } finally {
      await paused.app.close();
      await pausing.end();
    }
  }, 60_000);
});

describe('access', () => {
  it("another user's reports, filters, cursors and exports are not reachable", async () => {
    const a = await everyResult();
    const b = await registeredClient(t.app);
    const own = nextMarket();
    await buy(b.client, own);
    await buy(b.client, own);
    const first = await list(a.client, { limit: '1' });
    const mine = (await list(b.client)).items.map((i) => i.reportId);
    const stolen = await list(b.client, { limit: '1', cursor: first.nextCursor! });
    expect(stolen.items.every((i) => mine.includes(i.reportId))).toBe(true);
    expect(stolen.totals.reports).toBe(2);
    expect((await list(b.client, { marketId: a.market.won! })).totals.reports).toBe(0);
    const facets = await b.client.get('/reports?facets=true');
    expect(facets.json().facets.strategy).toHaveLength(1);
    const csv = (await b.client.get('/reports/export.csv')).body;
    for (const id of Object.values(a.id)) expect(csv).not.toContain(id);
    expect(csv).not.toContain(b.userId);
    for (const url of ['/reports', '/reports/export.csv'])
      expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });

  it('a cursor from other filters is refused', async () => {
    const { client } = await everyResult();
    const { nextCursor } = await list(client, { limit: '1' });
    const r = await client.get(`/reports?${query({ result: 'WIN', cursor: nextCursor! })}`);
    expect(r.statusCode).toBe(400);
  });

  it('an export without the export right is refused as a whole and leaves an audit record', async () => {
    const { client, userId } = await registeredClient(t.app);
    await buy(client, nextMarket());
    const { rows } = await admin.query<{ policy: Record<string, unknown> }>(
      `SELECT policy FROM venue_data_rights_policies WHERE venue_id = 'mock' ORDER BY recorded_at DESC LIMIT 1`,
    );
    const put = (policy: object, version: string, status: string) =>
      admin.query(
        `INSERT INTO venue_data_rights_policies (policy_id, version, venue_id, status, policy, recorded_at)
         VALUES ($1, $2, 'mock', $3, $4, clock_timestamp())`,
        [rows[0]!.policy.policyId, version, status, JSON.stringify({ ...policy, version, status })],
      );
    await put(rows[0]!.policy, `blocked-${randomUUID()}`, 'BLOCKED_BY_TERMS');
    try {
      const r = await client.get('/reports/export.csv');
      expect(r.statusCode).toBe(403);
      expect(r.json().error.code).toBe('DATA_RIGHTS_DENIED');
    } finally {
      await put(rows[0]!.policy, `restored-${randomUUID()}`, 'GRANTED');
    }
    await exported(client);
    const log = await admin.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE subject_user_id = $1 AND action LIKE 'report.export%' ORDER BY action`,
      [userId],
    );
    expect(log.rows.map((r) => r.action)).toEqual(['report.export_denied', 'report.exported']);
  });
});

// Last: the generated histories above depend on which markets have been used before them.
describe('results of several versions of the simulator', () => {
  const [V1, V2, V3] = ['paper-book-walk-v1', 'paper-book-walk-v2', PAPER_FILL_MODEL_VERSION];
  /** Fixture only: a fill keeps its version for good, so an old one can be written only with the guards off. */
  const filledBy = async (reportId: string, side: 'BUY' | 'SELL', model: string) => {
    const c = await admin.connect();
    try {
      await c.query('SET session_replication_role = replica');
      const r = await c.query(
        'UPDATE fills SET fill_model_version = $3 WHERE report_id = $1 AND side = $2',
        [reportId, side, model],
      );
      expect(r.rowCount).toBeGreaterThan(0);
    } finally {
      await c.query('RESET session_replication_role');
      c.release();
    }
  };

  it('new trades alone are comparable, and every figure says by which version it was made', async () => {
    const { client, id } = await everyResult();
    const own = { current: V3, models: [V3], comparable: true, note: null };
    const [p, all] = [await portfolio(client), await list(client)];
    expect([p.executionModels, all.executionModels]).toEqual([own, own]);
    expect(p.breakdown.executionModel).toHaveLength(1);
    // Nothing was filled here; the trade still names the version it was authorized under.
    expect(all.items.find((i) => i.reportId === id.none)!.executionModel).toBe(V3);
    const report = (await client.get(`/reports/${id.none}`)).json();
    expect(report.execution.models).toEqual({ ...own, models: [] });
    expect(
      report.execution.orders.map((o: { fill_model_version: string }) => o.fill_model_version),
    ).toEqual([V3]);
  });

  it('old and new results are kept apart, add up to the same totals, and are said to differ', async () => {
    const { client, id } = await everyResult();
    const before = await portfolio(client);
    await filledBy(id.won!, 'BUY', V1);
    await filledBy(id.lost!, 'BUY', V2);
    await filledBy(id.part!, 'BUY', V1); // bought by the old version, sold by the new one
    const p = await portfolio(client);
    const mixed = `${V1} + ${V3}`;
    const all = await list(client);

    // Which version made a result changes nothing about the result.
    for (const k of ['cash', 'netPnl', 'realizedPnl', 'feesPaid', 'corrections', 'unrealizedPnl'])
      expect(p[k], k).toEqual(before[k]);
    expect(all.totals).toEqual(total(all.items));

    expect(p.executionModels).toMatchObject({ comparable: false, models: [V1, V2, V3] });
    expect(all.executionModels).toEqual(p.executionModels);
    expect(p.breakdown.venue[0].executionModels).toEqual([V1, V2, V3]);
    type Group = Totals & { key: string; executionModels: string[] };
    const groups: Group[] = p.breakdown.executionModel;
    expect(groups.map((g) => [g.key, g.reports, g.executionModels])).toEqual([
      [V1, 1, [V1]],
      [mixed, 1, [V1, V3]],
      [V2, 1, [V2]],
      [V3, 5, [V3]],
    ]);
    for (const g of groups) {
      const some = await list(client, { executionModel: g.key });
      expect(some.items.map((i) => i.executionModel)).toEqual(Array(g.reports).fill(g.key));
      expect(some.executionModels.comparable, g.key).toBe(g.key === V3);
      expect(some.totals).toMatchObject({
        realizedPnl: g.realizedPnl,
        feesPaid: g.feesPaid,
        openCostBasis: g.openCostBasis,
      });
      const csv = await exported(client, { executionModel: g.key });
      expect(csvTotal(csv)).toEqual(some.totals);
      for (const r of csv)
        expect([r.execution_model, r.execution_model_is_current]).toEqual([
          g.key,
          String(g.key === V3),
        ]);
    }
    const facets = (await client.get('/reports?limit=1&facets=true')).json().facets;
    expect(facets.executionModel).toEqual([V1, mixed, V2, V3].sort());

    // The single report: on the page and in the file, with the stored snapshot untouched.
    for (const url of [`/reports/${id.won}`, `/reports/${id.won}/export.json`]) {
      const r = (await client.get(url)).json();
      expect(r.execution.models).toMatchObject({ comparable: false, models: [V1] });
      expect(r.execution.models.note).toMatch(/not directly comparable with new ones/);
      expect(r.integrity.status).toBe('VERIFIED');
    }
  });
});
