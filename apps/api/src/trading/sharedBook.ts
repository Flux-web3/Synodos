import {
  OrderBookSnapshot,
  remainingLevels,
  type BookLevel,
  type Decimal,
  type OrderRequest,
} from '@synodos/domain';
import type { Queryable, Tx } from '../db/pool';

/**
 * All paper orders on one book snapshot share it (ADR-007): entries its asks (migration 0028), exits its
 * bids (0027). Who comes first is decided when an order is authorized, one at a time per snapshot and
 * side, not by when a worker happens to execute it.
 */
type Side = OrderRequest['side'];
const SIDES = {
  BUY: { levels: 'asks', taken: 'taken_asks', allocations: 'entry_ask_allocations', best: 'ASC' },
  SELL: { levels: 'bids', taken: 'taken_bids', allocations: 'exit_bid_allocations', best: 'DESC' },
} as const;

/** By price. One statement: an order executed meanwhile is seen as held or as filled, never as neither. */
export async function loadTaken(q: Queryable, side: Side, snapshotId: string) {
  const { rows } = await q.query<BookLevel>(
    `SELECT trim_scale(price)::text AS price, trim_scale(SUM(quantity))::text AS quantity
       FROM ${SIDES[side].taken} WHERE snapshot_id = $1 GROUP BY price ORDER BY price ${SIDES[side].best}`,
    [snapshotId],
  );
  return rows;
}

/**
 * What an order may still be given of its side. Taken from the STORED book, which is also the one the
 * order is executed on, after everything earlier orders used or hold on it. That side of the snapshot
 * stays locked until the caller's transaction ends, so a concurrent order sees this one's allocation or,
 * after a rollback, none of it.
 *
 * Lock order: after the market's resolution lock, the portfolio or report row and the market row; nothing
 * that holds this lock waits for any of them.
 */
export async function lockRemaining(
  tx: Tx,
  side: Side,
  of: Pick<OrderBookSnapshot, 'snapshotId' | 'marketId' | 'outcomeId'>,
  depthHaircut: Decimal,
): Promise<{ book: OrderBookSnapshot; left: BookLevel[] }> {
  const { levels } = SIDES[side];
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `${levels}:${of.snapshotId}`,
  ]);
  // The id must name this market's outcome. Anything else has no row here, and the order is refused.
  const { rows } = await tx.query<{ book: unknown }>(
    'SELECT book FROM market_snapshots WHERE snapshot_id = $1 AND market_id = $2 AND outcome_id = $3',
    [of.snapshotId, of.marketId, of.outcomeId],
  );
  const book = OrderBookSnapshot.parse(rows[0]?.book);
  const taken = await loadTaken(tx, side, of.snapshotId);
  return { book, left: remainingLevels(book[levels], taken, depthHaircut) };
}

export async function insertAllocation(
  tx: Tx,
  side: Side,
  orderId: string,
  snapshotId: string,
  allocated: readonly BookLevel[],
): Promise<void> {
  for (const l of allocated)
    await tx.query(
      `INSERT INTO ${SIDES[side].allocations} (order_id, snapshot_id, price, quantity) VALUES ($1, $2, $3, $4)`,
      [orderId, snapshotId, l.price, l.quantity],
    );
}

/** Best price first. */
export async function loadAllocation(
  q: Queryable,
  side: Side,
  orderId: string,
  snapshotId: string,
): Promise<BookLevel[]> {
  const { allocations, best } = SIDES[side];
  const { rows } = await q.query<BookLevel>(
    `SELECT price, quantity FROM ${allocations}
      WHERE order_id = $1 AND snapshot_id = $2 ORDER BY price ${best}`,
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
