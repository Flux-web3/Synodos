import {
  RiskPolicy,
  type CanonicalMarket,
  type OrderBookSnapshot,
  type OrderStatus,
  dec,
  type Decimal,
} from '@synodos/domain';
import { assertPath } from '@synodos/domain';
import type { Queryable, Tx } from '../db/pool';
import { AppError } from '../errors';

/**
 * Update first, insert only when missing. `markets` has two unique keys (its id, and the venue's id for it), but
 * ON CONFLICT ... DO UPDATE can guard only one: concurrent first inserts then deadlock or fail on the other key.
 * DO NOTHING without a target guards both; the loser waits for the winner and then updates its row.
 */
export async function upsertMarket(q: Queryable, m: CanonicalMarket): Promise<void> {
  const mutable = [
    m.marketId,
    m.question,
    m.category,
    m.status,
    m.closeTime,
    m.resolution.rulesHash,
    JSON.stringify(m),
  ];
  const update = () =>
    q.query(
      `UPDATE markets SET question = $2, category = $3, status = $4, close_time = $5, rules_hash = $6, canonical = $7,
              last_updated_at = now()
        WHERE market_id = $1`,
      mutable,
    );
  if ((await update()).rowCount) return;
  const inserted = await q.query(
    `INSERT INTO markets (market_id, question, category, status, close_time, rules_hash, canonical,
                          venue_id, venue_market_id, event_id, instrument_family, data_class)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT DO NOTHING`,
    [...mutable, m.venue, m.venueMarketId, m.eventId, m.instrumentFamily, m.provenance.dataClass],
  );
  if (inserted.rowCount || (await update()).rowCount) return;
  throw new Error('another market is already registered under this venue market id'); // fail closed
}

export async function insertSnapshot(q: Queryable, b: OrderBookSnapshot): Promise<void> {
  await q.query(
    `INSERT INTO market_snapshots (snapshot_id, market_id, outcome_id, data_class, source_timestamp, received_at, book)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (snapshot_id) DO NOTHING`,
    [
      b.snapshotId,
      b.marketId,
      b.outcomeId,
      b.provenance.dataClass,
      b.provenance.sourceTimestamp,
      b.provenance.receivedAt,
      JSON.stringify(b),
    ],
  );
}

export interface PortfolioRow {
  id: string;
  starting_cash: string;
  base_currency: string;
}

export async function getPortfolio(q: Queryable, userId: string): Promise<PortfolioRow> {
  const { rows } = await q.query<PortfolioRow>(
    `SELECT id, starting_cash, base_currency FROM portfolios WHERE user_id = $1 AND mode = 'PAPER'`,
    [userId],
  );
  if (!rows[0]) throw new AppError('INTERNAL', 500, 'Paper portfolio missing for user');
  return rows[0];
}

export async function accountMetrics(
  q: Queryable,
  portfolioId: string,
  marketId: string,
): Promise<{ cash: string; marketExposure: string; realizedToday: string }> {
  const { rows } = await q.query<{ cash: string; exposure: string; realized_today: string }>(
    `SELECT
       (SELECT COALESCE(SUM(amount), 0) FROM ledger_entries WHERE portfolio_id = $1) AS cash,
       (SELECT COALESCE(SUM(cost_basis), 0) FROM positions WHERE portfolio_id = $1 AND market_id = $2 AND status = 'OPEN') AS exposure,
       (SELECT COALESCE(SUM(realized_pnl), 0) FROM ledger_entries
         WHERE portfolio_id = $1 AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS realized_today`,
    [portfolioId, marketId],
  );
  const r = rows[0]!;
  return { cash: r.cash, marketExposure: r.exposure, realizedToday: r.realized_today };
}

/**
 * Contracts of one outcome a portfolio holds or has ordered. They are all sold into the same bids, so an
 * exit has to be measured with all of them together.
 */
export async function quantityInOutcome(
  q: Queryable,
  portfolioId: string,
  marketId: string,
  outcomeId: string,
): Promise<Decimal> {
  const { rows } = await q.query<{ quantity: string }>(
    `SELECT
       (SELECT COALESCE(SUM(quantity), 0) FROM positions
         WHERE portfolio_id = $1 AND market_id = $2 AND outcome_id = $3 AND status = 'OPEN')
     + (SELECT COALESCE(SUM(quantity), 0) FROM orders
         WHERE portfolio_id = $1 AND market_id = $2 AND outcome_id = $3 AND purpose = 'ENTRY'
           AND status IN ('AUTHORIZED', 'SUBMITTING', 'UNKNOWN')) AS quantity`,
    [portfolioId, marketId, outcomeId],
  );
  return dec(rows[0]!.quantity);
}

export async function loadRiskPolicy(q: Queryable, userId: string): Promise<RiskPolicy> {
  const { rows } = await q.query<{ id: string; version: number; policy: unknown }>(
    `SELECT id, version, policy FROM risk_policies WHERE user_id = $1 ORDER BY version DESC LIMIT 1`,
    [userId],
  );
  const r = rows[0];
  if (!r) throw new AppError('INTERNAL', 500, 'Risk policy missing for user');
  return RiskPolicy.parse({ ...(r.policy as object), policyId: r.id, version: r.version });
}

