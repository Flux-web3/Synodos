import { randomUUID } from 'node:crypto';
import { audit } from '../audit';
import type { Db, Queryable, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { AppError } from '../errors';

/**
 * Kill switch. While engaged:
 *  - no new paper entry of any origin (manual or signal) is authorized, and an entry that was already
 *    authorized but not filled is expired instead of filled;
 *  - live signals are cancelled on the next generation pass and no new ones become actionable;
 *  - the exit monitor closes every open signal-originated paper position (RISK_CONTROL), whatever state its
 *    signal is in. Positions that were open at an activation keep being closed after a release.
 * Manual positions are never closed by the switch: they are counted, and their owners can still exit them.
 *
 * Closing needs a bid from the venue. Without one (outage, empty or stale book) a position stays open and
 * is retried every minute; the switch does not solve outages.
 *
 * Records are append-only audit events. The change event (entity system_control/KILL_SWITCH) names every
 * affected report; each affected report gets one event at activation and one with its outcome
 * (correlation id `kill-switch:<activation id>`), and a last event closes the activation.
 */
const ENTITY = `entity_type = 'system_control' AND entity_id = 'KILL_SWITCH'`;
const LOCK_KEY = 'kill-switch';
const OUTCOME_LOCK_KEY = 'kill-switch-outcomes';

export async function killSwitchEngaged(q: Queryable): Promise<boolean> {
  const { rows } = await q.query<{ engaged: boolean }>(
    `SELECT engaged FROM system_controls WHERE key = 'KILL_SWITCH'`,
  );
  // Fail closed: a missing control row is treated as engaged.
  return rows[0]?.engaged ?? true;
}

/**
 * Serialises entries and entry fills (shared, held to commit) against a change of the switch (exclusive).
 * Lock order: after the market resolution lock, before any portfolio, report, order or position row lock.
 * A change of the switch takes no other lock that entries or fills hold, so it cannot deadlock with them.
 * Callers must read the switch in a LATER statement than this one: under READ COMMITTED each statement sees
 * what was committed when it began, so only a later statement is sure to see a change waited for here.
 */
export async function lockKillSwitch(tx: Tx, mode: 'shared' | 'exclusive'): Promise<void> {
  await tx.query(
    mode === 'shared'
      ? `SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))`
      : `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
    [LOCK_KEY],
  );
}

/** Refuses a new paper entry of any origin while the switch is engaged. */
export async function assertEntriesAllowed(q: Queryable): Promise<void> {
  if (await killSwitchEngaged(q))
    throw new AppError(
      'CONFLICT',
      409,
      'The operator kill switch is engaged: no new paper entries are accepted',
      { reasonCodes: ['KILL_SWITCH_ENGAGED'] },
    );
}

/**
 * True when an authorized entry order must not be filled: the switch is engaged, or was activated after the
 * order was authorized (an activation cancels waiting entries even if it was released again since).
 */
export async function entryOrderStopped(q: Queryable, orderId: string): Promise<boolean> {
  if (await killSwitchEngaged(q)) return true;
  const { rows } = await q.query(
    `SELECT 1 FROM orders o JOIN audit_events a ON a.entity_type = 'system_control' AND a.entity_id = 'KILL_SWITCH'
      WHERE o.id = $1 AND a.action = 'ops.kill_switch_engaged'
        AND (a.metadata->>'activatedAt')::timestamptz >= o.created_at LIMIT 1`,
    [orderId],
  );
  return rows.length > 0;
}

export interface KillSwitchChange {
  changed: boolean;
  correlationId: string;
  /** Open signal positions recorded by the activation in force; they are being closed. */
  affectedReportIds: string[];
  /** Open manual positions, which the switch leaves alone. */
  manualPositionsLeftOpen: number;
}

/**
 * Change the switch. The change, its audit event and the record of every affected position are one
 * transaction. Engaging again while engaged records the repeat and refers to the activation in force; it
 * lists no position twice. The audit is system-recorded and operator-initiated (the CLI cannot authenticate
 * an individual): record the correlation id in the ops log.
 */
export async function setKillSwitch(
  db: Db,
  engaged: boolean,
  reason: string,
): Promise<KillSwitchChange> {
  const correlationId = randomUUID();
  return withTransaction(db, async (tx) => {
    // Waits for entries and entry fills in progress; everything read below sees their result.
    await lockKillSwitch(tx, 'exclusive');
    const { rows } = await tx.query<{ engaged: boolean }>(
      `SELECT engaged FROM system_controls WHERE key = 'KILL_SWITCH' FOR UPDATE`,
    );
    if (!rows[0])
      throw Object.assign(
        new Error('the kill switch row is missing; it reads as engaged until it is restored'),
        { code: 'CONTROL_ROW_MISSING' },
      );
    const was = rows[0].engaged;
    await tx.query(
      `UPDATE system_controls SET engaged = $1, reason = $2, updated_at = now() WHERE key = 'KILL_SWITCH'`,
      [engaged, reason],
    );

    // The activation in force, if the switch is already engaged and that activation was recorded.
    const { rows: last } = await tx.query<{ activation: string | null; ids: string[] | null }>(
      `SELECT CASE WHEN action = 'ops.kill_switch_engaged' THEN correlation_id END AS activation,
              metadata->'affectedReportIds' AS ids
         FROM audit_events
        WHERE ${ENTITY} AND (action = 'ops.kill_switch_released' OR
              (action = 'ops.kill_switch_engaged' AND metadata->>'activatedAt' IS NOT NULL))
        ORDER BY id DESC LIMIT 1`,
    );
    const inForce = was && last[0]?.activation ? last[0] : null;
    const newActivation = engaged && !inForce;

    let affectedReportIds = engaged ? (inForce?.ids ?? []) : [];
    if (newActivation) {
      const { rows: open } = await tx.query<{ report_id: string }>(
        `INSERT INTO audit_events (actor_type, actor_id, subject_user_id, action, entity_type, entity_id, correlation_id, metadata)
         SELECT 'SYSTEM', NULL::uuid, p.user_id, 'ops.kill_switch_position_affected', 'trade_report', p.report_id::text, $1::text,
                jsonb_build_object('marketId', p.market_id, 'outcomeId', p.outcome_id, 'quantity', p.quantity::text,
                  'costBasis', p.cost_basis::text, 'reportStatus', r.status, 'signalId', s.signal_id, 'signalState', s.state)
           FROM signal_paper_links l
           JOIN positions p ON p.report_id = l.report_id AND p.status = 'OPEN'
           JOIN trade_reports r ON r.id = l.report_id
           JOIN signals s ON s.signal_id = l.signal_id
          ORDER BY p.opened_at, p.report_id
         RETURNING entity_id AS report_id`,
        [`kill-switch:${correlationId}`],
      );
      affectedReportIds = open.map((r) => r.report_id);
    }
    const { rows: manual } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM positions p
        WHERE p.status = 'OPEN' AND NOT EXISTS (SELECT 1 FROM signal_paper_links l WHERE l.report_id = p.report_id)`,
    );
    const manualPositionsLeftOpen = manual[0]!.n;
    // The instant the switch took effect, read after the lock was granted. now() is the transaction's START,
    // which can be earlier than a fill this transaction waited for.
    const { rows: clock } = await tx.query<{ at: string }>(
      `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`,
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: null,
      action: engaged ? 'ops.kill_switch_engaged' : 'ops.kill_switch_released',
      entityType: 'system_control',
      entityId: 'KILL_SWITCH',
      correlationId,
      metadata: {
        operatorInitiated: true,
        authenticatedOperator: false,
        previous: was,
        reason,
        manualPositionsLeftOpen,
        ...(newActivation ? { activatedAt: clock[0]!.at, affectedReportIds } : {}),
        ...(engaged && inForce ? { repeatOf: inForce.activation } : {}),
        ...(!engaged ? { releasedAt: clock[0]!.at } : {}),
      },
    });
    return { changed: was !== engaged, correlationId, affectedReportIds, manualPositionsLeftOpen };
  });
}

