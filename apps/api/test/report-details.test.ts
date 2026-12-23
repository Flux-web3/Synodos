import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dec,
  DecisionSnapshot,
  toDecimalString,
  verifySnapshotIntegrity,
  ZERO,
  type SourceRightsPolicy,
} from '@synodos/domain';
import { createPool, withTransaction, type Db, type Tx } from '../src/db/pool';
import { recordSourcePolicy } from '../src/intel/currentRights';
import { TradeReportRepository, type EntryReportRecord } from '../src/trading/repository';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, isolatedUrl, testConfig } from './env';
import {
  Client,
  exitRequest,
  makeApp,
  PASSWORD,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';
import {
  buy,
  exit,
  faults,
  nextMarket,
  now,
  openMarkets,
  pausingDb,
  provider,
  resolve,
  setClock,
  settle,
  universe,
} from './tradeKit';

/**
 * Decision details, timeline links, what exports contain (specification step 5) and the second version
 * of the report snapshot (step 6).
 */
const env = {
  DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, 'reports'),
  INTEL_UNIVERSE: 'medium',
  PROVIDER_TIMEOUT_MS: '300',
};
// The synthetic signal sources grant their rights from December on.
setClock(new Date('2026-12-03T09:00:30Z'));
type Json = Record<string, unknown>;
/** Response bodies are asserted field by field. */
type Body = any;

/** Stores a report exactly as the release before snapshot v2 did, for the next entry only. */
interface V1Fixture {
  hash: string;
  schemaVersion: string;
  snapshot: Json;
}
const V1 = JSON.parse(
  readFileSync(new URL('./fixtures/tdr-snapshot-v1.json', import.meta.url), 'utf8'),
) as Record<'probability' | 'scalp' | 'signal', V1Fixture>;
let storeAs: V1Fixture | null = null;
class Reports extends TradeReportRepository {
  override async createEntryReport(tx: Tx, r: EntryReportRecord): Promise<void> {
    const old = storeAs;
    storeAs = null;
    return super.createEntryReport(
      tx,
      old
        ? {
            ...r,
            schemaVersion: old.schemaVersion,
            snapshot: old.snapshot,
            snapshotHash: old.hash,
          }
        : r,
    );
  }
}

let t: TestContext;
let admin: Db;
/**
 * ACTIONABLE signals to trade against, one use each. Always in the same order (action ids are random), and never
 * on a market of `nextMarket`: this file resolves those, and a resolved market refuses new trades.
 */
let signals: { strategy: string; signal_id: string; action_id: string; momentum: string | null }[];
beforeAll(async () => {
  t = await makeApp({ now, provider, universe, env, reports: new Reports() });
  admin = createPool(testConfig({ DATABASE_URL: isolatedUrl(TEST_ADMIN_DATABASE_URL, 'reports') }));
  await t.app.intel.runNow();
  granted = (
    await admin.query<{ policy: SourceRightsPolicy }>(
      `SELECT DISTINCT ON (source_id) policy FROM data_source_policies ORDER BY source_id, recorded_at DESC`,
    )
  ).rows.map((r) => r.policy);
  signals = (
    await admin.query(
      `SELECT s.strategy, s.signal_id, a.action_id, a.plan->'economics'->>'momentumTicks' AS momentum
         FROM signal_venue_actions a
         JOIN signals s ON s.signal_id = a.signal_id AND s.current_version = a.version
         JOIN signal_versions v ON v.signal_id = a.signal_id AND v.version = a.version
        WHERE a.status = 'ACTIONABLE' AND s.state = 'ENTRY_TRIGGERED'
          AND (s.strategy = 'PRICE_SCALP' OR ARRAY(SELECT jsonb_array_elements_text(v.content#>'{provenance,sources}')) <@ $1)
          AND a.market_id <> ALL ($2)
        ORDER BY s.strategy, a.market_id, a.outcome_id`,
      [granted.filter((p) => p.status === 'GRANTED').map((p) => p.sourceId), openMarkets()],
    )
  ).rows;
}, 120_000);
afterAll(async () => {
  await t?.close();
  await admin?.end();
});

const get = async (c: Client, url: string): Promise<Body> => {
  const r = await c.get(url);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};
const report = (c: Client, id: string) => get(c, `/reports/${id}`);
const stored = async (id: string) =>
  (
    await admin.query<{ snapshot: Json; snapshot_hash: string; schema_version: string }>(
      'SELECT snapshot, snapshot_hash, schema_version FROM trade_report_versions WHERE report_id = $1',
      [id],
    )
  ).rows[0]!;
const allowScalps = async (c: Client) => {
  const { policyId: _p, version: _v, ...policy } = (await get(c, '/settings')).riskPolicy;
  const r = await c.put('/settings/risk-policy', { ...policy, scalpEntriesEnabled: true });
  expect(r.statusCode, r.body).toBe(200);
};
const scalpEntry = (extra: Json = {}) =>
  probabilityEntry({
    engine: 'SCALP',
    tradeType: 'SCALP_MOMENTUM',
    probability: null,
    scalp: {
      targetExitPrice: '0.55',
      stopExitPrice: '0.38',
      maxHoldSeconds: 3600,
      assumedTargetProbability: null,
      finalOutcomeProbability: null,
      signalDescription: 'order-flow imbalance',
    },
    ...extra,
  });
