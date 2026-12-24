import {
  assertAccountingScale,
  dec,
  settlementDelta,
  settlementTarget,
  ZERO,
  type Decimal,
  type EffectiveResolution,
} from '@synodos/domain';
import { audit } from '../audit';
import { withTransaction, type Db, type Tx } from '../db/pool';
import { PermanentJobError, type JobContext, type JobResult, type JobRow } from '../intel/jobs';
import { appendReportEvent } from '../trading/repository';
import { effectiveResolution, type ResolutionEventRow } from './resolution';

/**
 * SETTLE_MARKET (SYN-52): applies the market's EFFECTIVE resolution to every affected paper report.
 *
 *  - First settlement (report OPEN or RESOLUTION_REVIEW, position OPEN):
 *      RESOLVED → payout = quantity × payoutIfTrue if the held outcome won, else 0;  VOID → cost basis
 *      refunded. One SETTLEMENT ledger row (always, so a loss is realized in the ledger), position CLOSED,
 *      report SETTLED, TradeReportSettled event, audit. The settlement basis (quantity, cost basis) is
 *      frozen in market_settlements.
 *  - DISPUTED head: no money moves. Unsettled reports go OPEN → RESOLUTION_REVIEW (position preserved);
 *    settled reports get a REVIEW record + event (their cash stays until the dispute is determined).
 *  - Correction (report already settled through THIS path, head changed): post only
 *      delta = target(new head, frozen basis) − Σ payouts already posted
 *    as an ADJUSTMENT ledger row (if non-zero), a CORRECTION record and a TradeReportSettlementCorrected
 *    event. The report stays SETTLED and the CLOSED position stays final (both guarded by the database);
 *    the report's realized P&L is  position.realized_pnl + Σ correction deltas  (reportRealizedPnl).
 *
 * Exactly-once effects under at-least-once delivery: every write is in a fenced transaction that re-checks
 * the head and the report state under row locks, and UNIQUE (report_id, resolution_event_id) plus the
 * one-SETTLEMENT-per-report index make a duplicate impossible. A job for a superseded event does nothing
 * (the newer event's job applies the newer head). Reports with an execution still in flight (an order not
 * yet terminal) are deferred, never settled from a half-known position.
 */
const ACTOR = 'system:market-settlement';
const BATCH = 100;

function asResolution(h: ResolutionEventRow): EffectiveResolution {
  if (h.status === 'RESOLVED') return { status: 'RESOLVED', outcomeId: h.outcome_id! };
  return { status: h.status };
}

interface Outcome {
  settled: number;
  corrected: number;
  reviewed: number;
  inFlight: number;
}

