import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  computePortfolio,
  PortfolioInvariantError,
  toDecimalString,
  type BreakdownGroup,
  type Decimal,
  type FigureSet,
  type PortfolioBreakdown,
} from '@synodos/domain';
import type { MarketDataProvider } from '@synodos/venues';
import type { Db } from '../db/pool';
import { AppError } from '../errors';
import { authOf, requireAuth } from '../http/security';
import { readPortfolioFacts } from './facts';
import { markView, valuePositions } from './valuation';

const Query = z.object({ breakdown: z.enum(['true', 'false']).optional() });

const orNull = (v: Decimal | null) => v && toDecimalString(v);
const figures = (f: FigureSet) => ({
  reports: f.reports,
  openPositions: f.openPositions,
  unpricedPositions: f.unpriced,
  partiallyPricedPositions: f.partiallyPriced,
  realizedPnl: toDecimalString(f.realized),
  unrealizedPnl: orNull(f.unrealized),
  netPnl: orNull(f.net),
  feesPaid: toDecimalString(f.fees),
  corrections: toDecimalString(f.corrections),
  openCostBasis: toDecimalString(f.openCostBasis),
});
const group = (g: BreakdownGroup) => ({ key: g.key, label: g.label, ...figures(g) });

export function registerPortfolioRoutes(
  app: FastifyInstance,
  db: Db,
  provider: MarketDataProvider,
  timeoutMs: number,
  now: () => Date,
): void {
  app.get('/portfolio', { preHandler: requireAuth }, async (req) => {
    const userId = authOf(req).user.id;
    const query = Query.parse(req.query);
    // Prices are fetched after the snapshot closes: a slow provider never holds a database connection.
    const facts = await readPortfolioFacts(db, userId, provider.venue);
    const { portfolio, accounting, openPositions } = facts;
    const valued = await valuePositions(
      { provider, timeoutMs, now },
      openPositions,
      facts.rights,
      facts.riskPolicy,
    );

    let result: PortfolioBreakdown;
    try {
      result = computePortfolio({
        ...accounting,
        valuations: new Map([...valued].map(([id, v]) => [id, v.valuation])),
      });
    } catch (err) {
      if (!(err instanceof PortfolioInvariantError)) throw err;
      req.log.error(
        { err, invariant: err.invariant, portfolioId: portfolio.id },
        'portfolio figures do not reconcile',
      );
      throw new AppError('INTERNAL', 500, 'Portfolio figures do not reconcile; none are shown', {
        invariant: err.invariant,
      });
    }
    const unattributedReports = accounting.reports.filter(
      (r) => !r.venueId || !r.strategyId || !r.strategyVersion,
    ).length;
    if (accounting.unattributed.rows > 0 || unattributedReports > 0)
      req.log.warn(
        {
          portfolioId: portfolio.id,
          ledgerRows: accounting.unattributed.rows,
          reports: unattributedReports,
        },
        'portfolio has unattributed amounts',
      );

    const { totals } = result;
    const total = figures(totals);
    return {
      label: 'PAPER / SIMULATED',
      portfolioId: portfolio.id,
      currency: portfolio.base_currency,
      snapshotAt: facts.snapshotAt.toISOString(),
      startingCash: portfolio.starting_cash,
      cash: toDecimalString(accounting.ledger.cash),
      realizedPnl: total.realizedPnl,
      feesPaid: total.feesPaid,
      corrections: total.corrections,
      netPnl: total.netPnl,
      unrealizedPnl: {
        value: total.unrealizedPnl,
        complete: totals.unpriced === 0,
        openPositions: totals.openPositions,
        unpricedPositions: totals.unpriced,
        partiallyPricedPositions: totals.partiallyPriced,
        method: 'Executable-bid liquidation value net of exit fees (estimate)',
      },
      positions: openPositions.map((p) => ({ ...p, mark: markView(p, valued.get(p.report_id)) })),
      recentLedger: facts.recentLedger,
      ...(query.breakdown === 'true' && {
        breakdown: {
          venue: result.venue.map(group),
          market: result.market.map(group),
          strategy: result.strategy.map((s) => ({ ...group(s), versions: s.versions.map(group) })),
        },
      }),
    };
  });
}