/** Activations whose affected positions have not all ended yet (normally none, or one). */
async function unfinishedActivations(q: Queryable): Promise<{ id: string; ids: string[] }[]> {
  const { rows } = await q.query<{ id: string; ids: string[] }>(
    `SELECT correlation_id AS id, metadata->'affectedReportIds' AS ids FROM audit_events a
      WHERE ${ENTITY} AND action = 'ops.kill_switch_engaged' AND metadata->>'activatedAt' IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM audit_events d WHERE d.entity_type = 'system_control' AND d.entity_id = 'KILL_SWITCH'
              AND d.action = 'ops.kill_switch_completed' AND d.correlation_id = a.correlation_id)
      ORDER BY a.id`,
  );
  return rows;
}

/** What the exit monitor must close: every signal position while engaged, else those still affected. */
export async function killSwitchExitScope(q: Queryable): Promise<(reportId: string) => boolean> {
  if (await killSwitchEngaged(q)) return () => true;
  const pending = new Set((await unfinishedActivations(q)).flatMap((a) => a.ids));
  return (reportId) => pending.has(reportId);
}

/**
 * Record how each affected position ended (exit or settlement), once per activation, and close the
 * activation when all have. Idempotent and safe to run concurrently: writers take turns, and each checks
 * for an existing record after its turn starts.
 */
