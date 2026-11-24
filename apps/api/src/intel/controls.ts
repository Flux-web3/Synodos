import { randomUUID } from 'node:crypto';
import { audit } from '../audit';
import type { Db } from '../db/pool';
import { withTransaction } from '../db/pool';

/**
 * Kill switch: blocks new actionable signals and paper entries, cancels live signals on the next
 * generation pass, and makes the exit monitor close signal-linked paper positions (RISK_CONTROL).
 * The change and its audit event are one transaction. The audit is system-recorded and operator-
 * initiated (the CLI cannot authenticate an individual): record the correlation id in the ops log.
 */
export async function setKillSwitch(
  db: Db,
  engaged: boolean,
  reason: string,
): Promise<{ changed: boolean; correlationId: string }> {
  const correlationId = randomUUID();
  const changed = await withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{ engaged: boolean }>(
      `SELECT engaged FROM system_controls WHERE key = 'KILL_SWITCH' FOR UPDATE`,
    );
    const was = rows[0]?.engaged ?? null;
    await tx.query(
      `UPDATE system_controls SET engaged = $1, reason = $2, updated_at = now() WHERE key = 'KILL_SWITCH'`,
      [engaged, reason],
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: null,
      action: engaged ? 'ops.kill_switch_engaged' : 'ops.kill_switch_released',
      entityType: 'system_control',
      entityId: 'KILL_SWITCH',
      correlationId,
      metadata: { operatorInitiated: true, authenticatedOperator: false, previous: was, reason },
    });
    return was !== engaged;
  });
  return { changed, correlationId };
}