const entered = async (c: Client, body: unknown) => {
  const r = await c.post('/paper/entries', body);
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { reportId: string; decisionId: string };
};
const rejected = async (c: Client, body: unknown): Promise<string> => {
  const r = await c.post('/paper/entries', body);
  expect(r.statusCode, r.body).toBe(422);
  return r.json().error.details.decisionId;
};
const fromSignal = async (c: Client, strategy: 'PROBABILITY_VALUE' | 'PRICE_SCALP') => {
  const s = signals.find((x) => x.strategy === strategy);
  if (!s) throw new Error(`no unused ${strategy} signal left`);
  signals = signals.filter((x) => x !== s);
  const post = (body: Json = {}) =>
    c.post(`/signals/${s.signal_id}/actions/${s.action_id}/paper-entry`, {
      idempotencyKey: randomUUID(),
      ...body,
    });
  return { ...s, post };
};
/** Every source any signal may use, including those the larger universe adds. */
let granted: SourceRightsPolicy[] = [];
const setSources = (patch: Partial<SourceRightsPolicy>) =>
  withTransaction(t.db, async (tx) => {
    for (const p of granted)
      await recordSourcePolicy(tx, { ...p, version: `t-${randomUUID()}`, ...patch });
  });
const withoutSources = async (patch: Partial<SourceRightsPolicy>, run: () => Promise<void>) => {
  await setSources(patch);
  try {
    await run();
  } finally {
    await setSources({});
  }
};
const withVenue = async (patch: Json, run: () => Promise<void>, venue = 'mock') => {
  const { rows } = await admin.query<{ policy: Json }>(
    `SELECT policy FROM venue_data_rights_policies WHERE venue_id = $1 ORDER BY recorded_at DESC LIMIT 1`,
    [venue],
  );
  const put = (policy: Json) =>
    admin.query(
      `INSERT INTO venue_data_rights_policies (policy_id, version, venue_id, status, policy, recorded_at)
       VALUES ($1, $2, $3, $4, $5, clock_timestamp())`,
      [policy.policyId, policy.version, venue, policy.status, JSON.stringify(policy)],
    );
  await put({ ...rows[0]!.policy, version: randomUUID(), ...patch });
  try {
    await run();
  } finally {
    await put({ ...rows[0]!.policy, version: randomUUID() });
  }
};

