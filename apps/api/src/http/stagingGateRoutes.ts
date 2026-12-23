import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { audit } from '../audit';
import { type Db, type Queryable, withTransaction } from '../db/pool';
import { endBucketWindow, hitBucket } from '../db/rateLimitStore';

/** Internal route the web tier calls before it checks a submitted staging access key. */
export const GATE_ATTEMPT_PATH = '/internal/staging-gate/attempt';

/** Same limits as the web tier's in-memory first layer: 5 per client and 20 overall per 15 minutes. */
export const GATE_ATTEMPT_LIMITS = { perClient: 5, global: 20, windowMs: 15 * 60_000 } as const;

const GLOBAL_SCOPE = 'staging-gate|global';
const GLOBAL_KEY = 'all';
const CLIENT_SCOPE = 'staging-gate|client';
/** Client key used when no proxy-asserted client IP is available. */
export const SHARED_CLIENT_KEY = 'shared';

/**
 * Shared attempt counter for the staging access gate (apps/web/src/lib/stagingGate.ts).
 *
 * The web tier's own limiter is in memory, so on a host with several instances (Vercel Fluid compute,
 * Workers isolates) each instance would allow its own 5/20 attempts. This route moves the authoritative
 * count into PostgreSQL (`rate_limit_slots`, migration 0011), so the limit holds across instances and
 * restarts.
 *
 * - Every call counts one attempt against the client bucket, even when already limited, so retrying
 *   does not reset anything. It counts against the global bucket only while the client is within its
 *   own limit (one source cannot exhaust the global budget).
 * - The client is the proxy-asserted IP (`trustedClientIp`, accepted only with the proxy secret) or one
 *   shared key. A shared key can let an attacker lock testers out for one window, never grant extra
 *   guesses.
 * - It answers only `{ allowed, retryAfterSeconds }`: no key material, no counts.
 * - The route is reachable only in-process or with the proxy secret. The web /api proxy refuses to
 *   forward /internal/* except the scheduled trigger, so a browser cannot call it.
 * - A database error propagates as a 500, which the web tier treats as "denied" (fail closed).
 */
export function registerStagingGateRoutes(app: FastifyInstance, db: Queryable): void {
  const { perClient, global, windowMs } = GATE_ATTEMPT_LIMITS;
  app.post(GATE_ATTEMPT_PATH, async (req, reply) => {
    const client = req.trustedClientIp ?? SHARED_CLIENT_KEY;
    reply.header('cache-control', 'no-store');
    // Client bucket first. An attempt from a client that is already over ITS limit is refused without
    // touching the global bucket, so one source cannot drain the global budget for everyone (it takes
    // at least global / perClient distinct clients). Each counter is one atomic upsert.
    const c = await hitBucket(db, CLIENT_SCOPE, client, windowMs);
    if (c.current > perClient)
      return { allowed: false, retryAfterSeconds: Math.ceil(Math.max(c.ttlMs, 1000) / 1000) };
    const g = await hitBucket(db, GLOBAL_SCOPE, GLOBAL_KEY, windowMs);
    // Operational alert: logged exactly once per window (only one attempt can observe global + 1),
    // so an attacker cannot use it to flood the logs. No client IP or key material is logged.
    if (g.current === global + 1)
      req.log.warn(
        {
          event: 'staging_gate.global_limit_reached',
          retryAfterSeconds: Math.ceil(g.ttlMs / 1000),
        },
        'staging access gate: global attempt limit reached; new entries are refused until the window ends',
      );
    if (g.current > global)
      return { allowed: false, retryAfterSeconds: Math.ceil(Math.max(g.ttlMs, 1000) / 1000) };
    return { allowed: true, retryAfterSeconds: 0 };
  });
}

/** Audit action for an operator reset (append-only `audit_events`). */
export const GATE_RESET_AUDIT_ACTION = 'staging_gate.attempts_reset_by_operator';

export interface GateResetResult {
  /** Live windows that were ended (buckets already expired or owned by another bucket are untouched). */
  windowsEnded: number;
  /** `audit_events.correlation_id` of the reset, printed to the operator for their own records. */
  auditCorrelationId: string;
}

/**
 * Operator reset of the gate's attempt counters (`admin:staging-gate-reset`, staging only). Ends the live
 * window of the global bucket, the shared-client bucket and any client IPs given.
 *
 * Atomic: every counter update and the audit event run in ONE transaction on ONE connection
 * (withTransaction), so either the reset and its audit record both commit or neither does.
 *
 * Attribution (truthful, not individual): the event is recorded as actor_type SYSTEM with no actor id,
 * because the operator is not a SYNODOS user and the CLI has no individual authentication. Metadata
 * records how it was initiated and the database role the server authenticated (`current_user`, a shared
 * runtime role, not a person). The operator links the event to themselves outside the system by
 * recording the printed correlation id in the operations log. No client IPs, keys or secrets are stored.
 *
 * There is no HTTP route for this: it needs the runtime database credential on the operator's workstation.
 */
export async function resetGateAttempts(
  db: Db,
  clientIps: readonly string[] = [],
): Promise<GateResetResult> {
  const targets: [string, string][] = [
    [GLOBAL_SCOPE, GLOBAL_KEY],
    [CLIENT_SCOPE, SHARED_CLIENT_KEY],
    ...clientIps.map((ip): [string, string] => [CLIENT_SCOPE, ip]),
  ];
  const auditCorrelationId = randomUUID();
  return withTransaction(db, async (tx) => {
    let windowsEnded = 0;
    for (const [scope, key] of targets)
      if (await endBucketWindow(tx, scope, key)) windowsEnded += 1;
    const { rows } = await tx.query<{ role: string }>('SELECT current_user AS role');
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: null,
      action: GATE_RESET_AUDIT_ACTION,
      entityType: 'staging_gate',
      entityId: 'attempt_counters',
      correlationId: auditCorrelationId,
      metadata: {
        windowsEnded,
        clientIpsGiven: clientIps.length,
        initiatedVia: 'cli:admin:staging-gate-reset',
        databaseRole: rows[0]!.role,
        attribution: 'operator-initiated; not individually authenticated',
      },
    });
    return { windowsEnded, auditCorrelationId };
  });
}
