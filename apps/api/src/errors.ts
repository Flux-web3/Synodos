import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'CSRF_REJECTED'
  | 'RISK_REJECTED'
  | 'TRADE_NOT_PERMITTED'
  | 'REPORT_PERSISTENCE_FAILED'
  | 'REPORT_INTEGRITY_FAILURE'
  | 'EXECUTION_RECORDING_FAILED'
  | 'PROVIDER_UNAVAILABLE'
  | 'DATA_RIGHTS_DENIED'
  | 'EMAIL_DELIVERY_UNAVAILABLE'
  | 'SERVICE_BUSY'
  | 'INTERNAL';

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly statusCode: number,
    message: string,
    readonly details?: unknown,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError('NOT_FOUND', 404, `${what} not found`);

/** One consistent error envelope: { error: { code, message, details?, requestId } }. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | AppError | ZodError | Error, req, reply) => {
    const requestId = req.id;
    if (err instanceof AppError) {
      if (err.statusCode >= 500) req.log.error({ err, code: err.code }, err.message);
      return reply
        .status(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details, requestId } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Request validation failed',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          requestId,
        },
      });
    }
    const fe = err as FastifyError;
    if (fe.statusCode === 429) {
      return reply
        .status(429)
        .send({ error: { code: 'RATE_LIMITED', message: 'Too many requests', requestId } });
    }
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      return reply
        .status(fe.statusCode)
        .send({ error: { code: 'VALIDATION_FAILED', message: fe.message, requestId } });
    }
    req.log.error({ err }, 'unhandled error');
    // Never leak internals to the client.
    return reply
      .status(500)
      .send({ error: { code: 'INTERNAL', message: 'Internal error', requestId } });
  });
  app.setNotFoundHandler((req, reply) =>
    reply
      .status(404)
      .send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: req.id } }),
  );
}
