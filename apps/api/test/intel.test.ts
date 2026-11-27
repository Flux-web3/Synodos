import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syntheticBars, syntheticObservedValue } from '@synodos/venues';
import type { SimulationResult } from '@synodos/domain';
import type { Tx } from '../src/db/pool';
import { PaperExecutionEngine, type ExecutionPort } from '../src/trading/execution';
import { TradeReportRepository, type EntryReportRecord } from '../src/trading/repository';
import { deliverAlert } from '../src/intel/alerts';
import { claimJobs, enqueueJob, runWorkerOnce } from '../src/intel/jobs';
import { LookAheadError, runReplay, settlePropositions } from '../src/intel/settlement';
import { deterministicUuid } from '../src/intel/signalPaper';
import { setKillSwitch } from '../src/intel/controls';
import {
  adminPool,
  count,
  makeApp,
  probabilityEntry,
  registeredClient,
  type TestContext,
} from './helpers';

/**
 * Signal-to-paper loop on SYNTHETIC data, end to end through the real database, job outbox, HTTP API
 * and paper path. One mutable clock drives every step; tests run in order and share state on purpose.
 */

class SpyExecution implements ExecutionPort {
  readonly mode = 'PAPER' as const;
  calls = 0;
  private readonly inner = new PaperExecutionEngine();
  execute(args: Parameters<ExecutionPort['execute']>[0]): Promise<SimulationResult> {
    this.calls += 1;
    return this.inner.execute(args);
  }
}

const T0 = new Date('2026-11-22T12:00:30Z');
let now = new Date(T0);
let t: TestContext;
const spy = new SpyExecution();

beforeAll(async () => {
  t = await makeApp({ now: () => now, execution: spy });
});
afterAll(async () => {
  await t.db.query(
    `UPDATE system_controls SET engaged = false, reason = '' WHERE key = 'KILL_SWITCH'`,
  );
  await t.close();
});

async function signalRow(propositionId: string, strategy: string, outcomeId: string) {
  const { rows } = await t.db.query(
    `SELECT s.signal_id, s.state, s.current_version FROM signals s JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
      WHERE s.proposition_id = $1 AND s.strategy = $2 AND s.outcome_id = $3 AND (v.content->>'expiresAt')::timestamptz > $4
      ORDER BY s.created_at DESC LIMIT 1`,
    [propositionId, strategy, outcomeId, now.toISOString()],
  );
  return rows[0] as { signal_id: string; state: string; current_version: number } | undefined;
}
async function actions(signalId: string, version: number) {
  const { rows } = await t.db.query(
    `SELECT action_id, venue_id, listing_id, status, match_grade, plan FROM signal_venue_actions WHERE signal_id = $1 AND version = $2 ORDER BY venue_id`,
    [signalId, version],
  );
  return rows as {
    action_id: string;
    venue_id: string;
    listing_id: string;
    status: string;
    match_grade: string;
    plan: Record<string, any>;
  }[];
}

let valueSignal: { signal_id: string; current_version: number };
let mockAction: { action_id: string; plan: Record<string, any> };

