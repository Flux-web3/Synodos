import type { FastifyServerOptions } from 'fastify';
import type { AppConfig } from './config';

/** Structured JSON logs with credential redaction. Bodies are never logged. */
export function loggerOptions(config: AppConfig): FastifyServerOptions['logger'] {
  if (config.LOG_LEVEL === 'silent') return false;
  return {
    level: config.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'req.headers["x-api-key"]',
        'res.headers["set-cookie"]',
        '*.password',
        '*.newPassword',
        '*.currentPassword',
        '*.token',
      ],
      censor: '[REDACTED]',
    },
    base: { service: 'synodos-api', env: config.APP_ENV },
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
  };
}