export async function insertDecision(
  q: Queryable,
  d: {
    id: string;
    userId: string;
    portfolioId: string;
    purpose: 'ENTRY' | 'EXIT';
    engine: string;
    tradeType: string;
    marketId: string;
    outcomeId: string;
    decision: 'ALLOW' | 'REJECT';
    reasonCodes: string[];
    riskPolicyId: string;
    riskPolicyVersion: number;
    evaluation: unknown;
    request: unknown;
  },
): Promise<void> {
  await q.query(
    `INSERT INTO trade_decisions (id, user_id, portfolio_id, purpose, engine, trade_type, market_id, outcome_id, decision, reason_codes, risk_policy_id, risk_policy_version, evaluation, request)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      d.id,
      d.userId,
      d.portfolioId,
      d.purpose,
      d.engine,
      d.tradeType,
      d.marketId,
      d.outcomeId,
      d.decision,
      d.reasonCodes,
      d.riskPolicyId,
      d.riskPolicyVersion,
      JSON.stringify(d.evaluation),
      JSON.stringify(d.request),
    ],
  );
}

/** Append a report event. Caller must hold the report row lock (SELECT … FOR UPDATE) for sequencing. */
export async function appendReportEvent(
  tx: Tx,
  reportId: string,
  eventType: string,
  phase: 'PRE_TRADE' | 'EXECUTION' | 'POST_TRADE',
  payload: unknown,
  actor: string,
): Promise<void> {
  await tx.query(
    `INSERT INTO trade_report_events (report_id, sequence, event_type, phase, payload, actor)
     VALUES ($1, (SELECT COALESCE(MAX(sequence), 0) + 1 FROM trade_report_events WHERE report_id = $1), $2, $3, $4, $5)`,
    [reportId, eventType, phase, JSON.stringify(payload), actor],
  );
}

/** Record a validated sequence of order status transitions and set the final status. */
export class OrderStateConflictError extends Error {
  constructor(orderId: string, expected: string, actual: string) {
    super(`Order ${orderId} is ${actual}, expected ${expected}; transition refused`);
    this.name = 'OrderStateConflictError';
  }
}

export async function transitionOrder(
  tx: Tx,
  orderId: string,
  from: OrderStatus | null,
  path: OrderStatus[],
  actor: string,
  reason: string | null,
  correlationId: string,
): Promise<void> {
  assertPath(from ? [from, ...path] : path);
  // Lock the order and verify its ACTUAL status. The caller's belief is not enough: a concurrent
  // reconciler may already have expired or failed the order.
  const { rows } = await tx.query<{ status: OrderStatus }>(
    'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
    [orderId],
  );
  const actual = rows[0]?.status;
  const expected = from ?? 'CREATED';
  if (actual !== expected) {
    throw new OrderStateConflictError(orderId, expected, actual ?? 'MISSING');
  }
  let prev = from;
  for (const to of path) {
    await tx.query(
      `INSERT INTO order_events (order_id, from_status, to_status, reason, actor, correlation_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [orderId, prev, to, reason, actor, correlationId],
    );
    prev = to;
  }
  await tx.query('UPDATE orders SET status = $2, updated_at = now() WHERE id = $1', [
    orderId,
    prev,
  ]);
}

export interface EntryReportRecord {
  /** The immutable forecast that authorized this entry (SYN-22), if any. */
  forecastId?: string | null;
  reportId: string;
  userId: string;
  portfolioId: string;
  decisionId: string;
  engine: string;
  tradeType: string;
  marketId: string;
  outcomeId: string;
  schemaVersion: string;
  snapshot: unknown;
  snapshotHash: string;
  evidence: {
    title: string;
    url: string | null;
    publisher: string | null;
    publishedAt: string | null;
    retrievedAt: string;
    stance: string;
    note: string;
    contentHash: string;
  }[];
}

/**
 * Persists the Trade Decision Report skeleton + frozen pre-trade snapshot. Exposed as a class so tests can
 * inject a failure and prove that no order is submitted when this write fails.
 */
export class TradeReportRepository {
  async createEntryReport(tx: Tx, r: EntryReportRecord): Promise<void> {
    await tx.query(
      `INSERT INTO trade_reports (id, user_id, portfolio_id, decision_id, mode, engine, trade_type, market_id, outcome_id, status, snapshot_hash, forecast_id)
       VALUES ($1,$2,$3,$4,'PAPER',$5,$6,$7,$8,'PENDING_EXECUTION',$9,$10)`,
      [
        r.reportId,
        r.userId,
        r.portfolioId,
        r.decisionId,
        r.engine,
        r.tradeType,
        r.marketId,
        r.outcomeId,
        r.snapshotHash,
        r.forecastId ?? null,
      ],
    );
    await tx.query(
      `INSERT INTO trade_report_versions (report_id, version, schema_version, snapshot, snapshot_hash) VALUES ($1, 1, $2, $3, $4)`,
      [r.reportId, r.schemaVersion, JSON.stringify(r.snapshot), r.snapshotHash],
    );
    await tx.query('SELECT id FROM trade_reports WHERE id = $1 FOR UPDATE', [r.reportId]);
    await appendReportEvent(
      tx,
      r.reportId,
      'TradeReportCreated',
      'PRE_TRADE',
      { decisionId: r.decisionId },
      'system:paper-trading',
    );
    await appendReportEvent(
      tx,
      r.reportId,
      'TradeReportEntrySnapshotFrozen',
      'PRE_TRADE',
      { version: 1, snapshotHash: r.snapshotHash, schemaVersion: r.schemaVersion },
      'system:paper-trading',
    );
    for (const e of r.evidence) {
      await tx.query(
        `INSERT INTO evidence_items (user_id, market_id, title, url, publisher, published_at, retrieved_at, stance, note, provenance, content_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'USER_SUPPLIED_UNVERIFIED',$10)`,
        [
          r.userId,
          r.marketId,
          e.title,
          e.url,
          e.publisher,
          e.publishedAt,
          e.retrievedAt,
          e.stance,
          e.note,
          e.contentHash,
        ],
      );
    }
  }
}
