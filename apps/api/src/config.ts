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
    // PEM file with the CA that signs the database server certificate (e.g. the Supabase or Render CA).
    // Needed for verify-full when the CA is not in the system trust store. Read at startup; a missing or
    // unreadable file aborts startup.
    DATABASE_SSL_CA_FILE: z.string().min(1).optional(),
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
    // Owner credential used ONLY to run migrations. The runtime DATABASE_URL must be the
    // least-privilege synodos_app role (migration 0007). Optional locally (falls back to DATABASE_URL).
    DATABASE_MIGRATION_URL: z.string().url().optional(),
    // Shared secret proving a request came through the SYNODOS web proxy. Required when deployed so
    // the API cannot be called directly (which would also allow X-Forwarded-For spoofing).
    INTERNAL_PROXY_SECRET: z.string().min(32).optional(),
    // Stale-order reconciliation (paper). 0 disables the periodic run.
    RECONCILE_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(30_000),
    // Signal pipeline (ingest → generate → alerts → exit monitor → settle) over SYNTHETIC data. 0 disables
    // the periodic run (the CRON_SECRET-protected /internal/pipeline route still works).
    INTEL_PIPELINE_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(60_000),
    // Where background work runs: `inline` (API process timer / serverless requests; PR #5 behaviour),
    // `worker` (dedicated `src/worker.ts` process; the API only enqueues), or `off`.
    INTEL_PIPELINE_MODE: z.enum(['inline', 'worker', 'off']).default('inline'),
    // SYNTHETIC research universe size: demo | small | medium | large | stress | <n> propositions.
    INTEL_UNIVERSE: z
      .string()
      .regex(/^(demo|small|medium|large|stress|\d{1,5})$/)
      .default('demo'),
    INTEL_EVAL_INTERVAL_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(60_000),
    INTEL_CATALOG_PAGE_SIZE: z.coerce.number().int().min(10).max(2_000).default(200),
    INTEL_EVAL_PAGE_SIZE: z.coerce.number().int().min(10).max(5_000).default(500),
    // Backpressure: the planner stops enqueuing evaluations while this many are already queued.
    INTEL_MAX_QUEUED_EVALUATIONS: z.coerce.number().int().min(100).max(1_000_000).default(20_000),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
    WORKER_LEASE_MS: z.coerce.number().int().min(5_000).max(600_000).default(60_000),
    WORKER_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(1_000),
    WORKER_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).max(120_000).default(20_000),
    // Fairness: at most this many RUNNING jobs per queue (per data source / venue / category).
    WORKER_QUEUE_RUNNING_CAP: z.coerce.number().int().min(1).max(256).default(8),
    // Optional loopback liveness/readiness endpoint for the worker process (0 = none).
    WORKER_HEALTH_PORT: z.coerce.number().int().min(0).max(65_535).default(0),
    // Provider fan-out bounds (per synthetic venue, and across all venues).
    VENUE_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    PROVIDER_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(128).default(16),
    JOB_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(48),
    ORDER_AUTHORIZED_TTL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(60_000),
    ORDER_UNKNOWN_TTL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(60_000),
    // Bearer secret for the scheduled reconciliation trigger (GET/POST /internal/reconcile). Unset = the
    // route does not exist. Serverless hosts need it for idle-period sweeps (Vercel Cron sends it as
    // `Authorization: Bearer <CRON_SECRET>`).
    CRON_SECRET: z.string().min(32).optional(),
    // Where rate-limit counters live. `memory` is per process (correct only with ONE instance);
    // `postgres` is shared across instances (required for serverless, see db/rateLimitStore.ts).
    RATE_LIMIT_STORE: z.enum(['memory', 'postgres']).default('memory'),
    // `session`: direct connection or a session-mode pooler. `transaction`: a transaction-mode pooler
    // (Supabase Supavisor :6543, PgBouncer) for serverless clients. Transaction poolers reject per-connection
    // startup parameters, so the statement timeout must then be set on the ROLE (create-app-role.sql);
    // startup refuses to run in transaction mode without it.
    DATABASE_POOL_MODE: z.enum(['session', 'transaction']).default('session'),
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
    if (env.APP_ENV === 'production' && env.DATABASE_SSL !== 'verify-full') {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_SSL'],
        message: 'production requires verify-full (certificate and host verification)',
      });
    }
    if (env.DATABASE_SSL_CA_FILE && env.DATABASE_SSL !== 'verify-full') {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_SSL_CA_FILE'],
        message: 'only meaningful with DATABASE_SSL=verify-full',
      });
    }
    if (deployed && !env.INTERNAL_PROXY_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['INTERNAL_PROXY_SECRET'],
        message: 'Required outside local/test (at least 32 characters)',
      });
    }
    if (deployed && env.DATABASE_MIGRATION_URL && env.DATABASE_MIGRATION_URL === env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'Runtime and migration credentials must differ outside local/test',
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
