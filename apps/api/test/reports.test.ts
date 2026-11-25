import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csvCell } from '../src/reports/csv';
import {
  adminPool,
  count,
  exitRequest,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

let t: TestContext;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

describe('report retrieval and history', () => {
  it('lists, filters and paginates the user’s reports', async () => {
    const { client } = await registeredClient(t.app);
    const a = (await client.post('/paper/entries', probabilityEntry())).json();
    await client.post(
      '/paper/entries',
      probabilityEntry({
        marketId: 'mock-scb-rate-cut-mar-2027',
        limitPrice: '0.70',
        probability: {
          value: '0.75',
          source: 'USER_ESTIMATE',
          uncertaintyLow: null,
          uncertaintyHigh: null,
        },
      }),
    );
    await client.post(`/paper/reports/${a.reportId}/exit`, exitRequest());
    const all = (await client.get('/reports')).json().items;
    expect(all).toHaveLength(2);
    expect(all.every((r: { label: string }) => r.label === 'PAPER / SIMULATED')).toBe(true);
    expect(
      (await client.get('/reports?status=CLOSED'))
        .json()
        .items.map((r: { reportId: string }) => r.reportId),
    ).toEqual([a.reportId]);
    expect(
      (await client.get('/reports?marketId=mock-scb-rate-cut-mar-2027')).json().items,
    ).toHaveLength(1);
    expect((await client.get('/reports?limit=1&offset=1')).json().items).toHaveLength(1);
    expect((await client.get('/reports?status=NOPE')).statusCode).toBe(400);
  });

  it('separates pre-trade estimates, execution records and post-trade facts', async () => {
    const { client } = await registeredClient(t.app);
    const e = (await client.post('/paper/entries', probabilityEntry())).json();
    const r = (await client.get(`/reports/${e.reportId}`)).json();
    expect(Object.keys(r)).toEqual([
      'report',
      'integrity',
      'signalRights', // null for workspace trades; current rights for signal-derived content otherwise
      'preTrade',
      'execution',
      'postTrade',
      'timeline',
    ]);
    expect(r.signalRights).toBeNull();
    expect(
      r.timeline
        .filter((x: { phase: string }) => x.phase === 'PRE_TRADE')
        .map((x: { event_type: string }) => x.event_type),
    ).toEqual(['TradeReportCreated', 'TradeReportEntrySnapshotFrozen']);
    expect(r.postTrade.thesisOutcome).toBe('INCONCLUSIVE');
    expect(r.postTrade.analysisMethod).toMatch(/no generated narrative/);
    expect(r.report.narrativeStatus).toBe('NOT_REQUESTED');
    expect(r.execution.fills.every((f: { simulated: boolean }) => f.simulated)).toBe(true);
  });

  it('the API detects a tampered snapshot, including an injected field (integrity MISMATCH)', async () => {
    const { client } = await registeredClient(t.app);
    const untouched = (await client.post('/paper/entries', probabilityEntry())).json();
    const altered = (await client.post('/paper/entries', probabilityEntry())).json();
    const injected = (await client.post('/paper/entries', probabilityEntry())).json();
    // Only an OWNER can bypass the append-only trigger (the runtime role cannot; see db.test.ts).
    // Simulate such an out-of-band modification and prove the report endpoint flags it.
    const admin = adminPool();
    try {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(
          'ALTER TABLE trade_report_versions DISABLE TRIGGER trade_report_versions_append_only',
        );
        await c.query(
          `UPDATE trade_report_versions SET snapshot = jsonb_set(snapshot, '{rationale,summary}', '"rewritten after the fact"') WHERE report_id = $1`,
          [altered.reportId],
        );
        await c.query(
          `UPDATE trade_report_versions SET snapshot = snapshot || '{"injected": "added later"}'::jsonb WHERE report_id = $1`,
          [injected.reportId],
        );
        await c.query(
          'ALTER TABLE trade_report_versions ENABLE TRIGGER trade_report_versions_append_only',
        );
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    } finally {
      await admin.end();
    }
    expect((await client.get(`/reports/${untouched.reportId}`)).json().integrity.status).toBe(
      'VERIFIED',
    );
    const a = (await client.get(`/reports/${altered.reportId}`)).json();
    expect(a.integrity.status).toBe('MISMATCH');
    expect(a.integrity.reason).toMatch(/does not match/);
    // Schema parsing strips unknown keys; the hash must still catch the injected one.
    expect((await client.get(`/reports/${injected.reportId}`)).json().integrity.status).toBe(
      'MISMATCH',
    );
  });
});

describe('exports', () => {
  it('exports JSON with the internal user id redacted and records the export', async () => {
    const { client, userId } = await registeredClient(t.app);
    const e = (await client.post('/paper/entries', probabilityEntry())).json();
    const res = await client.get(`/reports/${e.reportId}/export.json`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
    const body = res.json();
    expect(body.exportFormatVersion).toBe('tdr-export-v1');
    expect(body.preTrade.identification.userId).toBe('REDACTED');
    expect(res.body).not.toContain(userId);
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM trade_report_exports WHERE user_id = $1 AND format = 'JSON'`,
        [userId],
      ),
    ).toBe(1);
  });

  it('exports CSV of fills and of history', async () => {
    const { client } = await registeredClient(t.app);
    const e = (await client.post('/paper/entries', probabilityEntry())).json();
    const csv = await client.get(`/reports/${e.reportId}/export.csv`);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = csv.body.trim().split('\r\n');
    expect(lines[0]).toMatch(/^report_id,label,record_type/);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines[1]).toContain('PAPER / SIMULATED');
    const hist = await client.get('/reports/export.csv');
    expect(hist.body.trim().split('\r\n')).toHaveLength(2);
  });

  it('neutralises spreadsheet formula injection but keeps negative numbers', () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('+cmd')).toBe(`"'+cmd"`);
    expect(csvCell('-2.43')).toBe('-2.43');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
  });
});

describe('settings and versioned risk policy', () => {
  it('creates a new policy version; earlier reports keep the version they were decided under', async () => {
    const { client } = await registeredClient(t.app);
    const before = (await client.post('/paper/entries', probabilityEntry())).json();
    const s = (await client.get('/settings')).json();
    expect(s.executionMode).toEqual({
      mode: 'PAPER',
      liveTradingAvailable: false,
      note: 'Live trading is not part of this release.',
    });
    const { policyId: _p, version: _v, ...policy } = s.riskPolicy;
    const upd = await client.put('/settings/risk-policy', { ...policy, maxSpread: '0.03' });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().version).toBe(2);
    const old = (await client.get(`/reports/${before.reportId}`)).json();
    expect(old.preTrade.risk.policyVersion).toBe(1);
  });

  it('validates risk policy bounds', async () => {
    const { client } = await registeredClient(t.app);
    const {
      policyId: _p,
      version: _v,
      ...policy
    } = (await client.get('/settings')).json().riskPolicy;
    expect(
      (await client.put('/settings/risk-policy', { ...policy, maxSpread: '2' })).statusCode,
    ).toBe(400);
    expect(
      (
        await client.put('/settings/risk-policy', {
          ...policy,
          maxLossPerTrade: '999',
          maxPositionNotional: '10',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await client.put('/settings/risk-policy', { ...policy, maxPositionNotional: 500 }))
        .statusCode,
    ).toBe(400); // numbers rejected for money
  });

  it('updates preferences with validation', async () => {
    const { client } = await registeredClient(t.app);
    expect(
      (
        await client.put('/settings/preferences', {
          displayName: 'Trader',
          timezone: 'Africa/Lagos',
          defaultTimeInForce: 'FOK',
          emailNotifications: false,
        })
      ).statusCode,
    ).toBe(200);
    expect((await client.get('/settings')).json().preferences.timezone).toBe('Africa/Lagos');
    expect(
      (
        await client.put('/settings/preferences', {
          displayName: 'x',
          timezone: 'Mars/Base',
          defaultTimeInForce: 'IOC',
          emailNotifications: true,
        })
      ).statusCode,
    ).toBe(400);
  });
});

describe('markets, venues and portfolio', () => {
  it('labels synthetic data and exposes the venue registry with fail-closed rights', async () => {
    const { client } = await registeredClient(t.app);
    const markets = (await client.get('/markets')).json().items;
    // 7 base fixtures + 5 threshold fixtures on `mock` + 3 on the second synthetic venue `mock_alt`.
    expect(markets.length).toBe(15);
    expect(new Set(markets.map((m: { venue: string }) => m.venue))).toEqual(
      new Set(['mock', 'mock_alt']),
    );
    expect(markets.every((m: { dataNotice: string }) => /SIMULATED DATA/.test(m.dataNotice))).toBe(
      true,
    );
    const detail = (await client.get('/markets/mock-arvenia-election-2027')).json();
    expect(Object.keys(detail.books)).toEqual(['yes', 'no']);
    expect((await client.get('/markets/does-not-exist')).statusCode).toBe(404);
    expect(
      (await client.get('/markets/mock-arvenia-election-2027/history?minutes=30')).json().points,
    ).toHaveLength(31);
    const venues = (await client.get('/venues')).json().items;
    const byId = Object.fromEntries(venues.map((v: { venue: string }) => [v.venue, v]));
    for (const v of ['polymarket', 'kalshi', 'opinion', 'predict_fun', 'sx_bet', 'robinhood']) {
      expect(byId[v].dataRights.customerDisplay.outcome).not.toBe('ALLOW');
      expect(byId[v].executionEligible).toBe(false);
    }
    expect(byId.robinhood.role).toBe('RESEARCH_MONITORING_ONLY');
  });

  it('portfolio reports cash, realized and estimated unrealized P&L separately', async () => {
    const { client } = await registeredClient(t.app);
    await client.post('/paper/entries', probabilityEntry());
    const p = (await client.get('/portfolio')).json();
    expect(p.label).toBe('PAPER / SIMULATED');
    expect(p.positions).toHaveLength(1);
    expect(p.positions[0].mark.kind).toBe('ESTIMATE');
    expect(p.unrealizedPnl.method).toMatch(/estimate/);
    expect(p.recentLedger.some((l: { entry_type: string }) => l.entry_type === 'FEE')).toBe(true);
  });
});
