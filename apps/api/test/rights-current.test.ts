import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_DATA_RIGHTS_POLICIES, SYNTHETIC_SOURCE_POLICIES } from '@synodos/venues';
import type { SourceRightsPolicy, VenueDataRightsPolicy } from '@synodos/domain';
import { withTransaction } from '../src/db/pool';
import { deliverAlert } from '../src/intel/alerts';
import { RightsEvaluator, recordSourcePolicy, recordVenuePolicy } from '../src/intel/currentRights';
import { TEST_DATABASE_URL, isolatedUrl } from './env';
import { count, makeApp, registeredClient, type TestContext } from './helpers';

/**
 * Review finding R1: a generation-time publication decision must never act as the CURRENT authorization.
 * Display, alert delivery and paper entry re-evaluate the policies in force now, fail closed, and
 * serialise against concurrent policy changes. Historical versions are never rewritten.
 */

const T0 = new Date('2026-12-03T09:00:30Z');
let now = new Date(T0);
let t: TestContext;
let seq = 0;
const FIX = SYNTHETIC_SOURCE_POLICIES.find((p) => p.sourceId === 'synthetic-fix')!;
const ALT = DEFAULT_DATA_RIGHTS_POLICIES.find((p) => p.venue === 'mock_alt')!;

async function sourcePolicy(patch: Partial<SourceRightsPolicy>) {
  seq += 1;
  await withTransaction(t.db, (tx) =>
    recordSourcePolicy(tx, {
      ...FIX,
      version: `r1-test-${seq}-${randomUUID().slice(0, 6)}`,
      ...patch,
    }),
  );
}
const restoreFix = () => sourcePolicy({});
async function venuePolicy(patch: Partial<VenueDataRightsPolicy>) {
  seq += 1;
  await withTransaction(t.db, (tx) =>
    recordVenuePolicy(tx, {
      ...ALT,
      version: `r1-test-${seq}-${randomUUID().slice(0, 6)}`,
      ...patch,
    }),
  );
}

let signalId: string;
let mockActionId: string;
let altActionId: string;
let version: number;

beforeAll(async () => {
  // Own database clone: other files move the clock to 2030+ and resolve this proposition (env.ts).
  t = await makeApp({
    now: () => now,
    env: { DATABASE_URL: isolatedUrl(TEST_DATABASE_URL, 'rights') },
  });
  await t.app.intel.runNow();
  const { rows } = await t.db.query(
    `SELECT s.signal_id, s.current_version FROM signals s JOIN signal_versions v ON v.signal_id = s.signal_id AND v.version = s.current_version
      WHERE s.proposition_id = 'prop-mck-gte-1550-2027-03-31' AND s.strategy = 'PROBABILITY_VALUE' AND s.outcome_id = 'yes'
        AND s.state = 'ENTRY_TRIGGERED' AND (v.content->>'expiresAt')::timestamptz > $1`,
    [now.toISOString()],
  );
  expect(rows).toHaveLength(1);
  signalId = rows[0].signal_id;
  version = rows[0].current_version;
  const acts = await t.db.query(
    `SELECT action_id, venue_id FROM signal_venue_actions WHERE signal_id = $1 AND version = $2 AND status = 'ACTIONABLE'`,
    [signalId, version],
  );
  mockActionId = acts.rows.find((a) => a.venue_id === 'mock')!.action_id;
  altActionId = acts.rows.find((a) => a.venue_id === 'mock_alt')!.action_id;
});
afterAll(async () => {
  await restoreFix();
  await venuePolicy({});
  await t.close();
});

const item = async (client: Awaited<ReturnType<typeof registeredClient>>['client']) =>
  (await client.get('/signals?live=true&limit=100'))
    .json()
    .items.find((i: { signalId: string }) => i.signalId === signalId);
const enter = (client: Awaited<ReturnType<typeof registeredClient>>['client'], actionId: string) =>
  client.post(`/signals/${signalId}/actions/${actionId}/paper-entry`, {
    idempotencyKey: randomUUID(),
  });

