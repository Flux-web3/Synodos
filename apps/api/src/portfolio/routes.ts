import type { FastifyInstance } from 'fastify';
import { dec, markToExecutableBid, toDecimalString, ZERO } from '@synodos/domain';
import { withTimeout, type MarketDataProvider } from '@synodos/venues';
import type { Db } from '../db/pool';
import { authOf, requireAuth } from '../http/security';
import { getPortfolio } from '../trading/repository';

export function registerPortfolioRoutes(
  app: FastifyInstance,
  db: Db,
  provider: MarketDataProvider,
  timeoutMs: number,
): void {
  app.get('/portfolio', { preHandler: requireAuth }, async (req) => {
    const userId = authOf(req).user.id;
    const p = await getPortfolio(db, userId);
    const [{ rows: cashRows }, { rows: positions }, { rows: ledger }] = await Promise.all([
      db.query<{ cash: string; realized: string; fees: string }>(
        `SELECT COALESCE(SUM(amount), 0) AS cash, COALESCE(SUM(realized_pnl), 0) AS realized,
                COALESCE(-SUM(amount) FILTER (WHERE entry_type = 'FEE'), 0) AS fees FROM ledger_entries WHERE portfolio_id = $1`,
        [p.id],
      ),
      db.query(
        `SELECT p.id, p.report_id, p.market_id, p.outcome_id, p.quantity, p.cost_basis, p.realized_pnl, p.fees_paid, p.opened_at, m.question, r.engine, r.trade_type
           FROM positions p JOIN markets m ON m.market_id = p.market_id JOIN trade_reports r ON r.id = p.report_id
          WHERE p.portfolio_id = $1 AND p.status = 'OPEN' ORDER BY p.opened_at DESC`,
        [p.id],
      ),
      db.query(
        `SELECT id, entry_type, fee_type, amount, realized_pnl, currency, report_id, memo, created_at FROM ledger_entries
          WHERE portfolio_id = $1 ORDER BY id DESC LIMIT 50`,
        [p.id],
      ),
    ]);
    let unrealized = ZERO;
    let marksComplete = true;
    const items = [];
    for (const pos of positions) {
      let mark: Record<string, unknown> = { kind: 'UNAVAILABLE' };
      try {
        const [book, fees] = await Promise.all([
          withTimeout(provider.venue, timeoutMs, () =>
            provider.getOrderBook(pos.market_id, pos.outcome_id),
          ),
          withTimeout(provider.venue, timeoutMs, () => provider.getFeeSchedule(pos.market_id)),
        ]);
        const m = markToExecutableBid(
          {
            quantity: dec(pos.quantity),
            costBasis: dec(pos.cost_basis),
            realizedPnl: dec(pos.realized_pnl),
            feesPaid: dec(pos.fees_paid),
          },
          book.bids,
          fees,
        );
        unrealized = unrealized.plus(m.unrealizedPnl);
        mark = {
          kind: 'ESTIMATE',
          asOf: book.provenance.receivedAt,
          dataClass: book.provenance.dataClass,
          liquidationValue: toDecimalString(m.liquidationValue),
          unrealizedPnl: toDecimalString(m.unrealizedPnl),
          fullyLiquidatable: m.fullyLiquidatable,
        };
      } catch {
        marksComplete = false;
      }
      items.push({ ...pos, mark });
    }
    const c = cashRows[0]!;
    return {
      label: 'PAPER / SIMULATED',
      portfolioId: p.id,
      currency: p.base_currency,
      startingCash: p.starting_cash,
      cash: c.cash,
      realizedPnl: c.realized,
      feesPaid: c.fees,
      unrealizedPnl: {
        value: toDecimalString(unrealized),
        complete: marksComplete,
        method: 'Executable-bid liquidation value net of exit fees (estimate)',
      },
      positions: items,
      recentLedger: ledger,
    };
  });
}
