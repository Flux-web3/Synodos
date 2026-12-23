import {
  allocateBids,
  OrderBookSnapshot,
  remainingBids,
  type BookLevel,
  type Decimal,
  type OrderRequest,
} from '@synodos/domain';
import type { Queryable, Tx } from '../db/pool';

/**
 * Exits on one book snapshot share its bids (ADR-007, migration 0017). Who comes first is decided when an
 * exit is authorized, one at a time per snapshot, not by when a worker happens to execute it.
 */

/**
 * The bids one exit may be filled with. Taken from the STORED book, which is also the one it is executed
 * on, after everything earlier exits sold or hold on it. The snapshot stays locked until the caller's
 * transaction ends, so a concurrent exit sees this allocation or, after a rollback, none of it.
 *
 * Lock order: after the market's resolution lock and the report row; nothing that holds this lock waits
 * for either.
 */
export async function lockAndAllocateBids(
  tx: Tx,
  snapshotId: string,
  order: OrderRequest,
  depthHaircut: Decimal,
): Promise<{ book: OrderBookSnapshot; allocated: BookLevel[] }> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('bids:' || $1, 0))`, [snapshotId]);
  const { rows } = await tx.query<{ book: unknown }>(
    'SELECT book FROM market_snapshots WHERE snapshot_id = $1',
    [snapshotId],
  );
  const book = OrderBookSnapshot.parse(rows[0]?.book);
  // One statement: an exit that is executed meanwhile is seen as held or as sold, never as neither.
  const { rows: taken } = await tx.query<BookLevel>(
    'SELECT price, quantity FROM taken_bids WHERE snapshot_id = $1',
    [snapshotId],
  );
  return { book, allocated: allocateBids(remainingBids(book.bids, taken, depthHaircut), order) };
}

export async function insertAllocation(
  tx: Tx,
  orderId: string,
  snapshotId: string,
  allocated: readonly BookLevel[],
): Promise<void> {
  for (const b of allocated)
    await tx.query(
      `INSERT INTO exit_bid_allocations (order_id, snapshot_id, price, quantity) VALUES ($1, $2, $3, $4)`,
      [orderId, snapshotId, b.price, b.quantity],
    );
}

export async function loadAllocation(
  q: Queryable,
  orderId: string,
  snapshotId: string,
): Promise<BookLevel[]> {
  const { rows } = await q.query<BookLevel>(
    `SELECT price, quantity FROM exit_bid_allocations
      WHERE order_id = $1 AND snapshot_id = $2 ORDER BY price DESC`,
    [orderId, snapshotId],
  );
  return rows;
}

/** Newest stored snapshots looked at per outcome. The venue's current book is one of them or not stored. */
const RECENT_SNAPSHOTS = 20;

/**
 * For the valuation: what is already taken on the recent snapshots of these outcomes, by snapshot id. Bids
 * held for the portfolio's own unfinished exits are left out: the contracts they will be sold with are
 * still held, and still counted. Read in the same database snapshot as the positions, so an exit recorded
 * meanwhile is either in both or in neither.
 */
export async function recentlyTakenBids(
  tx: Tx,
  portfolioId: string,
  outcomes: readonly { market_id: string; outcome_id: string }[],
): Promise<Map<string, BookLevel[]>> {
  const { rows } = await tx.query<BookLevel & { snapshot_id: string }>(
    `SELECT b.snapshot_id, b.price, b.quantity
       FROM (SELECT DISTINCT * FROM unnest($2::text[], $3::text[]) AS o (market_id, outcome_id)) o
      CROSS JOIN LATERAL (
              SELECT snapshot_id FROM market_snapshots s
               WHERE s.market_id = o.market_id AND s.outcome_id = o.outcome_id
               ORDER BY s.received_at DESC LIMIT ${RECENT_SNAPSHOTS}) s
       JOIN taken_bids b ON b.snapshot_id = s.snapshot_id
      WHERE b.held_for_portfolio_id IS DISTINCT FROM $1`,
    [portfolioId, outcomes.map((o) => o.market_id), outcomes.map((o) => o.outcome_id)],
  );
  const taken = new Map<string, BookLevel[]>();
  for (const { snapshot_id: id, price, quantity } of rows)
    taken.set(id, [...(taken.get(id) ?? []), { price, quantity }]);
  return taken;
}