describe('R1 — current rights, not the stored decision', () => {
  it('baseline: content visible and generation-time policy versions/hashes are recorded as provenance', async () => {
    const { client } = await registeredClient(t.app);
    const it_ = await item(client);
    expect(it_.withheld).toBe(false);
    expect(it_.currentRights.display).toBe(true);
    const { rows } = await t.db.query(
      `SELECT publication FROM signal_versions WHERE signal_id = $1 AND version = $2`,
      [signalId, version],
    );
    const refs = rows[0].publication.policyRefs as {
      kind: string;
      id: string;
      policyVersion: string;
      policyHash: string;
    }[];
    expect(refs.find((r) => r.kind === 'UNDERLYING' && r.id === 'synthetic-fix')).toMatchObject({
      policyVersion: FIX.version,
    });
    expect(refs.every((r) => /^[a-f0-9]{64}$/.test(r.policyHash))).toBe(true);
    expect(refs.map((r) => `${r.kind}:${r.id}`)).toEqual(
      expect.arrayContaining(['VENUE:mock', 'VENUE:mock_alt']),
    );
  });

  it('a policy that expires after generation (no new pipeline tick) blocks display, alerts and entry', async () => {
    const { rows: before } = await t.db.query(
      `SELECT publication, content_hash FROM signal_versions WHERE signal_id = $1`,
      [signalId],
    );
    await sourcePolicy({ expiresAt: new Date(now.getTime() + 60_000).toISOString() });
    const { client } = await registeredClient(t.app);
    expect((await item(client)).withheld).toBe(false); // still valid for one more minute
    now = new Date(now.getTime() + 120_000); // expiry passes; no pipeline run
    try {
      const after = await item(client);
      expect(after.withheld).toBe(true);
      expect(after.content.modelProbability).toBeUndefined();
      expect(after.currentRights.reasonCodes.join(' ')).toMatch(/SOURCE_POLICY_EXPIRED/);
      for (const a of after.actions) expect(a.plan.withheld).toBe(true);
      const detail = (await client.get(`/signals/${signalId}`)).json();
      expect(detail.versions.every((v: { withheld: boolean }) => v.withheld)).toBe(true);
      expect(detail.actions.every((a: { plan: { withheld?: boolean } }) => a.plan.withheld)).toBe(
        true,
      );
      const r = await enter(client, mockActionId);
      expect(r.statusCode).toBe(403);
      expect(r.json().error.details.reasonCodes).toContain('RIGHTS_NOT_CURRENT');
      expect(
        await count(t.db, `SELECT COUNT(*) AS n FROM signal_paper_links WHERE signal_id = $1`, [
          signalId,
        ]),
      ).toBe(0);
      const d = await deliverAlert(t.db, { signalId, version, kind: 'ENTRY_TRIGGERED' }, now);
      expect(d.suppressed).toBe('RIGHTS_NOT_CURRENT');
      // Historical provenance is untouched.
      const { rows: after2 } = await t.db.query(
        `SELECT publication, content_hash FROM signal_versions WHERE signal_id = $1`,
        [signalId],
      );
      expect(after2).toEqual(before);
    } finally {
      await restoreFix();
    }
    expect((await item(client)).withheld).toBe(false);
  });

  it('a newer restrictive policy version blocks everything until a granting version is recorded', async () => {
    const { client } = await registeredClient(t.app);
    await sourcePolicy({ status: 'BLOCKED_BY_TERMS' });
    try {
      expect((await item(client)).withheld).toBe(true);
      expect((await enter(client, mockActionId)).statusCode).toBe(403);
      expect(
        (await deliverAlert(t.db, { signalId, version, kind: 'ENTRY_TRIGGERED' }, now)).suppressed,
      ).toBe('RIGHTS_NOT_CURRENT');
    } finally {
      await restoreFix();
    }
    expect((await item(client)).withheld).toBe(false);
  });

  it('a purpose removed from the current policy (alert delivery) suppresses alerts only', async () => {
    const { client } = await registeredClient(t.app);
    await sourcePolicy({ purposes: FIX.purposes.filter((p) => p !== 'ALERT_DELIVERY') });
    try {
      expect((await item(client)).withheld).toBe(false);
      const d = await deliverAlert(t.db, { signalId, version, kind: 'ENTRY_TRIGGERED' }, now);
      expect(d.suppressed).toBe('RIGHTS_NOT_CURRENT');
      expect(d.rightsReasonCodes!.join(' ')).toMatch(/ALERT_DELIVERY_NOT_GRANTED/);
    } finally {
      await restoreFix();
    }
  });

  it('malformed and ambiguous current policies fail closed; an unknown source fails closed', async () => {
    const { client } = await registeredClient(t.app);
    await t.db.query(
      `INSERT INTO data_source_policies (source_id, version, status, policy) VALUES ('synthetic-fix', $1, 'GRANTED', '{"sourceId":"synthetic-fix","garbage":true}')`,
      [`malformed-${randomUUID()}`],
    );
    try {
      expect((await item(client)).withheld).toBe(true);
      expect((await item(client)).currentRights.reasonCodes.join(' ')).toMatch(/POLICY_MALFORMED/);
    } finally {
      await restoreFix();
    }
    // Two different policies recorded at the same instant (same transaction) are ambiguous.
    await withTransaction(t.db, async (tx) => {
      await recordSourcePolicy(tx, { ...FIX, version: `amb-a-${randomUUID()}` });
      await recordSourcePolicy(tx, { ...FIX, version: `amb-b-${randomUUID()}`, status: 'UNKNOWN' });
    });
    try {
      expect((await item(client)).currentRights.reasonCodes.join(' ')).toMatch(/POLICY_AMBIGUOUS/);
      expect((await enter(client, mockActionId)).statusCode).toBe(403);
    } finally {
      await restoreFix();
    }
    const ev = new RightsEvaluator(t.db, now);
    expect(
      (await ev.evaluate([{ kind: 'UNDERLYING', id: 'no-such-source' }], 'DISPLAY')).allowed,
    ).toBe(false);
    expect((await ev.evaluate([{ kind: 'VENUE', id: 'no-such-venue' }], 'DISPLAY')).allowed).toBe(
      false,
    );
    expect((await ev.evaluate([], 'DISPLAY')).allowed).toBe(false);
  });

  it('venue revocation withholds only that venue’s plan and blocks entry on it', async () => {
    const { client } = await registeredClient(t.app);
    await venuePolicy({ status: 'UNKNOWN' });
    try {
      const it_ = await item(client);
      expect(it_.withheld).toBe(false); // the underlying-derived content is still displayable
      expect(
        it_.actions.find((a: { venueId: string }) => a.venueId === 'mock_alt').plan.withheld,
      ).toBe(true);
      expect(
        it_.actions.find((a: { venueId: string }) => a.venueId === 'mock').plan.withheld,
      ).toBeUndefined();
      const r = await enter(client, altActionId);
      expect(r.statusCode).toBe(403);
      expect(r.json().error.details.reasonCodes.join(' ')).toMatch(/CURRENT:VENUE:mock_alt/);
    } finally {
      await venuePolicy({});
    }
  });

  it('race: an in-flight restrictive policy change serialises with paper entry (entry sees it)', async () => {
    const { client } = await registeredClient(t.app);
    const writer = await t.db.connect();
    let settled = false;
    try {
      await writer.query('BEGIN');
      await recordSourcePolicy(writer, {
        ...FIX,
        version: `race-${randomUUID()}`,
        status: 'BLOCKED_BY_TERMS',
      });
      const pending = enter(client, mockActionId).then((r) => {
        settled = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false); // blocked on the shared rights lock inside Transaction A
      await writer.query('COMMIT');
      const res = await pending;
      expect(res.statusCode).toBe(403);
      expect(
        await count(t.db, `SELECT COUNT(*) AS n FROM signal_paper_links WHERE signal_id = $1`, [
          signalId,
        ]),
      ).toBe(0);
    } finally {
      writer.release();
      await restoreFix();
    }
  });

  it('with current rights granted, entry and alert delivery work again', async () => {
    const { client } = await registeredClient(t.app);
    expect((await enter(client, mockActionId)).statusCode).toBe(201);
    expect(
      (await deliverAlert(t.db, { signalId, version, kind: 'ENTRY_TRIGGERED' }, now)).suppressed,
    ).toBeNull();
  });
});

describe('Workstream I — reports frozen from a signal follow CURRENT rights for view and export', () => {
  let client: Awaited<ReturnType<typeof registeredClient>>['client'];
  let userId: string;
  let reportId: string;
  const view = async () => (await client.get(`/reports/${reportId}`)).json();
  const exported = async () => client.get(`/reports/${reportId}/export.json`);

  beforeAll(async () => {
    ({ client, userId } = await registeredClient(t.app));
    // At the plan's own minute: the ask has risen three ticks since, more than its stop allows for.
    const later = now;
    now = new Date(T0);
    const r = await enter(client, altActionId);
    now = later;
    expect(r.statusCode, r.body).toBe(201);
    reportId = r.json().reportId;
  });

  it('baseline: the frozen signal content and model probability are visible and exportable', async () => {
    const v = await view();
    expect(v.signalRights).toMatchObject({ allowed: true });
    expect(v.integrity.status).toBe('VERIFIED');
    expect(v.preTrade.signal.signalContent.modelProbability).toBeDefined();
    expect(v.preTrade.estimatedProbability.value).not.toBeNull();
    const e = await exported();
    expect(e.statusCode).toBe(200);
    expect(e.json().preTrade.signal.signalContent.modelProbability).toBeDefined();
  });

  it('display revoked: every signal-derived field is withheld; trade facts and integrity remain', async () => {
    const { rows: before } = await t.db.query(
      `SELECT snapshot_hash FROM trade_report_versions WHERE report_id = $1`,
      [reportId],
    );
    await sourcePolicy({ status: 'BLOCKED_BY_TERMS', purposes: [] });
    try {
      const v = await view();
      expect(v.signalRights.allowed).toBe(false);
      expect(v.signalRights.reasonCodes.join(' ')).toMatch(
        /DISPLAY:CURRENT:UNDERLYING:synthetic-fix/,
      );
      const s = v.preTrade;
      expect(s.signal.signalContent).toEqual({ withheld: true });
      expect(s.signal.plan).toEqual({ withheld: true });
      expect(s.signal.contentHash).toMatch(/^[a-f0-9]{64}$/); // provenance kept
      expect(s.estimatedProbability).toMatchObject({
        value: null,
        uncertaintyLow: null,
        uncertaintyHigh: null,
      });
      expect(s.expectedValue).toMatchObject({ grossEv: null, netEv: null, grossEdgePerUnit: null });
      expect(s.conditions.entry).toMatch(/withheld/);
      expect(JSON.stringify(s)).not.toMatch(/modelProbability|pYes/);
      expect(v.execution.fills.length).toBeGreaterThan(0); // the user's own simulated trade stays visible
      expect(v.integrity.status).toBe('VERIFIED'); // redaction is response-only
      const ex = (await exported()).json();
      expect(JSON.stringify(ex.preTrade)).not.toMatch(/modelProbability|pYes/);
      // The stored, hashed snapshot is never rewritten.
      const { rows: after } = await t.db.query(
        `SELECT snapshot_hash FROM trade_report_versions WHERE report_id = $1`,
        [reportId],
      );
      expect(after).toEqual(before);
    } finally {
      await restoreFix();
    }
    expect((await view()).preTrade.signal.signalContent.modelProbability).toBeDefined();
  });

  it('export purpose removed: the view still shows the content but the export withholds it (audited)', async () => {
    await sourcePolicy({ purposes: FIX.purposes.filter((p) => p !== 'EXPORT') });
    try {
      expect((await view()).preTrade.signal.signalContent.modelProbability).toBeDefined();
      const e = await exported();
      expect(e.statusCode).toBe(200);
      const body = e.json();
      expect(body.signalRights.allowed).toBe(false);
      expect(body.signalRights.reasonCodes.join(' ')).toMatch(
        /EXPORT:.*SOURCE_PURPOSE_EXPORT_NOT_GRANTED/,
      );
      expect(body.preTrade.signal.signalContent).toEqual({ withheld: true });
      expect(
        await count(
          t.db,
          `SELECT count(*) AS n FROM audit_events WHERE action = 'report.export_signal_redacted' AND subject_user_id = $1`,
          [userId],
        ),
      ).toBeGreaterThan(0);
    } finally {
      await restoreFix();
    }
  });

  it('a malformed current policy fails closed for the report view', async () => {
    await withTransaction(t.db, (tx) =>
      tx.query(
        `INSERT INTO data_source_policies (source_id, version, status, policy) VALUES ('synthetic-fix', $1, 'GRANTED', '{"nonsense":true}')`,
        [`r1-bad-${randomUUID().slice(0, 6)}`],
      ),
    );
    try {
      const v = await view();
      expect(v.signalRights.allowed).toBe(false);
      expect(v.preTrade.signal.signalContent).toEqual({ withheld: true });
    } finally {
      await restoreFix();
    }
  });
});

describe('observed value of a resolved proposition', () => {
  const ID = 'prop-mck-gte-1550-2027-03-31';
  const detail = async () => {
    const { client } = await registeredClient(t.app);
    const r = await client.get(`/propositions/${ID}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json().proposition;
  };
  it('is shown only with the current display rights of its source; the outcome stays', async () => {
    await t.db.query(
      `INSERT INTO proposition_resolutions (proposition_id, outcome, observed_value, compared_value, method, source, data_class)
       VALUES ($1, 'YES', 1600, 1550, 'test', 'synthetic-fix', 'SYNTHETIC')`,
      [ID],
    );
    expect(await detail()).toMatchObject({ resolution: 'YES', observed_value_withheld: false });
    expect(Number((await detail()).observed_value)).toBe(1600);
    try {
      await sourcePolicy({ status: 'BLOCKED_BY_TERMS' });
      expect(await detail()).toMatchObject({
        resolution: 'YES',
        observed_value: null,
        observed_value_withheld: true,
      });
    } finally {
      await restoreFix();
    }
    expect(Number((await detail()).observed_value)).toBe(1600);
  });
});
