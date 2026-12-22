import type { FastifyBaseLogger } from 'fastify';
import { PortfolioInvariantError } from '@synodos/domain';
import { AppError } from '../errors';

/** Figures that fail an invariant are refused and logged for the operator; they are never adjusted. */
export async function reconciled<T>(
  log: FastifyBaseLogger,
  context: { portfolioId: string } | { userId: string },
  compute: () => T | Promise<T>,
): Promise<T> {
  try {
    return await compute();
  } catch (err) {
    if (!(err instanceof PortfolioInvariantError)) throw err;
    log.error({ err, invariant: err.invariant, ...context }, 'portfolio figures do not reconcile');
    throw new AppError('INTERNAL', 500, 'Portfolio figures do not reconcile; none are shown', {
      invariant: err.invariant,
    });
  }
}
