import { audit } from '../audit';
import type { Db } from '../db/pool';
import { withTransaction } from '../db/pool';
import { appendReportEvent, transitionOrder } from './repository';

const ACTOR = 'system:reconciler';

export interface ReconcileOptions {
  now: Date;
  /** An order still AUTHORIZED after this long was never submitted (e.g. the process died). */
  authorizedTtlMs: number;
  /** An UNKNOWN paper order older than this is resolved from the fills table. */
  unknownTtlMs: number;
  batchSize?: number;
}

export interface ReconcileResult {
  expired: string[];
  failed: string[];
  leftForManualReview: string[];
}

/**
 * Resolves paper orders stranded in uncertain states so they never hold risk reservations or leave
 * reports pending indefinitely.
 *
 *  - AUTHORIZED past its TTL: the simulator was never reached (it runs immediately after commit).
 *    → EXPIRED; reservation released; entry report CANCELLED / exit report back to OPEN.
 *  - UNKNOWN past its TTL: for PAPER orders the fills table is the authoritative execution record.
 *    No fills → FAILED; reservation released; entry report FAILED / exit report back to OPEN.
 *    Fills present → left for manual review (should be impossible: fills and the terminal order
 *    status are written in the same transaction).
 *
 * Lock order matches the trading path (report row, then order row) to avoid deadlocks; rows being
 * processed elsewhere are skipped and picked up on the next run.
 */
export async function reconcileStaleOrders(
  db: Db,
  opts: ReconcileOptions,
): Promise<ReconcileResult> {
  const result: ReconcileResult = { expired: [], failed: [], leftForManualReview: [] };
  const { rows: candidates } = await db.query<{ id: string; report_id: string }>(
    `SELECT id, report_id FROM orders
      WHERE (status = 'AUTHORIZED' AND updated_at < $1) OR (status = 'UNKNOWN' AND updated_at < $2)
      ORDER BY updated_at LIMIT $3`,
    [
      new Date(opts.now.getTime() - opts.authorizedTtlMs),
      new Date(opts.now.getTime() - opts.unknownTtlMs),
      opts.batchSize ?? 100,
    ],
  );

  for (const c of candidates) {
    await withTransaction(db, async (tx) => {
      const { rows: rep } = await tx.query<{ status: string; user_id: string }>(
        'SELECT status, user_id FROM trade_reports WHERE id = $1 FOR UPDATE SKIP LOCKED',
        [c.report_id],
      );
      if (!rep[0]) return; // busy elsewhere; next run
      const { rows: ord } = await tx.query<{
        status: string;
        purpose: 'ENTRY' | 'EXIT';
        updated_at: Date;
      }>('SELECT status, purpose, updated_at FROM orders WHERE id = $1 FOR UPDATE SKIP LOCKED', [
        c.id,
      ]);
      const order = ord[0];
      if (!order) return;
      const report = rep[0];

      if (
        order.status === 'AUTHORIZED' &&
        order.updated_at.getTime() < opts.now.getTime() - opts.authorizedTtlMs
      ) {
        await transitionOrder(
          tx,
          c.id,
          'AUTHORIZED',
          ['EXPIRED'],
          ACTOR,
          'NOT_SUBMITTED_WITHIN_TTL',
          `reconcile:${c.id}`,
        );
        await tx.query(
          `UPDATE orders SET reserved_amount = 0, cancel_reason = 'NOT_SUBMITTED_WITHIN_TTL' WHERE id = $1`,
          [c.id],
        );
        const next =
          order.purpose === 'ENTRY' && report.status === 'PENDING_EXECUTION'
            ? 'CANCELLED'
            : order.purpose === 'EXIT' && report.status === 'CLOSING'
              ? 'OPEN'
              : report.status;
        if (next !== report.status)
          await tx.query('UPDATE trade_reports SET status = $2 WHERE id = $1', [c.report_id, next]);
        await appendReportEvent(
          tx,
          c.report_id,
          'TradeReportReconciled',
          'EXECUTION',
          {
            orderId: c.id,
            purpose: order.purpose,
            from: 'AUTHORIZED',
            to: 'EXPIRED',
            reportStatus: next,
            reason:
              'Order was authorized but never submitted to the paper engine within the TTL; reservation released.',
          },
          ACTOR,
        );
        await audit(tx, {
          actorType: 'SYSTEM',
          actorId: null,
          subjectUserId: report.user_id,
          action: 'trade.order_expired_by_reconciler',
          entityType: 'order',
          entityId: c.id,
        });
        result.expired.push(c.id);
        return;
      }

      if (
        order.status === 'UNKNOWN' &&
        order.updated_at.getTime() < opts.now.getTime() - opts.unknownTtlMs
      ) {
        const { rows: f } = await tx.query<{ n: string }>(
          'SELECT COUNT(*) AS n FROM fills WHERE order_id = $1',
          [c.id],
        );
        if (Number(f[0]!.n) > 0) {
          result.leftForManualReview.push(c.id);
          return;
        }
        await transitionOrder(
          tx,
          c.id,
          'UNKNOWN',
          ['FAILED'],
          ACTOR,
          'PAPER_FILLS_ABSENT',
          `reconcile:${c.id}`,
        );
        await tx.query(
          `UPDATE orders SET reserved_amount = 0, cancel_reason = 'PAPER_FILLS_ABSENT' WHERE id = $1`,
          [c.id],
        );
        const next =
          report.status !== 'RECONCILIATION_REQUIRED'
            ? report.status
            : order.purpose === 'ENTRY'
              ? 'FAILED'
              : 'OPEN';
        if (next !== report.status)
          await tx.query('UPDATE trade_reports SET status = $2 WHERE id = $1', [c.report_id, next]);
        await appendReportEvent(
          tx,
          c.report_id,
          'TradeReportReconciled',
          'EXECUTION',
          {
            orderId: c.id,
            purpose: order.purpose,
            from: 'UNKNOWN',
            to: 'FAILED',
            reportStatus: next,
            reason:
              'Paper execution outcome was not recorded and no fills exist for this order; no position change occurred.',
          },
          ACTOR,
        );
        await audit(tx, {
          actorType: 'SYSTEM',
          actorId: null,
          subjectUserId: report.user_id,
          action: 'trade.order_failed_by_reconciler',
          entityType: 'order',
          entityId: c.id,
        });
        result.failed.push(c.id);
      }
    });
  }
  return result;
}