describe('decision details', () => {
  it('a rejected entry can be opened with every check and input (A10)', async () => {
    const { client } = await registeredClient(t.app);
    const body = probabilityEntry({ quantity: '5000' });
    const id = await rejected(client, body);
    const d = await get(client, `/decisions/${id}`);
    expect(d).toMatchObject({
      decisionId: id,
      purpose: 'ENTRY',
      decision: 'REJECT',
      classification: 'REJECTED_CANDIDATE',
      venue: 'mock',
      reportId: null,
      orderId: null,
      riskPolicyVersion: 1,
      signalRights: null,
      priceDisplay: { allowed: true },
      inputs: {
        quantity: '5000',
        limitPrice: '0.50',
        timeInForce: 'IOC',
        probability: { value: '0.60', source: 'USER_ESTIMATE' },
        rationale: { summary: expect.stringMatching(/Coalition/) },
      },
    });
    const failed = d.checks.filter((c: { passed: boolean }) => !c.passed);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.map((c: { code: string }) => c.code)).toEqual(d.reasonCodes);
    expect(d.checks.length).toBeGreaterThan(10);
    expect(d.checks.every((c: { detail: string }) => c.detail)).toBe(true);
    expect(d.evaluation.book.asks.length).toBeGreaterThan(0);
    expect(dec(d.evaluation.account.cash).toFixed()).toBe('10000');
    expect(d.evaluation.probability.netEv).toMatch(/^-?\d/);
  });

  it('an accepted entry, a rejected exit and an accepted exit lead to their report', async () => {
    const { client } = await registeredClient(t.app);
    const market = nextMarket();
    const reportId = await buy(client, market);
    faults.set(market, 'STALE');
    const refused = await client.post(`/paper/reports/${reportId}/exit`, exitRequest());
    faults.delete(market);
    expect(refused.statusCode).toBe(422);
    await exit(client, reportId, '4');
    const { items } = await get(client, '/decisions');
    expect(items.map((d: Json) => [d.classification, d.reportId])).toEqual([
      ['AUTHORIZED_EXIT', reportId],
      ['REJECTED_CANDIDATE', reportId],
      ['AUTHORIZED_ENTRY', reportId],
    ]);
    const orders = (await report(client, reportId)).execution.orders;
    const [out, no, inn] = await Promise.all(
      items.map((d: { decisionId: string }) => get(client, `/decisions/${d.decisionId}`)),
    );
    expect(inn.orderId).toBe(orders.find((o: Json) => o.purpose === 'ENTRY').id);
    expect(out.orderId).toBe(orders.find((o: Json) => o.purpose === 'EXIT').id);
    expect(out.inputs).toMatchObject({ quantity: '4', reason: 'USER_ACTION', note: 'test exit' });
    expect(out.evaluation.expectedExitQuantity).toBe('4');
    expect(no).toMatchObject({ orderId: null, reasonCodes: ['QUOTE_FRESH'] });
  });

  it('is private: another user, a guest, an unknown id and a malformed id get nothing (T16)', async () => {
    const a = await registeredClient(t.app);
    const b = await registeredClient(t.app);
    const id = await rejected(a.client, probabilityEntry({ quantity: '5000' }));
    const r = await b.client.get(`/decisions/${id}`);
    expect(r.statusCode).toBe(404);
    expect(r.json().error.message).toBe('Decision not found');
    expect((await b.client.get(`/decisions/${randomUUID()}`)).statusCode).toBe(404);
    expect((await b.client.get('/decisions/not-an-id')).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'GET', url: `/decisions/${id}` })).statusCode).toBe(401);
    expect((await get(b.client, '/decisions')).items).toEqual([]);
  });

  it('the log pages without repeating or skipping, and a foreign cursor reveals nothing', async () => {
    const { client } = await registeredClient(t.app);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1)
      ids.unshift(await rejected(client, probabilityEntry({ quantity: '5000' })));
    const seen: string[] = [];
    let cursor: string | null = null;
    let first: string | null = null;
    do {
      const p: Body = await get(client, `/decisions?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...p.items.map((d: { decisionId: string }) => d.decisionId));
      // A decision made while reading belongs in front of the first page, never into a later one.
      if (!cursor) await rejected(client, probabilityEntry({ quantity: '5000' }));
      cursor = p.nextCursor;
      first ??= cursor;
    } while (cursor);
    expect(seen).toEqual(ids);
    const other = await registeredClient(t.app);
    expect((await get(other.client, `/decisions?cursor=${first}`)).items).toEqual([]);
    for (const q of ['cursor=garbage', 'limit=0', 'limit=201'])
      expect((await client.get(`/decisions?${q}`)).statusCode, q).toBe(400);
  });

  it('withholds signal content under the rights in force now, also for a rejected entry', async () => {
    const { client } = await registeredClient(t.app);
    const s = await fromSignal(client, 'PROBABILITY_VALUE');
    const r = await s.post({ quantity: '90000' });
    expect(r.statusCode, r.body).toBe(422);
    const url = `/decisions/${r.json().error.details.decisionId}`;
    const open = await get(client, url);
    expect(open.signalRights.allowed).toBe(true);
    expect(open.inputs.probability.source).toBe('SIGNAL_MODEL_EXPERIMENTAL');
    await withoutSources({ status: 'BLOCKED_BY_TERMS' }, async () => {
      const d = await get(client, url);
      expect(d.signalRights.allowed).toBe(false);
      expect(d.inputs).toMatchObject({ probability: null, rationale: null, scalp: null });
      expect(d.evaluation).toMatchObject({ probability: null, scalp: null });
      expect(d.checks.find((c: Json) => c.code === 'NET_EDGE_ABOVE_FLOOR').detail).toMatch(
        /withheld/,
      );
      expect(d.reasonCodes).toEqual(open.reasonCodes); // the outcome stays visible
      const text = JSON.stringify(d);
      expect(text).not.toContain(open.inputs.probability.uncertaintyHigh);
      expect(text).not.toContain(open.evaluation.probability.netEvPerFilledUnit);
    });
  });

  it('recognises signal entries stored before the signal was named, and fails closed', async () => {
    const { client, userId } = await registeredClient(t.app);
    const s = await fromSignal(client, 'PRICE_SCALP');
    const r = await s.post(); // scalps are off by default
    expect(r.statusCode).toBe(422);
    const { rows } = await admin.query<Json>('SELECT * FROM trade_decisions WHERE id = $1', [
      r.json().error.details.decisionId,
    ]);
    const old = async (evaluation: Json, request: Json) => {
      const id = randomUUID();
      await admin.query(
        `INSERT INTO trade_decisions SELECT (jsonb_populate_record(d, $2::jsonb)).* FROM trade_decisions d WHERE d.id = $1`,
        [rows[0]!.id, JSON.stringify({ id, evaluation, request })],
      );
      return id;
    };
    const { signal: _named, ...evaluation } = rows[0]!.evaluation as Json;
    const request = rows[0]!.request as { rationale: { summary: string } };
    const unnamed = await old(evaluation, request);
    const gone = await old(evaluation, {
      ...request,
      rationale: {
        ...request.rationale,
        summary: request.rationale.summary.replace(s.signal_id, randomUUID()),
      },
    });
    expect((await get(client, `/decisions/${unnamed}`)).signalRights.allowed).toBe(true);
    const lost = await get(client, `/decisions/${gone}`);
    expect(lost.signalRights).toMatchObject({ allowed: false, reasonCodes: ['SIGNAL_NOT_FOUND'] });
    expect(lost.inputs.scalp).toBeNull();
    await withVenue({ status: 'BLOCKED_BY_TERMS' }, async () => {
      expect((await get(client, `/decisions/${unnamed}`)).inputs.scalp).toBeNull();
    });
    expect(userId).toBeTruthy();
  });

  it('withholds prices when the venue no longer permits showing them', async () => {
    const { client } = await registeredClient(t.app);
    const id = await rejected(client, probabilityEntry({ quantity: '5000' }));
    await withVenue({ status: 'BLOCKED_BY_TERMS' }, async () => {
      const d = await get(client, `/decisions/${id}`);
      expect(d.priceDisplay.allowed).toBe(false);
      expect(d.evaluation).toMatchObject({ book: null, probability: null, sizing: null });
      expect(d.inputs.quantity).toBe('5000'); // the user's own words stay
      // Every check that quotes a price or a figure from which one follows, and no other.
      const withheld = d.checks.filter((c: { detail: string }) => /withheld/.test(c.detail));
      expect(withheld.map((c: Json) => c.code).sort()).toEqual([
        'CAPITAL_AVAILABLE',
        'DEPTH_SUFFICIENT',
        'MARKET_EXPOSURE_LIMIT',
        'MAX_LOSS_LIMIT',
        'NET_EDGE_ABOVE_FLOOR',
        'POSITION_NOTIONAL_LIMIT',
        'SPREAD_WITHIN_LIMIT',
      ]);
    });
  });
});

describe('timeline', () => {
  it('leads to snapshot, evidence, estimate, intent, risk, decision, order, fills, exit and settlement', async () => {
    const { client } = await registeredClient(t.app);
    const market = nextMarket();
    const id = await buy(client, market);
    await exit(client, id, '4');
    const first = await resolve(t, market, 'RESOLVED', 'yes');
    await settle(t);
    await resolve(t, market, 'RESOLVED', 'no', first);
    await settle(t);
    const r = await report(client, id);
    const links = (type: string) =>
      r.timeline
        .filter((e: Json) => e.event_type === type)
        .flatMap((e: { links: { kind: string; id: string }[] }) => e.links);
    const kinds = (type: string) => links(type).map((l: { kind: string }) => l.kind);
    expect(links('TradeReportEntrySnapshotFrozen').map((l: { id: string }) => l.id)).toEqual([
      'snapshot',
      'evidence',
      'estimate',
      'intent',
      'risk',
    ]);
    expect(links('TradeReportCreated')).toEqual([
      { kind: 'DECISION', id: r.preTrade.identification.decisionId },
    ]);
    expect(kinds('TradeReportFirstFill')).toEqual(['ORDER', 'FILL']);
    expect(kinds('TradeReportExitRequested')).toEqual(['DECISION', 'ORDER']);
    expect(kinds('TradeReportPartialExit')).toContain('FILL');
    expect(links('TradeReportSettled')).toContainEqual({ kind: 'SECTION', id: 'settlement' });
    expect(links('TradeReportSettlementCorrected')).toContainEqual({
      kind: 'SECTION',
      id: 'settlement',
    });
    // Every order and fill of the report is reachable, and no link leads to something else.
    const all = r.timeline.flatMap((e: { links: { kind: string; id: string }[] }) => e.links);
    const ids = (kind: string) =>
      [
        ...new Set(all.filter((l: Json) => l.kind === kind).map((l: { id: string }) => l.id)),
      ].sort();
    expect(ids('ORDER')).toEqual(r.execution.orders.map((o: { id: string }) => o.id).sort());
    expect(ids('FILL')).toEqual(r.execution.fills.map((f: { id: string }) => f.id).sort());
    for (const d of ids('DECISION')) await get(client, `/decisions/${d}`);
  });
});

describe('what an export contains', () => {
  /** Every value stored about the account, except those that are meant to be in a report. */
  const secretsOf = async (userId: string, email: string, cookie: string) => {
    const { rows } = await admin.query<{ v: string }>(
      `SELECT password_hash AS v FROM users WHERE id = $1
       UNION ALL SELECT encode(token_hash, 'hex') FROM sessions WHERE user_id = $1
       UNION ALL SELECT encode(token_hash, 'base64') FROM sessions WHERE user_id = $1
       UNION ALL SELECT id::text FROM sessions WHERE user_id = $1
       UNION ALL SELECT id::text FROM portfolios WHERE user_id = $1
       UNION ALL SELECT idempotency_key::text FROM orders WHERE user_id = $1
       UNION ALL SELECT payload->>'jobId' FROM jobs WHERE payload->>'userId' = $1::text AND payload ? 'jobId'`,
      [userId],
    );
    expect(rows.length).toBeGreaterThan(5);
    const token = cookie.split('=')[1]!;
    expect(token.length).toBeGreaterThan(20);
    return [
      userId,
      email,
      PASSWORD,
      token,
      decodeURIComponent(token),
      ...rows.map((r) => r.v),
      'password',
      'token_hash',
      'idempotencyKey',
      'user:',
    ];
  };

  it('no password, session, token, account or internal user id in any export (T17)', async () => {
    const { client, userId, email } = await registeredClient(t.app);
    await allowScalps(client);
    const market = nextMarket();
    const full = await buy(client, market);
    await exit(client, full, '4');
    const first = await resolve(t, market, 'RESOLVED', 'yes');
    await settle(t);
    await resolve(t, market, 'RESOLVED', 'no', first);
    await settle(t);
    const ids = [full];
    for (const strategy of ['PROBABILITY_VALUE', 'PRICE_SCALP'] as const) {
      const r = await (await fromSignal(client, strategy)).post();
      expect(r.statusCode, r.body).toBe(201);
      ids.push(r.json().reportId);
      await exit(client, r.json().reportId);
    }
    const secrets = await secretsOf(userId, email, client.cookie!);
    const urls = [
      '/reports/export.csv',
      ...ids.flatMap((id) => [`/reports/${id}/export.json`, `/reports/${id}/export.csv`]),
    ];
    for (const url of urls) {
      const r = await client.get(url);
      expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
      const text = (r.body + JSON.stringify(r.headers)).toLowerCase();
      for (const s of secrets)
        expect(text.includes(s.toLowerCase()), `${url} contains ${s}`).toBe(false);
    }
    // The page's own data does not name the internal id in the timeline either.
    const view = await report(client, full);
    expect(JSON.stringify(view.timeline)).not.toContain(userId);
    expect(view.timeline.some((e: Json) => e.actor === 'user')).toBe(true);
    expect(JSON.stringify(await get(client, '/decisions'))).not.toContain(userId);
  });

  it('withdrawn venue rights hide the momentum and exit levels of a scalp signal', async () => {
    const { client } = await registeredClient(t.app);
    await allowScalps(client);
    const r = await (await fromSignal(client, 'PRICE_SCALP')).post();
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().reportId;
    const before = (await report(client, id)).preTrade;
    expect(before.marketSignals.momentum).not.toBeNull();
    const venue = before.market.venue;
    const stop = before.conditions.stopLossPrice;
    const ownChecks = ['STOP_BELOW_BID', 'EXIT_DEPTH_SUFFICIENT'];
    expect(before.risk.checks.find((c: Json) => c.code === 'STOP_BELOW_BID').detail).toContain(
      stop,
    );
    expect(before.noTrade.thresholds.map((x: Json) => x.code)).toEqual(
      expect.arrayContaining(ownChecks),
    );
    faults.set(`${before.market.marketId}:${before.market.outcomeId}`, 'NO_BIDS');
    await client.post(`/paper/reports/${id}/exit`, exitRequest({ reason: 'STOP_LOSS' }));
    faults.clear();
    const planned = async () =>
      (await report(client, id)).postTrade.analysis.find((f: string) => f.startsWith('Exit on'));
    expect(await planned()).toContain(`planned stop ${stop}`);
    await withVenue(
      { status: 'BLOCKED_BY_TERMS' },
      async () => {
        expect(await planned()).toMatch(/^Exit on \w+ \(STOP_LOSS\)/);
        expect(await planned()).not.toContain('planned');
        const s = (await report(client, id)).preTrade;
        for (const code of ownChecks) {
          expect(s.risk.checks.find((c: Json) => c.code === code).detail).toMatch(/withheld/);
          expect(s.noTrade.thresholds.map((x: Json) => x.code)).not.toContain(code);
          expect(s.unavailable.map((u: Json) => u.field)).toContain(`noTrade.${code}`);
        }
        const d = await get(client, `/decisions/${r.json().decisionId}`);
        for (const code of ownChecks)
          expect(d.checks.find((c: Json) => c.code === code).detail).toMatch(/withheld/);
        expect(s.marketSignals).toEqual({ momentum: null, volatility: null });
        expect(s.expectedValue.scalp).toBeNull();
        expect(s.conditions).toMatchObject({ takeProfitPrice: null, stopLossPrice: null });
        expect(
          s.unavailable.find((u: Json) => u.field === 'marketSignals.momentum').reason,
        ).toMatch(/withheld/);
        expect((await client.get(`/reports/${id}/export.json`)).statusCode).toBe(403);
      },
      venue,
    );
  });

  it('withdrawn venue rights hide what the checks say about the stop of a probability signal', async () => {
    const { client } = await registeredClient(t.app);
    const r = await (await fromSignal(client, 'PROBABILITY_VALUE')).post();
    expect(r.statusCode, r.body).toBe(201);
    const { reportId, decisionId } = r.json();
    const codes = ['STOP_BELOW_BID', 'EXIT_DEPTH_SUFFICIENT', 'STOP_LOSS_WITHIN_PLAN'];
    const venue = (await report(client, reportId)).preTrade.market.venue;
    const seen = async (withheld: boolean) => {
      const s = (await report(client, reportId)).preTrade;
      const d = await get(client, `/decisions/${decisionId}`);
      for (const code of codes) {
        for (const checks of [s.risk.checks, d.checks]) {
          const { detail } = checks.find((c: Json) => c.code === code);
          expect(/withheld/.test(detail), `${code} ${detail}`).toBe(withheld);
        }
        const listed = s.noTrade.thresholds.some((x: Json) => x.code === code);
        expect(listed, code).toBe(!withheld);
      }
    };
    await seen(false);
    await withVenue({ status: 'BLOCKED_BY_TERMS' }, () => seen(true), venue);
  });

  it('has a fixed set of parts, so a new one cannot appear unnoticed', async () => {
    const { client } = await registeredClient(t.app);
    const id = await buy(client, nextMarket());
    await exit(client, id, '4');
    const e = await get(client, `/reports/${id}/export.json`);
    expect(Object.keys(e).sort()).toEqual([
      'execution',
      'exportFormatVersion',
      'exportedAt',
      'integrity',
      'postTrade',
      'preTrade',
      'redactions',
      'report',
      'signalRights',
      'timeline',
    ]);
    expect(Object.keys(e.preTrade).sort()).toEqual(Object.keys((await stored(id)).snapshot).sort());
    const payload = new Set(e.timeline.flatMap((x: { payload: Json }) => Object.keys(x.payload)));
    for (const key of ['userId', 'portfolioId', 'jobId', 'correlationId', 'idempotencyKey'])
      expect(payload, key).not.toContain(key);
    expect(e.preTrade.identification.userId).toBe('REDACTED');
    // The integrity claim is about the stored snapshot, which the export states it has altered.
    expect(e.redactions).toEqual(['preTrade.identification.userId', 'timeline[].actor']);
  });

  it('the CSV of one report names the source and class of its data', async () => {
    const { client } = await registeredClient(t.app);
    const id = await buy(client, nextMarket());
    const lines = (await client.get(`/reports/${id}/export.csv`)).body.trim().split('\r\n');
    expect(lines[0]).toMatch(/,venue,source,data_class$/);
    const { bookProvenance } = (await report(client, id)).preTrade.liquidity;
    expect(lines[1]!.split(',').slice(-3)).toEqual(['mock', bookProvenance.source, 'SYNTHETIC']);
  });

  it('withdrawn signal rights hide every signal-derived field, the new ones included (T17)', async () => {
    const { client } = await registeredClient(t.app);
    const r = await (await fromSignal(client, 'PROBABILITY_VALUE')).post();
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().reportId;
    // An automated exit quotes the signal's target price in its note.
    await admin.query(
      `INSERT INTO trade_report_events (report_id, sequence, event_type, phase, payload, actor)
       SELECT $1, max(sequence) + 1, 'TradeReportExitRequested', 'EXECUTION', $2, 'system:signal-exit-monitor'
         FROM trade_report_events WHERE report_id = $1`,
      [id, JSON.stringify({ note: 'bid 0.7 ≥ target 0.6543', initiatedBy: 'system:monitor' })],
    );
    const before = (await report(client, id)).preTrade;
    expect(before.alternativeSide.netEv).not.toBeNull();
    const url = `/reports/${id}/export.json`;
    expect((await client.get(url)).body).toContain('0.6543');
    const cases = [
      { patch: { status: 'BLOCKED_BY_TERMS' as const }, read: [`/reports/${id}`, url] },
      {
        patch: { purposes: granted[0]!.purposes.filter((p) => p !== 'EXPORT') },
        read: [url],
      },
    ];
    for (const { patch, read } of cases)
      await withoutSources(patch, async () => {
        for (const u of read) {
          const body = await get(client, u);
          const s = body.preTrade;
          expect(body.signalRights.allowed).toBe(false);
          expect(s.marketSignals).toEqual({ momentum: null, volatility: null });
          expect(s.alternativeSide).toMatchObject({
            bestAsk: before.alternativeSide.bestAsk, // the venue's own price stays
            probability: null,
            netEv: null,
            netEvPerUnit: null,
          });
          expect(s.noTrade.thresholds.map((x: Json) => x.code)).not.toContain(
            'NET_EDGE_ABOVE_FLOOR',
          );
          const withheld = s.unavailable.filter((x: { reason: string }) =>
            /withheld/.test(x.reason),
          );
          expect(withheld.map((x: Json) => x.field)).toEqual(
            expect.arrayContaining(['marketSignals.momentum', 'alternativeSide.netEv']),
          );
          const missing = s.unavailable.map((x: Json) => x.field);
          expect(missing, 'each missing field is listed once').toEqual([...new Set(missing)]);
          const text = JSON.stringify(body);
          for (const secret of [
            before.alternativeSide.netEv,
            before.alternativeSide.probability.value,
            before.expectedValue.netEv,
            '0.6543',
          ])
            expect(text, `${u}: ${secret}`).not.toContain(`"${secret}"`);
          expect(text).not.toContain('0.6543');
          expect(body.integrity.status).toBe('VERIFIED');
        }
      });
  });
});

describe('snapshot version 2', () => {
  /** A field is either there or listed as unavailable with a reason (A11). */
  const presentOrExplained = (s: Body, fields: string[]) => {
    for (const f of fields) {
      const value = f.split('.').reduce((o: Body, k) => o?.[k], s);
      const why = s.unavailable.find((u: { field: string }) => u.field === f)?.reason;
      const there = value !== null && value !== undefined;
      expect(there || !!why, `${f} is neither recorded nor explained`).toBe(true);
      expect(there && !!why, `${f} is recorded and called unavailable`).toBe(false);
    }
  };
  const COMMON = [
    'liquidity.bestAsk',
    'liquidity.spread',
    'liquidity.asksTop',
    'exitBuffer',
    'marketSignals.momentum',
    'marketSignals.volatility',
    'alternativeSide',
    'noTrade.thresholds',
    'conditions.stop',
  ];

  it('a probability trade records every SYN-53 field (53.1, 53.6)', async () => {
    const { client } = await registeredClient(t.app);
    const { reportId } = await entered(client, probabilityEntry());
    const r = await report(client, reportId);
    const s = r.preTrade;
    expect(s.schemaVersion).toBe('tdr-snapshot-v2');
    expect(s.versions.snapshotSchema).toBe('tdr-snapshot-v2');
    expect(r.integrity).toMatchObject({ status: 'VERIFIED', schemaVersion: 'tdr-snapshot-v2' });
    // Estimate, uncertainty, evidence, contrary evidence, price, gross edge, net EV, invalidation.
    expect(s.estimatedProbability).toMatchObject({
      value: '0.60',
      uncertaintyLow: '0.50',
      uncertaintyHigh: '0.70',
      source: 'USER_ESTIMATE',
    });
    expect(s.research.evidence).toHaveLength(1);
    expect(s.rationale.reasonsAgainst).toEqual(['Government retains majority']);
    expect(s.order.expectedAveragePrice).toMatch(/^0\.\d+$/);
    expect(s.expectedValue.grossEdgePerUnit).toMatch(/^\d/);
    expect(s.expectedValue.netEv).toMatch(/^\d/);
    expect(s.conditions.stop).toBe('Exit if price falls below 0.30');
    presentOrExplained(s, [
      ...COMMON,
      'estimatedProbability.value',
      'expectedValue.netEv',
      'alternativeSide.netEv',
    ]);

    // The other side: its own book, the same quantity, one minus the estimate.
    const other = s.alternativeSide;
    const book = await provider.getOrderBook('mock-arvenia-election-2027', 'no');
    expect(other).toMatchObject({
      outcomeId: 'no',
      bookSnapshotId: book.snapshotId,
      bestAsk: book.asks[0]!.price,
      requestedQuantity: '100',
      probability: { value: '0.4', basis: '1 − your estimate' },
    });
    const paid = dec(other.executableAveragePrice).times(dec(other.executableQuantity));
    const ev = dec('0.4')
      .times(dec(other.executableQuantity))
      .minus(paid)
      .minus(other.expectedFees);
    expect(dec(other.netEv).minus(ev).abs().lessThan('0.000001')).toBe(true);

    // No trade: the same limits the risk service passed, with what was left of each.
    const passed = new Set(s.risk.checks.map((c: { code: string }) => c.code));
    expect(s.noTrade.thresholds.length).toBeGreaterThanOrEqual(9);
    for (const x of s.noTrade.thresholds) {
      expect(passed, x.code).toContain(x.code);
      expect(dec(x.margin).isNegative(), JSON.stringify(x)).toBe(false);
    }
    const edge = s.noTrade.thresholds.find((x: Json) => x.code === 'NET_EDGE_ABOVE_FLOOR');
    expect(edge.actual).toBe(s.expectedValue.netEvPerFilledUnit);
  });

  it('a manual scalp without a forecast never implies a resolution probability (53.2, 53.3, 53.5)', async () => {
    const { client } = await registeredClient(t.app);
    await allowScalps(client);
    const { reportId } = await entered(client, scalpEntry());
    const s = (await report(client, reportId)).preTrade;
    expect(s.estimatedProbability).toMatchObject({ value: null, uncertaintyLow: null });
    expect(s.expectedValue).toMatchObject({ netEv: null, breakEvenProbability: null });
    expect(s.expectedValue.scalp.finalOutcomeProbability).toBeNull();
    expect(s.alternativeSide).toMatchObject({ probability: null, netEv: null, netEvPerUnit: null });
    expect(s.alternativeSide.bestAsk).toMatch(/^0\.\d+$/);
    presentOrExplained(s, [
      ...COMMON,
      'expectedValue.scalp.netAtTarget',
      'expectedValue.scalp.immediateExitNet',
      'conditions.takeProfitPrice',
      'costs.maxLoss',
      'liquidity.bidsTop',
      'conditions.stopLossPrice',
      'conditions.maxHoldSeconds',
    ]);
    expect(s.unavailable.map((u: Json) => u.field)).toContain('estimatedProbability');
    expect(s.conditions).toMatchObject({
      takeProfitPrice: '0.55',
      stopLossPrice: '0.38',
      maxHoldSeconds: 3600,
    });
    const { riskPolicy } = await get(client, '/settings');
    const close = Date.parse(s.market.closeTime);
    expect(s.exitBuffer).toEqual({
      seconds: riskPolicy.scalpResolutionBufferSeconds,
      policyId: riskPolicy.policyId,
      policyVersion: riskPolicy.version,
      marketClosesAt: new Date(close).toISOString(),
      latestAllowedExitAt: new Date(
        close - riskPolicy.scalpResolutionBufferSeconds * 1000,
      ).toISOString(),
      plannedLatestExitAt: new Date(now().getTime() + 3_600_000).toISOString(),
    });
    // The policy changes later; the report keeps the buffer it was decided under.
    const { policyId: _p, version: _v, ...policy } = riskPolicy;
    const put = await client.put('/settings/risk-policy', {
      ...policy,
      scalpResolutionBufferSeconds: 7200,
    });
    expect(put.statusCode, put.body).toBe(200);
    expect((await report(client, reportId)).preTrade.exitBuffer).toEqual(s.exitBuffer);
  });

  it('a signal scalp records the momentum of its signal, with unit and source', async () => {
    const { client } = await registeredClient(t.app);
    await allowScalps(client);
    const signal = await fromSignal(client, 'PRICE_SCALP');
    const r = await signal.post();
    expect(r.statusCode, r.body).toBe(201);
    const s = (await report(client, r.json().reportId)).preTrade;
    expect(s.marketSignals.momentum).toEqual({
      value: signal.momentum,
      unit: 'TICKS',
      source: expect.stringContaining(signal.signal_id),
    });
    presentOrExplained(s, COMMON);
    expect(s.marketSignals.volatility).toBeNull();
    expect(s.alternativeSide.probability).toBeNull();
  });

  it('a signal entry values the other side with the cautious end of the model band', async () => {
    const { client } = await registeredClient(t.app);
    const r = await (await fromSignal(client, 'PROBABILITY_VALUE')).post();
    expect(r.statusCode, r.body).toBe(201);
    const s = (await report(client, r.json().reportId)).preTrade;
    expect(dec(s.alternativeSide.probability.value).toFixed()).toBe(
      dec('1').minus(s.estimatedProbability.uncertaintyHigh).toFixed(),
    );
    expect(s.unavailable.map((u: Json) => u.field)).not.toContain('versions.probabilityModel');
  });

  it.each([
    ['ERROR', /could not be read/],
    ['HANG', /could not be read/],
    ['STALE', /too old/],
    ['NO_ASKS', /Nobody was offering/],
    ['WRONG_BOOK', /different outcome/],
    ['MALFORMED', /not valid/],
  ] as const)('the other book: %s → the trade goes ahead, the field says why', async (f, why) => {
    const { client } = await registeredClient(t.app);
    const market = nextMarket();
    faults.set(`${market}:no`, f);
    try {
      const s = (await report(client, await buy(client, market))).preTrade;
      expect(s.alternativeSide).toBeNull();
      expect(s.unavailable.find((u: Json) => u.field === 'alternativeSide').reason).toMatch(why);
    } finally {
      faults.delete(`${market}:no`);
    }
  });

  it('the other book adds no check and no reason to refuse a trade', async () => {
    const { client } = await registeredClient(t.app);
    const market = nextMarket();
    const decide = async () => {
      const id = await rejected(client, probabilityEntry({ marketId: market, quantity: '90000' }));
      const { checks, reasonCodes } = await get(client, `/decisions/${id}`);
      return { checks, reasonCodes };
    };
    const normal = await decide();
    faults.set(`${market}:no`, 'ERROR');
    try {
      expect(await decide()).toEqual(normal);
    } finally {
      faults.delete(`${market}:no`);
    }
  });
});

describe('reports stored before version 2', () => {
  it.each(['probability', 'scalp', 'signal'] as const)(
    'a stored v1 %s report verifies, opens and exports with the hash it always had (T18)',
    async (kind) => {
      const { client, userId } = await registeredClient(t.app);
      const f = V1[kind];
      expect(f.schemaVersion).toBe('tdr-snapshot-v1');
      expect(verifySnapshotIntegrity(f.snapshot, f.hash, f.hash).status).toBe('VERIFIED');
      expect(DecisionSnapshot.parse(f.snapshot)).toEqual(f.snapshot); // nothing dropped or added
      storeAs = f;
      const id = await buy(client, nextMarket());
      const r = await report(client, id);
      expect(r.integrity).toMatchObject({
        status: 'VERIFIED',
        storedHash: f.hash,
        recomputedHash: f.hash,
        schemaVersion: 'tdr-snapshot-v1',
      });
      expect(r.preTrade).toEqual(f.snapshot);
      const e = await get(client, `/reports/${id}/export.json`);
      expect(e.integrity).toEqual(r.integrity);
      expect(e.preTrade).toEqual({
        ...f.snapshot,
        identification: { ...(f.snapshot.identification as Json), userId: 'REDACTED' },
      });
      expect((await client.get(`/reports/${id}/export.csv`)).statusCode).toBe(200);
      expect((await stored(id)).snapshot).toEqual(f.snapshot); // reading never upgrades it
      expect(userId).toBeTruthy();
    },
  );

  it('a v1 report cannot carry v2 fields unnoticed, and an unknown version is refused', () => {
    const { snapshot, hash } = V1.probability;
    const forged = { ...snapshot, exitBuffer: null };
    expect(verifySnapshotIntegrity(forged, hash, hash).status).toBe('MISMATCH');
    expect(
      DecisionSnapshot.safeParse({ ...snapshot, schemaVersion: 'tdr-snapshot-v3' }).success,
    ).toBe(false);
    expect(
      DecisionSnapshot.safeParse({ ...snapshot, schemaVersion: 'tdr-snapshot-v2' }).success,
    ).toBe(false);
  });
});

describe('later changes', () => {
  it('nothing that happens afterwards changes what a report says was known', async () => {
    const { client } = await registeredClient(t.app);
    const market = nextMarket();
    const id = await buy(client, market);
    const frozen = await stored(id);
    const same = async () => {
      const r = await report(client, id);
      expect(r.preTrade).toEqual(frozen.snapshot);
      expect(r.integrity).toMatchObject({
        status: 'VERIFIED',
        recomputedHash: frozen.snapshot_hash,
      });
      expect(await stored(id)).toEqual(frozen);
      return r;
    };
    faults.set(market, 'THIN');
    faults.set(`${market}:no`, 'ERROR');
    await same(); // the market moved
    faults.delete(market);
    faults.delete(`${market}:no`);
    await admin.query(
      `UPDATE markets SET category = 'renamed', question = 'other?' WHERE market_id = $1`,
      [market],
    );
    await exit(client, id, '4');
    await same();
    const first = await resolve(t, market, 'RESOLVED', 'yes');
    await settle(t);
    const won = await same();
    await resolve(t, market, 'RESOLVED', 'no', first);
    await settle(t);
    const lost = await same();
    // Only the part after the trade changed: 6 contracts paid 1 each, then 0.
    const diff = dec(won.postTrade.realizedPnl).minus(lost.postTrade.realizedPnl);
    expect(toDecimalString(diff)).toBe('6');
    expect(lost.postTrade.settlement.correctionsRealizedPnl).toBe('-6');
  });

  it('a settlement during the read is either all in the report or not in it at all', async () => {
    const paused = pausingDb('reports');
    const reader = await makeApp({ now, provider, universe, env, db: paused.db });
    try {
      const { client } = await registeredClient(t.app);
      const mine = new Client(reader.app);
      mine.cookie = client.cookie;
      const market = nextMarket();
      const id = await buy(client, market);
      const facts = (r: Body) => [
        r.report.status,
        r.postTrade.position.status,
        r.postTrade.settlement.records.length,
        r.timeline.some((e: Json) => e.event_type === 'TradeReportSettled'),
      ];
      let settled = false;
      paused.pauseOnce(async () => {
        await resolve(t, market, 'RESOLVED', 'yes');
        await settle(t);
        settled = true;
      });
      expect(facts(await report(mine, id))).toEqual(['OPEN', 'OPEN', 0, false]);
      expect(settled).toBe(true);
      expect(facts(await report(mine, id))).toEqual(['SETTLED', 'CLOSED', 1, true]);
    } finally {
      await reader.close();
      await paused.end();
    }
  });

  it('v1 and v2 reports together reconcile by portfolio, venue, market, strategy and version', async () => {
    const { client } = await registeredClient(t.app);
    await allowScalps(client);
    const markets = [nextMarket(), nextMarket(), nextMarket(), nextMarket()];
    const ids: string[] = [];
    for (const [i, m] of markets.entries()) {
      if (i % 2) storeAs = V1.probability;
      ids.push(await buy(client, m));
    }
    ids.push((await entered(client, scalpEntry())).reportId);
    for (const s of ['PROBABILITY_VALUE', 'PRICE_SCALP'] as const) {
      const r = await (await fromSignal(client, s)).post();
      expect(r.statusCode, r.body).toBe(201);
      ids.push(r.json().reportId);
    }
    await exit(client, ids[0]!, '3');
    await exit(client, ids[1]!);
    const first = await resolve(t, markets[2]!, 'RESOLVED', 'yes');
    await resolve(t, markets[3]!, 'VOID', null);
    await settle(t);
    await resolve(t, markets[2]!, 'RESOLVED', 'no', first);
    await settle(t);

    const versions = await Promise.all(ids.map(async (id) => (await stored(id)).schema_version));
    expect(new Set(versions)).toEqual(new Set(['tdr-snapshot-v1', 'tdr-snapshot-v2']));

    const p = await get(client, '/portfolio?breakdown=true');
    const history = await get(client, '/reports?limit=200');
    const details = await Promise.all(ids.map((id) => report(client, id)));
    const add = (xs: string[]) => toDecimalString(xs.reduce((a, x) => a.plus(dec(x)), ZERO));
    const { totals } = history;
    expect(totals.reports).toBe(ids.length);
    // The reports themselves, opened one by one, add up to the history and to the portfolio.
    expect(add(details.map((r) => r.postTrade.realizedPnl))).toBe(totals.realizedPnl);
    expect(add(details.map((r) => r.postTrade.feesPaid))).toBe(totals.feesPaid);
    expect(add(details.map((r) => r.postTrade.settlement.correctionsRealizedPnl))).toBe(
      totals.corrections,
    );
    const groups: [string, Body[]][] = [
      ['venue', p.breakdown.venue],
      ['market', p.breakdown.market],
      ['strategy', p.breakdown.strategy],
      ['version', p.breakdown.strategy.flatMap((g: Body) => g.versions)],
    ];
    for (const [name, g] of groups) {
      const sum = (k: string) => add(g.map((x) => x[k]));
      expect(sum('realizedPnl'), name).toBe(totals.realizedPnl);
      expect(sum('feesPaid'), name).toBe(totals.feesPaid);
      expect(sum('corrections'), name).toBe(totals.corrections);
      expect(sum('openCostBasis'), name).toBe(totals.openCostBasis);
      expect(sum('unrealizedPnl'), name).toBe(p.unrealizedPnl.value);
      expect(sum('netPnl'), name).toBe(p.netPnl);
      expect(
        g.reduce((a, x) => a + x.reports, 0),
        name,
      ).toBe(ids.length);
    }
    expect(groups[2]![1].length).toBeGreaterThanOrEqual(4);
  });
});