export async function settleMarket(
  db: Db,
  job: Pick<JobRow, 'payload'>,
  ctx: Pick<JobContext, 'fence' | 'now'>,
): Promise<Outcome & { skipped?: 'SUPERSEDED' }> {
  const marketId = String(job.payload.marketId ?? '');
  const eventId = String(job.payload.eventId ?? '');
  if (!marketId || !eventId)
    throw new PermanentJobError('SETTLE_MARKET needs marketId and eventId');
  const out: Outcome = { settled: 0, corrected: 0, reviewed: 0, inFlight: 0 };
  const head = await effectiveResolution(db, marketId);
  if (!head) throw new PermanentJobError(`market ${marketId} has no resolution event`);
  if (head.event_id !== eventId) return { ...out, skipped: 'SUPERSEDED' };

  // Execution still in flight in this market: wait (the execution job expires it or records its fills).
  const { rows: pending } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM orders WHERE market_id = $1 AND status IN ('AUTHORIZED', 'SUBMITTING')`,
    [marketId],
  );
  out.inFlight = pending[0]!.n;

  // 1. Reports that were never settled.
  const done = new Set<string>();
  for (;;) {
    const { rows } = await db.query<{ id: string }>(
      `SELECT r.id FROM positions p JOIN trade_reports r ON r.id = p.report_id
        WHERE p.market_id = $1 AND p.status = 'OPEN'
          AND r.status = ANY ($4::text[])
          AND NOT (r.id = ANY ($2::uuid[]))
        ORDER BY r.id LIMIT $3`,
      // A dispute only flags OPEN reports; already-flagged ones wait for the determination.
      [
        marketId,
        [...done],
        BATCH,
        head.status === 'DISPUTED' ? ['OPEN'] : ['OPEN', 'RESOLUTION_REVIEW'],
      ],
    );
    if (rows.length === 0) break;
    for (const r of rows) {
      done.add(r.id);
      const res = await withTransaction(db, async (tx) => {
        await ctx.fence(tx);
        return settleOne(tx, r.id, marketId, eventId, ctx.now());
      });
      if (res === 'SETTLED') out.settled += 1;
      else if (res === 'REVIEW') out.reviewed += 1;
    }
  }

  // 2. Reports already settled through this path whose effective resolution changed. Tracked separately from
  // step 1: a report skipped there because an older event's job settled it meanwhile needs correcting here.
  const visited = new Set<string>();
  for (;;) {
    const { rows } = await db.query<{ report_id: string }>(
      `SELECT DISTINCT s.report_id FROM market_settlements s
        WHERE s.market_id = $1
          AND NOT EXISTS (SELECT 1 FROM market_settlements x WHERE x.report_id = s.report_id AND x.resolution_event_id = $2)
          AND NOT (s.report_id = ANY ($3::uuid[]))
        ORDER BY s.report_id LIMIT $4`,
      [marketId, eventId, [...visited], BATCH],
    );
    if (rows.length === 0) break;
    for (const r of rows) {
      visited.add(r.report_id);
      const res = await withTransaction(db, async (tx) => {
        await ctx.fence(tx);
        return correctOne(tx, r.report_id, marketId, eventId);
      });
      if (res === 'CORRECTED') out.corrected += 1;
      else if (res === 'REVIEW') out.reviewed += 1;
    }
  }
  return out;
}

/** Wrap as a job handler: defer while executions are in flight so late fills are also settled. */
export function settleMarketHandler(db: Db) {
  return async (job: JobRow, ctx: JobContext): Promise<JobResult> => {
    const r = await settleMarket(db, job, ctx);
    if (!r.skipped && r.inFlight > 0)
      return { defer: { delayMs: 15_000, reason: 'EXECUTION_IN_FLIGHT' } };
  };
}

async function headInTx(tx: Tx, marketId: string, eventId: string) {
  const head = await effectiveResolution(tx, marketId);
  return head && head.event_id === eventId ? head : null; // superseded meanwhile: the newer job applies
}

async function settleOne(
  tx: Tx,
  reportId: string,
  marketId: string,
  eventId: string,
  now: Date,
): Promise<'SETTLED' | 'REVIEW' | 'SKIPPED'> {
  const { rows } = await tx.query<{
    status: string;
    user_id: string;
    portfolio_id: string;
    currency: string;
  }>(
    `SELECT r.status, r.user_id, r.portfolio_id, pf.base_currency AS currency
       FROM trade_reports r JOIN portfolios pf ON pf.id = r.portfolio_id WHERE r.id = $1 FOR UPDATE OF r`,
    [reportId],
  );
  const rep = rows[0];
  if (!rep || !['OPEN', 'RESOLUTION_REVIEW'].includes(rep.status)) return 'SKIPPED';
  const head = await headInTx(tx, marketId, eventId);
  if (!head) return 'SKIPPED';
  const { rows: pos } = await tx.query<{
    outcome_id: string;
    quantity: string;
    cost_basis: string;
    realized_pnl: string;
    canonical: { outcomes: { outcomeId: string; payoutIfTrue: string }[] };
  }>(
    `SELECT p.outcome_id, p.quantity, p.cost_basis, p.realized_pnl, m.canonical
       FROM positions p JOIN markets m ON m.market_id = p.market_id
      WHERE p.report_id = $1 AND p.status = 'OPEN' FOR UPDATE OF p`,
    [reportId],
  );
  const p = pos[0];
  if (!p || dec(p.quantity).lessThanOrEqualTo(0)) return 'SKIPPED';
  // Already paid through the proposition (signal) path: never pay again here. The DB path guard is the
  // backstop; skipping explicitly keeps one such report from failing the whole market's settlement.
  const { rowCount: viaProposition } = await tx.query(
    `SELECT 1 FROM paper_settlements WHERE report_id = $1`,
    [reportId],
  );
  if (viaProposition) return 'SKIPPED';

  if (head.status === 'DISPUTED') {
    if (rep.status === 'RESOLUTION_REVIEW') return 'SKIPPED';
    await tx.query(`UPDATE trade_reports SET status = 'RESOLUTION_REVIEW' WHERE id = $1`, [
      reportId,
    ]);
    await appendReportEvent(
      tx,
      reportId,
      'TradeReportResolutionReview',
      'POST_TRADE',
      {
        resolutionEventId: eventId,
        status: 'DISPUTED',
        evidenceRef: head.evidence_ref,
        positionPreserved: true,
        dataClass: 'SYNTHETIC',
        note: 'Resolution is disputed: nothing is settled until the dispute is determined.',
      },
      ACTOR,
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: rep.user_id,
      action: 'trade.resolution_review',
      entityType: 'trade_report',
      entityId: reportId,
      correlationId: `resolution:${eventId}`,
    });
    return 'REVIEW';
  }

  const payoutIfTrue = dec(
    p.canonical.outcomes.find((o) => o.outcomeId === p.outcome_id)?.payoutIfTrue ?? '1',
  );
  const basis = {
    outcomeId: p.outcome_id,
    quantity: dec(p.quantity),
    costBasis: dec(p.cost_basis),
    payoutIfTrue,
  };
  const target = settlementTarget(basis, asResolution(head))!;
  const { rows: led } = await tx.query<{ id: string }>(
    `INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, amount, realized_pnl, currency, report_id, memo)
     VALUES ($1, $2, 'SETTLEMENT', $3, $4, $5, $6, $7) RETURNING id::text`,
    [
      rep.portfolio_id,
      rep.user_id,
      assertAccountingScale(target.payout),
      assertAccountingScale(target.realizedPnl),
      rep.currency,
      reportId,
      `Simulated ${target.basis} settlement of a SYNTHETIC market resolution (${head.source})`,
    ],
  );
  await tx.query(
    `INSERT INTO market_settlements (report_id, user_id, portfolio_id, market_id, resolution_event_id, kind, basis,
       quantity, cost_basis, payout_target, payout_delta, realized_pnl_delta, ledger_entry_id)
     VALUES ($1, $2, $3, $4, $5, 'SETTLEMENT', $6, $7, $8, $9, $9, $10, $11)`,
    [
      reportId,
      rep.user_id,
      rep.portfolio_id,
      marketId,
      eventId,
      target.basis,
      assertAccountingScale(basis.quantity),
      assertAccountingScale(basis.costBasis),
      assertAccountingScale(target.payout),
      assertAccountingScale(target.realizedPnl),
      led[0]!.id,
    ],
  );
  const realized = dec(p.realized_pnl).plus(target.realizedPnl);
  await tx.query(
    `UPDATE positions SET quantity = 0, cost_basis = 0, realized_pnl = $2, status = 'CLOSED', closed_at = now(), updated_at = now()
      WHERE report_id = $1`,
    [reportId, assertAccountingScale(realized)],
  );
  // The same now() as the position above: report, API and CSV name one closing time. A correction keeps it.
  await tx.query(`UPDATE trade_reports SET status = 'SETTLED', closed_at = now() WHERE id = $1`, [
    reportId,
  ]);
  await appendReportEvent(
    tx,
    reportId,
    'TradeReportSettled',
    'POST_TRADE',
    {
      resolutionEventId: eventId,
      resolution: head.status,
      winningOutcomeId: head.outcome_id,
      basis: target.basis,
      quantity: basis.quantity.toFixed(),
      costBasis: basis.costBasis.toFixed(),
      payout: target.payout.toFixed(),
      realizedPnlDelta: target.realizedPnl.toFixed(),
      realizedPnl: realized.toFixed(),
      source: head.source,
      dataClass: 'SYNTHETIC',
      note:
        target.basis === 'VOID'
          ? 'VOID: the remaining cost basis (including capitalised entry fees) is refunded; realized P&L 0.'
          : 'SIMULATED settlement from a SYNTHETIC resolution, derived from persisted fills and ledger entries.',
    },
    ACTOR,
  );
  await audit(tx, {
    actorType: 'SYSTEM',
    actorId: null,
    subjectUserId: rep.user_id,
    action: 'trade.settled',
    entityType: 'trade_report',
    entityId: reportId,
    correlationId: `resolution:${eventId}`,
    metadata: { basis: target.basis, payout: target.payout.toFixed(), at: now.toISOString() },
  });
  return 'SETTLED';
}

async function correctOne(
  tx: Tx,
  reportId: string,
  marketId: string,
  eventId: string,
): Promise<'CORRECTED' | 'REVIEW' | 'SKIPPED'> {
  const { rows } = await tx.query<{ status: string; user_id: string; currency: string }>(
    `SELECT r.status, r.user_id, pf.base_currency AS currency
       FROM trade_reports r JOIN portfolios pf ON pf.id = r.portfolio_id WHERE r.id = $1 FOR UPDATE OF r`,
    [reportId],
  );
  const rep = rows[0];
  if (!rep || rep.status !== 'SETTLED') return 'SKIPPED';
  const head = await headInTx(tx, marketId, eventId);
  if (!head) return 'SKIPPED';
  const { rows: hist } = await tx.query<{
    kind: string;
    resolution_event_id: string;
    quantity: string;
    cost_basis: string;
    payout_delta: string;
    portfolio_id: string;
  }>(
    `SELECT kind, resolution_event_id, quantity::text, cost_basis::text, payout_delta::text, portfolio_id
       FROM market_settlements WHERE report_id = $1 ORDER BY id`,
    [reportId],
  );
  if (hist.some((h) => h.resolution_event_id === eventId)) return 'SKIPPED'; // already applied
  const first = hist.find((h) => h.kind === 'SETTLEMENT');
  if (!first) return 'SKIPPED';
  const paid = hist.reduce<Decimal>((acc, h) => acc.plus(dec(h.payout_delta)), ZERO);
  const { rows: pos } = await tx.query<{
    outcome_id: string;
    realized_pnl: string;
    canonical: { outcomes: { outcomeId: string; payoutIfTrue: string }[] };
  }>(
    `SELECT p.outcome_id, p.realized_pnl, m.canonical FROM positions p JOIN markets m ON m.market_id = p.market_id
      WHERE p.report_id = $1`,
    [reportId],
  );
  const priorCorrections = hist
    .filter((h) => h.kind === 'CORRECTION')
    .reduce<Decimal>((acc, h) => acc.plus(dec(h.payout_delta)), ZERO);
  const p = pos[0]!;
  const base = {
    report: reportId,
    user: rep.user_id,
    portfolio: first.portfolio_id,
    quantity: first.quantity,
    cost: first.cost_basis,
  };

  if (head.status === 'DISPUTED') {
    await tx.query(
      `INSERT INTO market_settlements (report_id, user_id, portfolio_id, market_id, resolution_event_id, kind, basis,
         quantity, cost_basis, payout_target, payout_delta, realized_pnl_delta, ledger_entry_id)
       VALUES ($1, $2, $3, $4, $5, 'REVIEW', 'DISPUTED', $6, $7, NULL, 0, 0, NULL)`,
      [base.report, base.user, base.portfolio, marketId, eventId, base.quantity, base.cost],
    );
    await appendReportEvent(
      tx,
      reportId,
      'TradeReportResolutionReview',
      'POST_TRADE',
      {
        resolutionEventId: eventId,
        status: 'DISPUTED',
        afterSettlement: true,
        evidenceRef: head.evidence_ref,
        paidSoFar: paid.toFixed(),
        dataClass: 'SYNTHETIC',
        note: 'Resolution disputed after settlement: no cash moves until the dispute is determined.',
      },
      ACTOR,
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: rep.user_id,
      action: 'trade.resolution_review',
      entityType: 'trade_report',
      entityId: reportId,
      correlationId: `resolution:${eventId}`,
    });
    return 'REVIEW';
  }

  const payoutIfTrue = dec(
    p.canonical.outcomes.find((o) => o.outcomeId === p.outcome_id)?.payoutIfTrue ?? '1',
  );
  const target = settlementTarget(
    {
      outcomeId: p.outcome_id,
      quantity: dec(first.quantity),
      costBasis: dec(first.cost_basis),
      payoutIfTrue,
    },
    asResolution(head),
  )!;
  const delta = settlementDelta(target, paid);
  let ledgerId: string | null = null;
  if (!delta.isZero()) {
    const { rows: led } = await tx.query<{ id: string }>(
      `INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, amount, realized_pnl, currency, report_id, memo)
       VALUES ($1, $2, 'ADJUSTMENT', $3, $3, $4, $5, $6) RETURNING id::text`,
      [
        base.portfolio,
        rep.user_id,
        assertAccountingScale(delta),
        rep.currency,
        reportId,
        `Compensating settlement correction (${target.basis}) for a superseded SYNTHETIC resolution`,
      ],
    );
    ledgerId = led[0]!.id;
  }
  await tx.query(
    `INSERT INTO market_settlements (report_id, user_id, portfolio_id, market_id, resolution_event_id, kind, basis,
       quantity, cost_basis, payout_target, payout_delta, realized_pnl_delta, ledger_entry_id)
     VALUES ($1, $2, $3, $4, $5, 'CORRECTION', $6, $7, $8, $9, $10, $10, $11)`,
    [
      base.report,
      base.user,
      base.portfolio,
      marketId,
      eventId,
      target.basis,
      base.quantity,
      base.cost,
      assertAccountingScale(target.payout),
      assertAccountingScale(delta),
      ledgerId,
    ],
  );
  // The CLOSED position is final (positions_guard); the correction lives in the ledger and here.
  const realized = dec(p.realized_pnl).plus(priorCorrections).plus(delta);
  await appendReportEvent(
    tx,
    reportId,
    'TradeReportSettlementCorrected',
    'POST_TRADE',
    {
      resolutionEventId: eventId,
      supersedes: head.supersedes_event_id,
      resolution: head.status,
      winningOutcomeId: head.outcome_id,
      basis: target.basis,
      previouslyPaid: paid.toFixed(),
      targetPayout: target.payout.toFixed(),
      cashDelta: delta.toFixed(),
      realizedPnl: realized.toFixed(),
      dataClass: 'SYNTHETIC',
      note: 'Correction posted as a compensating ledger entry; earlier entries are unchanged.',
    },
    ACTOR,
  );
  await audit(tx, {
    actorType: 'SYSTEM',
    actorId: null,
    subjectUserId: rep.user_id,
    action: 'trade.settlement_corrected',
    entityType: 'trade_report',
    entityId: reportId,
    correlationId: `resolution:${eventId}`,
    metadata: { cashDelta: delta.toFixed(), basis: target.basis },
  });
  return 'CORRECTED';
}

/**
 * A report's realized P&L: the position's realized P&L (frozen when it closed) plus every post-settlement
 * correction. Equals Σ ledger_entries.amount for the report once it is closed or settled.
 */
export const REPORT_REALIZED_SQL = `(COALESCE(p.realized_pnl, 0) + COALESCE((SELECT SUM(s.realized_pnl_delta)
  FROM market_settlements s WHERE s.report_id = r.id AND s.kind = 'CORRECTION'), 0))`;