describe('signal pipeline (synthetic)', () => {
  it('ingests, generates and records signals with per-venue actions; nothing fails', async () => {
    const r = await t.app.intel.runNow();
    expect(r).not.toBeNull();
    expect(r!.failed).toBe(0);
    expect(r!.succeeded).toBeGreaterThanOrEqual(4);
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM market_observations WHERE instrument_id = 'mck-index'`,
      ),
    ).toBe(288);
    // Exchange Z rights are UNKNOWN: its data is never ingested (fail closed).
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM market_observations WHERE instrument_id = 'syn-spot-z'`,
      ),
    ).toBe(0);
  });

  it('prices each venue from its own book and fee schedule (venue isolation)', async () => {
    const s = await signalRow('prop-mck-gte-1550-2027-03-31', 'PROBABILITY_VALUE', 'yes');
    expect(s?.state).toBe('ENTRY_TRIGGERED');
    valueSignal = s!;
    const acts = await actions(s!.signal_id, s!.current_version);
    expect(acts.map((a) => [a.venue_id, a.match_grade, a.status])).toEqual([
      ['mock', 'EXACT', 'ACTIONABLE'],
      ['mock_alt', 'EQUIVALENT', 'ACTIONABLE'],
    ]);
    const [m, alt] = acts;
    mockAction = m!;
    expect(m!.plan.costs.feeScheduleId).not.toBe(alt!.plan.costs.feeScheduleId);
    expect(m!.plan.source.snapshotId).toMatch(/^mock:syn-mck-1550-mar27:yes:/);
    expect(alt!.plan.source.snapshotId).toMatch(/^mock_alt:alt-mck-1550-mar27:yes:/);
    expect(m!.plan.entry.bestAskAtGeneration).not.toBe(alt!.plan.entry.bestAskAtGeneration);
    expect(m!.plan.userEligibility).toBe('UNKNOWN');
    expect(m!.plan.orderExecutability).toBe('NOT_AVAILABLE_IN_MVP');
  });

  it('RELATED and UNVERIFIED listings never carry an actionable plan (app and DB)', async () => {
    const lt = await signalRow('prop-mck-lt-1300-2027-03-31', 'PROBABILITY_VALUE', 'no');
    const acts = await actions(lt!.signal_id, lt!.current_version);
    const related = acts.find((a) => a.match_grade === 'RELATED')!;
    expect(related.status).toBe('NO_TRADE');
    expect(related.plan.reasonCodes).toContain('MATCH_RELATED_NOT_ACTIONABLE');
    const unv = await signalRow('prop-mck-gt-1700-2027-06-30', 'PROBABILITY_VALUE', 'yes');
    for (const a of await actions(unv!.signal_id, unv!.current_version))
      expect(a.status).toBe('NO_TRADE');
    // The database rejects an ACTIONABLE action on a RELATED match, whatever the application sends.
    await expect(
      t.db.query(
        `INSERT INTO signal_venue_actions (action_id, signal_id, version, listing_id, venue_id, market_id, outcome_id, status, match_grade, plan, plan_hash)
         VALUES ($1, $2, $3, 'lst-alt-mck-lt1300', 'mock_alt', 'alt-mck-below-1300-mar27', 'no', 'ACTIONABLE', 'RELATED', '{}', $4)`,
        [randomUUID(), lt!.signal_id, lt!.current_version, 'a'.repeat(64)],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('stale data and unknown rights produce NO_TRADE; rights-restricted content is withheld from the API', async () => {
    const stale = await signalRow('prop-syn-gte-40-2027-03-31', 'PROBABILITY_VALUE', 'yes');
    expect(stale?.state).toBe('NO_TRADE');
    const z = await signalRow('prop-synz-gte-25-2027-03-31', 'PROBABILITY_VALUE', 'yes');
    expect(z?.state).toBe('NO_TRADE');
    const { client } = await registeredClient(t.app);
    const list = (await client.get('/signals?limit=100')).json();
    expect(list.label).toBe('SYNTHETIC / PAPER');
    const zItem = list.items.find((i: { signalId: string }) => i.signalId === z!.signal_id);
    expect(zItem.withheld).toBe(true);
    expect(zItem.content.modelProbability).toBeUndefined();
    expect(zItem.content.reasonCodes).toEqual(
      expect.arrayContaining(['GENERATION:SOURCE_UNKNOWN', 'DISPLAY:SOURCE_UNKNOWN']),
    );
    const vItem = list.items.find(
      (i: { signalId: string }) => i.signalId === valueSignal.signal_id,
    );
    expect(vItem.withheld).toBe(false);
    expect(vItem.content.modelProbability.experimental).toBe(true);
    // Display rights also gate the raw observation endpoint.
    expect((await client.get('/intel/instruments/syn-spot-z/observations')).statusCode).toBe(403);
    expect(
      (await client.get('/intel/instruments/mck-index/observations?limit=5')).json().observations,
    ).toHaveLength(5);
  });

  it('a re-run in the same bucket is idempotent: no new signals, versions or duplicate jobs', async () => {
    const before = await count(t.db, `SELECT COUNT(*) AS n FROM signal_versions`);
    const jobs = await count(t.db, `SELECT COUNT(*) AS n FROM jobs`);
    await t.app.intel.runNow();
    expect(await count(t.db, `SELECT COUNT(*) AS n FROM signal_versions`)).toBe(before);
    expect(await count(t.db, `SELECT COUNT(*) AS n FROM jobs`)).toBe(jobs);
  });
});

describe('paper entry from a signal venue action', () => {
  let userA: Awaited<ReturnType<typeof registeredClient>>;
  let reportId: string;

  it('opens a paper position whose report freezes the exact signal version and plan', async () => {
    userA = await registeredClient(t.app);
    const key = randomUUID();
    const url = `/signals/${valueSignal.signal_id}/actions/${mockAction.action_id}/paper-entry`;
    const callsBefore = spy.calls;
    const res = await userA.client.post(url, { idempotencyKey: key });
    expect(res.statusCode).toBe(201);
    expect(spy.calls).toBe(callsBefore + 1);
    reportId = res.json().reportId;
    const report = (await userA.client.get(`/reports/${reportId}`)).json();
    const snap = report.snapshot ?? report.versions?.[0]?.snapshot ?? report.report?.snapshot;
    const json = JSON.stringify(report);
    expect(json).toContain(valueSignal.signal_id);
    expect(json).toContain('SIGNAL_MODEL_EXPERIMENTAL');
    expect(json).toContain(mockAction.action_id);
    void snap;
    const { rows } = await t.db.query(
      `SELECT v.snapshot->'signal' AS sig FROM trade_report_versions v WHERE v.report_id = $1 AND v.version = 1`,
      [reportId],
    );
    const sig = rows[0].sig;
    const { rows: ver } = await t.db.query(
      `SELECT content_hash FROM signal_versions WHERE signal_id = $1 AND version = $2`,
      [valueSignal.signal_id, valueSignal.current_version],
    );
    expect(sig.contentHash).toBe(ver[0].content_hash);
    expect(sig.signalVersion).toBe(valueSignal.current_version);
    expect(sig.matchGrade).toBe('EXACT');
    expect(
      await count(t.db, `SELECT COUNT(*) AS n FROM signal_paper_links WHERE report_id = $1`, [
        reportId,
      ]),
    ).toBe(1);
    // Same idempotency key replays; a second entry on the same action is refused.
    expect((await userA.client.post(url, { idempotencyKey: key })).statusCode).toBe(200);
    const dup = await userA.client.post(url, { idempotencyKey: randomUUID() });
    expect(dup.statusCode).toBe(409);
    expect(
      await count(t.db, `SELECT COUNT(*) AS n FROM signal_paper_links WHERE user_id = $1`, [
        userA.userId,
      ]),
    ).toBe(1);
  });

  it('refuses entries on NO_TRADE actions and on actions of another signal', async () => {
    const lt = await signalRow('prop-mck-lt-1300-2027-03-31', 'PROBABILITY_VALUE', 'no');
    const related = (await actions(lt!.signal_id, lt!.current_version)).find(
      (a) => a.match_grade === 'RELATED',
    )!;
    const r1 = await userA.client.post(
      `/signals/${lt!.signal_id}/actions/${related.action_id}/paper-entry`,
      { idempotencyKey: randomUUID() },
    );
    expect(r1.statusCode).toBe(409);
    expect(r1.json().error.details.reasonCodes).toContain('ACTION_NOT_ACTIONABLE');
    // Mismatched signal/action pair is not found (no cross-signal action reuse).
    const r2 = await userA.client.post(
      `/signals/${lt!.signal_id}/actions/${mockAction.action_id}/paper-entry`,
      { idempotencyKey: randomUUID() },
    );
    expect(r2.statusCode).toBe(404);
  });

  it('report-before-submission holds on the signal path: no report → no simulator call, no link', async () => {
    class FailingReports extends TradeReportRepository {
      override async createEntryReport(tx: Tx, r: EntryReportRecord): Promise<void> {
        await super.createEntryReport(tx, r);
        throw new Error('failure after partial report write');
      }
    }
    const brokenSpy = new SpyExecution();
    const broken = await makeApp({
      now: () => now,
      reports: new FailingReports(),
      execution: brokenSpy,
    });
    try {
      const { client, userId } = await registeredClient(broken.app);
      const res = await client.post(
        `/signals/${valueSignal.signal_id}/actions/${mockAction.action_id}/paper-entry`,
        { idempotencyKey: randomUUID() },
      );
      expect(res.statusCode).toBe(503);
      expect(brokenSpy.calls).toBe(0);
      for (const table of ['trade_reports', 'orders', 'positions', 'signal_paper_links'])
        expect(
          await count(broken.db, `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = $1`, [userId]),
        ).toBe(0);
    } finally {
      await broken.close();
    }
  });

  it('tenancy: users see only their own paper links and alerts', async () => {
    const userB = await registeredClient(t.app);
    const detailB = (await userB.client.get(`/signals/${valueSignal.signal_id}`)).json();
    expect(detailB.myPaper).toEqual([]);
    const detailA = (await userA.client.get(`/signals/${valueSignal.signal_id}`)).json();
    expect(detailA.myPaper.map((p: { report_id: string }) => p.report_id)).toEqual([reportId]);
    expect((await userB.client.get(`/reports/${reportId}`)).statusCode).toBe(404);
  });
});

describe('watchlist and alerts', () => {
  it('delivers opt-in, deduplicated alerts only to watching users; other users cannot read them', async () => {
    const watcher = await registeredClient(t.app);
    const optedOut = await registeredClient(t.app);
    const prop = 'prop-mck-gte-1550-2027-03-31';
    for (const u of [watcher, optedOut])
      expect((await u.client.put(`/watchlist/${prop}`, { active: true })).statusCode).toBe(200);
    expect(
      (
        await watcher.client.put('/alerts/preferences', {
          enabled: true,
          entryTriggered: true,
          exitTriggered: true,
          invalidated: true,
          expired: false,
          browserPermission: 'granted',
        })
      ).statusCode,
    ).toBe(200);
    // optedOut saved preferences but keeps alerts disabled; kindOff enabled alerts but not entry alerts.
    const kindOff = await registeredClient(t.app);
    expect((await kindOff.client.put(`/watchlist/${prop}`, { active: true })).statusCode).toBe(200);
    const prefs = {
      enabled: true,
      entryTriggered: true,
      exitTriggered: true,
      invalidated: true,
      expired: false,
      browserPermission: 'default',
    };
    expect(
      (await optedOut.client.put('/alerts/preferences', { ...prefs, enabled: false })).statusCode,
    ).toBe(200);
    expect(
      (await kindOff.client.put('/alerts/preferences', { ...prefs, entryTriggered: false }))
        .statusCode,
    ).toBe(200);
    now = new Date(T0.getTime() + 6 * 3600_000 + 60_000); // next value window → new signals
    await t.app.intel.runNow();
    const inbox = (await watcher.client.get('/alerts')).json();
    expect(inbox.unreadCount).toBeGreaterThanOrEqual(1);
    const entry = inbox.items.find((a: { kind: string }) => a.kind === 'ENTRY_TRIGGERED');
    expect(entry.body).toMatch(/SYNTHETIC data · PAPER only/);
    expect((await optedOut.client.get('/alerts')).json().items).toEqual([]);
    expect(
      (await kindOff.client.get('/alerts'))
        .json()
        .items.filter((a: { kind: string }) => a.kind === 'ENTRY_TRIGGERED'),
    ).toEqual([]);
    // Re-delivering the same outbox payload does not duplicate.
    const r = await deliverAlert(
      t.db,
      { signalId: entry.signal_id, version: entry.version, kind: 'ENTRY_TRIGGERED' },
      now,
    );
    expect(r.inserted).toBe(0);
    expect(r.duplicates).toBe(1);
    expect((await optedOut.client.post(`/alerts/${entry.id}/read`)).statusCode).toBe(404);
    expect((await watcher.client.post(`/alerts/${entry.id}/read`)).statusCode).toBe(200);
    expect(
      (await watcher.client.get('/alerts?unread=true'))
        .json()
        .items.find((a: { id: string }) => a.id === entry.id),
    ).toBeUndefined();
  });

  it('the previous window’s live signals expired with a state event', async () => {
    const { rows } = await t.db.query(`SELECT state FROM signals WHERE signal_id = $1`, [
      valueSignal.signal_id,
    ]);
    expect(rows[0].state).toBe('EXPIRED');
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM signal_state_events WHERE signal_id = $1 AND to_state = 'EXPIRED'`,
        [valueSignal.signal_id],
      ),
    ).toBe(1);
  });
});

describe('lifecycle guards in the database', () => {
  it('rejects transitions the domain forbids and rewrites of history', async () => {
    const s = await signalRow('prop-mck-gte-1550-2027-03-31', 'PROBABILITY_VALUE', 'no');
    expect(s?.state).toBe('WATCH');
    await expect(
      t.db.query(`UPDATE signals SET state = 'EXIT_TRIGGERED' WHERE signal_id = $1`, [
        s!.signal_id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      t.db.query(`UPDATE signal_versions SET actionable = NOT actionable WHERE signal_id = $1`, [
        s!.signal_id,
      ]),
    ).rejects.toThrow();
    // Two layers: the runtime role has no column privilege; even the owner hits the identity trigger.
    await expect(
      t.db.query(
        `UPDATE signals SET proposition_id = 'prop-mck-lt-1300-2027-03-31' WHERE signal_id = $1`,
        [s!.signal_id],
      ),
    ).rejects.toThrow(/permission denied/);
    const owner = adminPool();
    try {
      await expect(
        owner.query(
          `UPDATE signals SET proposition_id = 'prop-mck-lt-1300-2027-03-31' WHERE signal_id = $1`,
          [s!.signal_id],
        ),
      ).rejects.toThrow(/immutable/);
      await expect(
        owner.query(`UPDATE signals SET state = 'WATCH' WHERE signal_id = $1 AND state = 'WATCH'`, [
          s!.signal_id,
        ]),
      ).resolves.toBeDefined();
      await expect(
        owner.query(`UPDATE signals SET state = 'EXIT_TRIGGERED' WHERE signal_id = $1`, [
          s!.signal_id,
        ]),
      ).rejects.toThrow(/invalid signal transition WATCH -> EXIT_TRIGGERED/);
      // Build 4 G: the append-only trigger binds even the owner (the privilege layer alone was all that
      // the runtime-role checks above exercised; a disabled trigger survived them).
      for (const q of [
        `UPDATE signal_versions SET actionable = NOT actionable WHERE signal_id = $1`,
        `DELETE FROM signal_versions WHERE signal_id = $1`,
      ])
        await expect(owner.query(q, [s!.signal_id])).rejects.toMatchObject({ code: '23001' });
    } finally {
      await owner.end();
    }
    await expect(
      t.db.query(`DELETE FROM signals WHERE signal_id = $1`, [s!.signal_id]),
    ).rejects.toThrow();
  });
});

describe('kill switch and automated exits', () => {
  it('blocks entries, cancels live signals and exits signal positions with RISK_CONTROL (system-attributed)', async () => {
    const u = await registeredClient(t.app);
    const s = await signalRow('prop-mck-gte-1550-2027-03-31', 'PROBABILITY_VALUE', 'yes');
    expect(s?.state).toBe('ENTRY_TRIGGERED');
    const act = (await actions(s!.signal_id, s!.current_version)).find(
      (a) => a.venue_id === 'mock',
    )!;
    const opened = await u.client.post(
      `/signals/${s!.signal_id}/actions/${act.action_id}/paper-entry`,
      { idempotencyKey: randomUUID() },
    );
    expect(opened.statusCode).toBe(201);
    const rid = opened.json().reportId;
    const sw = await setKillSwitch(t.db, true, 'integration test');
    expect(sw.changed).toBe(true);
    const { rows: swAudit } = await t.db.query(
      `SELECT action, actor_type, metadata FROM audit_events WHERE correlation_id = $1`,
      [sw.correlationId],
    );
    expect(swAudit).toHaveLength(1);
    expect(swAudit[0]).toMatchObject({
      action: 'ops.kill_switch_engaged',
      actor_type: 'SYSTEM',
      metadata: { operatorInitiated: true, authenticatedOperator: false },
    });
    try {
      const other = (await actions(s!.signal_id, s!.current_version)).find(
        (a) => a.venue_id === 'mock_alt',
      )!;
      const blocked = await u.client.post(
        `/signals/${s!.signal_id}/actions/${other.action_id}/paper-entry`,
        { idempotencyKey: randomUUID() },
      );
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error.details.reasonCodes).toContain('KILL_SWITCH_ENGAGED');
      now = new Date(now.getTime() + 61_000);
      await t.app.intel.runNow();
      const { rows } = await t.db.query(`SELECT state FROM signals WHERE signal_id = $1`, [
        s!.signal_id,
      ]);
      expect(rows[0].state).toBe('CANCELLED');
      now = new Date(now.getTime() + 61_000);
      await t.app.intel.runNow();
      const { rows: ev } = await t.db.query(
        `SELECT actor, payload FROM trade_report_events WHERE report_id = $1 AND event_type = 'TradeReportExitRequested'`,
        [rid],
      );
      expect(ev).toHaveLength(1);
      expect(ev[0].actor).toBe('system:exit-monitor');
      expect(ev[0].payload.reason).toBe('RISK_CONTROL');
      const { rows: aud } = await t.db.query(
        `SELECT actor_type, actor_id FROM audit_events WHERE entity_id = $1 AND action = 'trade.exit_authorized'`,
        [rid],
      );
      expect(aud).toEqual([{ actor_type: 'SYSTEM', actor_id: null }]);
    } finally {
      await setKillSwitch(t.db, false, 'integration test done');
    }
  });
});

describe('synthetic settlement and scoring', () => {
  let manual: {
    client: Awaited<ReturnType<typeof registeredClient>>['client'];
    userId: string;
    reportId: string;
  };

  it('opens a manual position on a synthetic threshold market', async () => {
    const u = await registeredClient(t.app);
    const res = await u.client.post(
      '/paper/entries',
      probabilityEntry({
        marketId: 'syn-mck-1550-mar27',
        quantity: '10',
        limitPrice: '0.40',
        probability: {
          value: '0.45',
          source: 'USER_ESTIMATE',
          uncertaintyLow: '0.40',
          uncertaintyHigh: '0.50',
        },
      }),
    );
    expect(res.statusCode).toBe(201);
    manual = { client: u.client, userId: u.userId, reportId: res.json().reportId };
    expect(res.json().reportStatus).toBe('OPEN');
  });

  it('resolves once, settles each report once (even when run concurrently), and fails closed', async () => {
    const at = new Date('2027-03-31T16:06:00Z');
    const [a, b] = await Promise.all([settlePropositions(t.db, at), settlePropositions(t.db, at)]);
    const outcome = (
      await t.db.query(
        `SELECT outcome FROM proposition_resolutions WHERE proposition_id = 'prop-mck-gte-1550-2027-03-31'`,
      )
    ).rows[0].outcome;
    const expected = syntheticObservedValue(
      'mck-index',
      new Date('2027-03-31T16:00:00Z'),
      at,
    )!.greaterThanOrEqualTo('1550.00')
      ? 'YES'
      : 'NO';
    expect(outcome).toBe(expected);
    expect(a.settledReports + b.settledReports).toBeGreaterThanOrEqual(1);
    expect(
      await count(t.db, `SELECT COUNT(*) AS n FROM paper_settlements WHERE report_id = $1`, [
        manual.reportId,
      ]),
    ).toBe(1);
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM ledger_entries WHERE report_id = $1 AND entry_type = 'SETTLEMENT'`,
        [manual.reportId],
      ),
    ).toBe(1);
    const again = await settlePropositions(t.db, at);
    expect(again.settledReports).toBe(0);
    const rep = await t.db.query(`SELECT status FROM trade_reports WHERE id = $1`, [
      manual.reportId,
    ]);
    expect(rep.rows[0].status).toBe('SETTLED');
    const ps = (
      await t.db.query(`SELECT payout, quantity FROM paper_settlements WHERE report_id = $1`, [
        manual.reportId,
      ])
    ).rows[0];
    expect(ps.payout).toBe(expected === 'YES' ? ps.quantity : '0.0000000000');
    // Unknown source rights (Exchange Z) and a lagging feed never resolve by guesswork.
    const skipped = [...a.skipped, ...b.skipped].map((s) => s.propositionId);
    expect(skipped).toContain('prop-synz-gte-25-2027-03-31');
    expect(skipped).toContain('prop-syn-gte-40-2027-03-31');
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM proposition_resolutions WHERE proposition_id IN ('prop-synz-gte-25-2027-03-31', 'prop-syn-gte-40-2027-03-31')`,
      ),
    ).toBe(0);
    await expect(
      t.db.query(
        `INSERT INTO paper_settlements (report_id, user_id, proposition_id, outcome, quantity, payout, realized_pnl) VALUES ($1, $2, 'prop-mck-gte-1550-2027-03-31', 'YES', 1, 1, 0)`,
        [manual.reportId, manual.userId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('replay is walk-forward (no look-ahead), idempotent and scored separately from live', async () => {
    const runId = `test-${randomUUID()}`;
    const first = await runReplay(t.db, { runId, fromDay: '2026-10-01', days: 10, now: T0 });
    expect(first.forecasts).toBe(150);
    expect(
      (await runReplay(t.db, { runId, fromDay: '2026-10-01', days: 10, now: T0 })).forecasts,
    ).toBe(0);
    // Mutation check: a bar source that leaks one future bar is caught.
    const leaky: typeof syntheticBars = (id, asOf, n) =>
      syntheticBars(id, new Date(asOf.getTime() + 300_000), n);
    await expect(
      runReplay(t.db, {
        runId: `${runId}-leak`,
        fromDay: '2026-10-01',
        days: 1,
        now: T0,
        barsAsOf: leaky,
      }),
    ).rejects.toBeInstanceOf(LookAheadError);
    const perf = (await manual.client.get('/performance')).json();
    expect(perf.label).toBe('SYNTHETIC / PAPER');
    const replay = perf.forecasting.find((m: { mode: string }) => m.mode === 'REPLAY');
    const live = perf.forecasting.find((m: { mode: string }) => m.mode === 'LIVE_SYNTHETIC');
    expect(replay.overall.scored).toBeGreaterThanOrEqual(150);
    expect(live.overall.scored).toBeGreaterThanOrEqual(1);
    expect(live.overall.smallSample).toBe(true);
    expect(replay.byHorizon.map((s: { segment: string }) => s.segment)).toEqual(['1-7d', '<1d']);
    expect(perf.warnings.join(' ')).toMatch(/not been calibrated/);
  });
});

describe('durable jobs', () => {
  it('deduplicates, reclaims a crashed worker’s job after its lease, and dead-letters after max attempts', async () => {
    const at = new Date('2030-01-01T00:00:00Z');
    const key = `test-${randomUUID()}`;
    expect(
      await enqueueJob(
        t.db,
        'EVALUATE_SIGNALS',
        { k: 1 },
        { dedupeKey: key, runAfter: at, maxAttempts: 2 },
      ),
    ).toBe(true);
    expect(
      await enqueueJob(
        t.db,
        'EVALUATE_SIGNALS',
        { k: 1 },
        { dedupeKey: key, runAfter: at, maxAttempts: 2 },
      ),
    ).toBe(false);
    const [c1, c2] = await Promise.all([
      claimJobs(t.db, 'w1', 50, at),
      claimJobs(t.db, 'w2', 50, at),
    ]);
    const mine = [...c1, ...c2].filter((j) => (j.payload as { k?: number }).k === 1);
    expect(mine).toHaveLength(1); // SKIP LOCKED: exactly one worker got it
    // Worker crashed (never finished). Within the lease nobody reclaims; after it, another worker does.
    expect(
      (await claimJobs(t.db, 'w3', 50, new Date(at.getTime() + 30_000))).filter(
        (j) => (j.payload as { k?: number }).k === 1,
      ),
    ).toHaveLength(0);
    const re = (await claimJobs(t.db, 'w3', 50, new Date(at.getTime() + 61_000))).filter(
      (j) => (j.payload as { k?: number }).k === 1,
    );
    expect(re).toHaveLength(1);
    expect(re[0]!.attempts).toBe(2);
    // Final attempt crashes too → dead-lettered, never retried forever.
    await claimJobs(t.db, 'w4', 50, new Date(at.getTime() + 200_000));
    const { rows } = await t.db.query(
      `SELECT status, last_error_category FROM jobs WHERE dedupe_key = $1`,
      [key],
    );
    expect(rows[0]).toEqual({ status: 'DEAD', last_error_category: 'LEASE_EXPIRED' });
  });

  it('a failing handler is retried with backoff, then dead-lettered; other jobs still succeed', async () => {
    const at = new Date('2031-01-01T00:00:00Z');
    const bad = `bad-${randomUUID()}`;
    const good = `good-${randomUUID()}`;
    await enqueueJob(
      t.db,
      'EVALUATE_SIGNALS',
      { fail: true },
      { dedupeKey: bad, runAfter: at, maxAttempts: 2 },
    );
    await enqueueJob(t.db, 'EVALUATE_SIGNALS', { fail: false }, { dedupeKey: good, runAfter: at });
    const handlers = {
      EVALUATE_SIGNALS: async (j: { payload: Record<string, unknown> }) => {
        if (j.payload.fail) throw new Error('boom');
      },
    };
    const r1 = await runWorkerOnce(t.db, handlers, at);
    expect(r1.failed).toBeGreaterThanOrEqual(1);
    const st = async (k: string) =>
      (await t.db.query(`SELECT status, attempts, run_after FROM jobs WHERE dedupe_key = $1`, [k]))
        .rows[0];
    expect((await st(good)).status).toBe('SUCCEEDED');
    const b1 = await st(bad);
    expect(b1.status).toBe('QUEUED');
    expect(new Date(b1.run_after).getTime()).toBe(at.getTime() + 5_000);
    await runWorkerOnce(t.db, handlers, new Date(at.getTime() + 1_000)); // before backoff: not claimed
    expect((await st(bad)).attempts).toBe(1);
    await runWorkerOnce(t.db, handlers, new Date(at.getTime() + 6_000));
    expect((await st(bad)).status).toBe('DEAD');
  });

  it('deterministic idempotency keys are valid UUIDs and stable', () => {
    const k = deterministicUuid('exit|x|STOP_LOSS|1|0.5');
    expect(k).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(deterministicUuid('exit|x|STOP_LOSS|1|0.5')).toBe(k);
    expect(deterministicUuid('exit|x|STOP_LOSS|2|0.5')).not.toBe(k);
  });
});

describe('real-clock behaviour', () => {
  it('a clock that advances between reads does not make fresh quotes look stale', async () => {
    // Regression: the run's start time precedes each venue fetch; with a real clock the quote's
    // receivedAt is later than the run start, which used to read as a quote from the future.
    let tick = 0;
    const base = new Date('2027-01-15T10:00:30Z').getTime();
    const ticking = await makeApp({ now: () => new Date(base + (tick += 7)) });
    try {
      const r = await ticking.app.intel.runNow();
      expect(r!.failed).toBe(0);
      const { rows } = await ticking.db.query(
        `SELECT a.status, a.plan->'reasonCodes' AS rc FROM signals s
           JOIN signal_venue_actions a ON a.signal_id = s.signal_id AND a.version = s.current_version
           JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
          WHERE (v.content->>'generatedAt')::timestamptz >= $1`,
        [new Date(base).toISOString()],
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.filter((x) => (x.rc as string[]).includes('STALE_VENUE_QUOTE'))).toEqual([]);
      expect(rows.some((x) => x.status === 'ACTIONABLE')).toBe(true);
    } finally {
      await ticking.close();
    }
  });
});

describe('alert delivery input hardening', () => {
  it('ignores non-alert kinds, including inherited object keys', async () => {
    for (const kind of ['toString', 'constructor', 'WATCH'])
      expect(
        (await deliverAlert(t.db, { signalId: randomUUID(), version: 1, kind: kind as never }, now))
          .suppressed,
      ).toBe('NOT_AN_ALERT_KIND');
  });
});