export async function recordKillSwitchOutcomes(db: Db): Promise<number> {
  if ((await unfinishedActivations(db)).length === 0) return 0;
  return withTransaction(db, async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [OUTCOME_LOCK_KEY]);
    let recorded = 0;
    for (const a of await unfinishedActivations(tx)) {
      const correlation = `kill-switch:${a.id}`;
      const ins = await tx.query(
        `INSERT INTO audit_events (actor_type, actor_id, subject_user_id, action, entity_type, entity_id, correlation_id, metadata)
         SELECT 'SYSTEM', NULL::uuid, p.user_id, 'ops.kill_switch_position_outcome', 'trade_report', p.report_id::text, $2::text,
                jsonb_build_object('reportStatus', r.status, 'closedAt', p.closed_at,
                  'endedBy', CASE r.status WHEN 'SETTLED' THEN 'SETTLEMENT' ELSE 'EXIT' END,
                  'realizedPnl', p.realized_pnl::text,
                  'settlement', COALESCE(
                    (SELECT jsonb_build_object('outcome', s.outcome, 'payout', s.payout::text) FROM paper_settlements s
                      WHERE s.report_id = p.report_id),
                    (SELECT jsonb_build_object('outcome', m.basis, 'payout', m.payout_target::text,
                        'resolutionEventId', m.resolution_event_id) FROM market_settlements m
                      WHERE m.report_id = p.report_id AND m.kind = 'SETTLEMENT')))
           FROM positions p JOIN trade_reports r ON r.id = p.report_id
          WHERE p.report_id = ANY ($1::uuid[]) AND p.status = 'CLOSED'
            AND NOT EXISTS (SELECT 1 FROM audit_events x WHERE x.entity_type = 'trade_report'
                  AND x.entity_id = p.report_id::text AND x.action = 'ops.kill_switch_position_outcome'
                  AND x.correlation_id = $2)
          ORDER BY p.report_id`,
        [a.ids, correlation],
      );
      recorded += ins.rowCount ?? 0;
      const { rows } = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_events WHERE entity_type = 'trade_report' AND entity_id = ANY ($1::text[])
            AND action = 'ops.kill_switch_position_outcome' AND correlation_id = $2`,
        [a.ids, correlation],
      );
      if (rows[0]!.n < a.ids.length) continue; // some are still open: the next pass looks again
      await audit(tx, {
        actorType: 'SYSTEM',
        actorId: null,
        subjectUserId: null,
        action: 'ops.kill_switch_completed',
        entityType: 'system_control',
        entityId: 'KILL_SWITCH',
        correlationId: a.id,
        metadata: { affectedPositions: a.ids.length },
      });
    }
    return recorded;
  });
}
