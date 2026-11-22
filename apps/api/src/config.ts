import { z } from 'zod';
import { isDecimalString } from '@synodos/domain';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const EnvSchema = z
  .object({
    APP_ENV: z.enum(['local', 'test', 'staging', 'production']),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: z.string().url(),
    DATABASE_SSL: z.enum(['disable', 'require', 'verify-full']).default('disable'),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(10_000),
    WEB_ORIGIN: z.string().url(),
    PUBLIC_WEB_URL: z.string().url(),
    SESSION_IDLE_HOURS: z.coerce.number().int().min(1).max(72).default(12),
    SESSION_ABSOLUTE_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    COOKIE_SECURE: bool.optional(),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(10),
    PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
    PAPER_STARTING_CASH: z.string().refine(isDecimalString).default('10000'),
    PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(3000),
    MAIL_TRANSPORT: z.enum(['console', 'memory']).default('console'),
    // Number of trusted reverse-proxy hops in front of the API (0 = trust none). Must match the real
    // deployment chain, otherwise client IPs (and rate limiting) are either spoofable or shared.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  })
  .superRefine((env, ctx) => {
    const deployed = env.APP_ENV === 'staging' || env.APP_ENV === 'production';
    if (deployed && env.DATABASE_SSL === 'disable') {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_SSL'],
        message: 'TLS is required outside local/test',
      });
    }
    if (deployed && env.COOKIE_SECURE === false) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'Secure cookies are required outside local/test',
      });
    }
    if (deployed && env.MAIL_TRANSPORT !== 'console') {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_TRANSPORT'],
        message: 'memory mailer is test-only',
      });
    }
    if (deployed && !env.WEB_ORIGIN.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message: 'WEB_ORIGIN must be https outside local/test',
      });
    }
  });

export type AppConfig = Omit<z.infer<typeof EnvSchema>, 'COOKIE_SECURE'> & {
  COOKIE_SECURE: boolean;
};

/** Parse and validate configuration once at startup; invalid config aborts the process. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Report variable names and problems only — never values (they may be secrets).
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const c = parsed.data;
  const secureDefault = c.APP_ENV === 'staging' || c.APP_ENV === 'production';
  return { ...c, COOKIE_SECURE: c.COOKIE_SECURE ?? secureDefault };
}
