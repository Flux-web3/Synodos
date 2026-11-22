import type { Queryable } from './db/pool';

export interface AuditEvent {
  actorType: 'USER' | 'SYSTEM';
  actorId: string | null;
  subjectUserId: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  correlationId?: string;
  metadata?: Record<string, unknown>;
}

/** Append an audit event. Metadata must not contain secrets, tokens or passwords. */
export async function audit(q: Queryable, e: AuditEvent): Promise<void> {
  await q.query(
    `INSERT INTO audit_events (actor_type, actor_id, subject_user_id, action, entity_type, entity_id, correlation_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      e.actorType,
      e.actorId,
      e.subjectUserId,
      e.action,
      e.entityType ?? null,
      e.entityId ?? null,
      e.correlationId ?? null,
      JSON.stringify(e.metadata ?? {}),
    ],
  );
}
