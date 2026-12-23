import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { createSyntheticMarketData, type MarketDataProvider } from '@synodos/venues';
import type { AppConfig } from './config';
import type { Db } from './db/pool';
import { migrationStatus } from './db/migrate';
import { createPgRateLimitStore } from './db/rateLimitStore';
import { registerErrorHandler } from './errors';
import { loggerOptions } from './logger';
import { ConsoleMailer, type Mailer } from './mail/mailer';
import { IdentityService } from './auth/service';
import { registerAuthRoutes } from './auth/routes';
import { rateLimitKey, registerSecurityHooks } from './http/security';
import { registerMarketRoutes } from './markets/routes';
import { registerVenueRoutes } from './markets/venueRoutes';
import { registerPortfolioRoutes } from './portfolio/routes';
import { ReportService } from './reports/service';
import { registerReportRoutes } from './reports/routes';
import { registerSettingsRoutes } from './settings/routes';
import {
  DEFAULT_PAPER_ASSUMPTIONS,
  PaperExecutionEngine,
  type ExecutionPort,
} from './trading/execution';
import { PaperTradingService } from './trading/paperService';
import { TradeReportRepository } from './trading/repository';
import { registerTradingRoutes } from './trading/routes';
import { registerInternalRoutes } from './http/internalRoutes';
import { registerStagingGateRoutes } from './http/stagingGateRoutes';
import { createReconcileTrigger, type ReconcileTrigger } from './runtime';
import { createPipelineTrigger, pipelineConfig, type PipelineTrigger } from './intel/pipeline';
import { createIntelUniverse, type IntelUniverse } from './intel/universe';
import { registerIntelRoutes } from './intel/routes';
import { SignalPaperService } from './intel/signalPaper';
import { ForecastService } from './loop/forecasts';
import { registerLoopRoutes } from './loop/routes';
import { createPublicOfficialFundamentalAdapters } from './intel/publicOfficialAdapters';
import { registerFundamentalRoutes } from './intel/fundamentalRoutes';
import { registerEventStudyRoutes } from './intel/eventStudyRoutes';

export interface AppDeps {
  config: AppConfig;
  db: Db;
  provider?: MarketDataProvider;
  now?: () => Date;
  mailer?: Mailer;
  execution?: ExecutionPort;
  reports?: TradeReportRepository;
  /** When set, readiness also requires the database migrations to match this build. */
  migrationsDir?: string;
  /** Research universe override (tests / load harness). */
  universe?: IntelUniverse;
  /** Clock for reconciliation sweeps (tests). */
  reconcileClock?: () => Date;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Stale-order reconciliation trigger shared by the timer (server), requests (serverless) and cron. */
    reconcile: ReconcileTrigger;
    /** Signal pipeline trigger (ingest → generate → alerts → exits → settlement), same trigger model. */
    intel: PipelineTrigger;
  }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const now = deps.now ?? (() => new Date());
  // Default: the SYNTHETIC composite (two fictional venues). Never a real venue connection.
  // SYNTHETIC research universe (curated fixtures + optional generated universe; INTEL_UNIVERSE).
  const universe = deps.universe ?? createIntelUniverse(config.INTEL_UNIVERSE);
  const provider =
    deps.provider ?? createSyntheticMarketData({ now, universeSeeds: universe.seeds });

  const app = Fastify({
    logger: loggerOptions(config),
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(incoming)
        ? incoming
        : randomUUID();
    },
    bodyLimit: 256 * 1024,
    // Never `true`: that trusts a client-supplied X-Forwarded-For and makes rate limits bypassable.
    // Trust exactly the first N proxy hops (0 = none), as proxy-addr does for a numeric setting.
    trustProxy: (_address: string, hop: number) => hop < config.TRUST_PROXY_HOPS,
  });
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
    reply.header('cache-control', 'no-store');
  });

  registerErrorHandler(app);
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });
  await app.register(cookie);
  // Keyed on the proxy-asserted client IP when trusted (see CLIENT_IP_HEADER), else req.ip.
  // Ordering is guaranteed, not incidental: with global:false the limiter is a ROUTE-level onRequest hook,
  // and Fastify runs instance-level hooks (registerSecurityHooks' proxy-secret check, which sets
  // trustedClientIp) before route-level ones regardless of registration order. Proven by the
  // "rate-limit lifecycle" tests in test/auth.test.ts (fastify 5, @fastify/rate-limit 11).
  await app.register(rateLimit, {
    global: false,
    keyGenerator: rateLimitKey,
    // Shared across instances when configured (required for serverless; see db/rateLimitStore.ts).
    ...(config.RATE_LIMIT_STORE === 'postgres' ? { store: createPgRateLimitStore(db) } : {}),
    skipOnError: false, // a failing store rejects the request; it never disables the limit
  });

  const mailer = deps.mailer ?? new ConsoleMailer(app.log, config.APP_ENV);
  const identity = new IdentityService(db, config, mailer);
  registerSecurityHooks(app, config, identity);

  app.get('/health', async () => ({ status: 'ok', mode: 'PAPER', liveTrading: false }));
  // Liveness says the process runs; readiness says it can serve traffic correctly. A deployment whose
  // migrations failed or did not run is NOT ready.
  app.get('/health/ready', async (_req, reply) => {
    try {
      await db.query('SELECT 1');
    } catch {
      return reply.status(503).send({ status: 'database_unavailable' });
    }
    if (deps.migrationsDir) {
      const m = await migrationStatus(db, deps.migrationsDir);
      if (!m.upToDate) {
        return reply.status(503).send({
          status: 'migrations_out_of_sync',
          pending: m.pending.length,
          modified: m.modified.length,
        });
      }
    }
    return { status: 'ready' };
  });

  const trading = new PaperTradingService({
    db,
    provider,
    providerTimeoutMs: config.PROVIDER_TIMEOUT_MS,
    now,
    execution: deps.execution ?? new PaperExecutionEngine(DEFAULT_PAPER_ASSUMPTIONS),
    reports: deps.reports ?? new TradeReportRepository(),
    assumptions: DEFAULT_PAPER_ASSUMPTIONS,
    // Durable execution (ADR-005 amendment): a dedicated worker deployment executes; otherwise this
    // process expedites the job it just enqueued (through the same lease/fence/capacity path).
    executionMode: config.INTEL_PIPELINE_MODE === 'worker' ? 'worker' : 'expedite',
    executionDeadlineMs: config.ORDER_AUTHORIZED_TTL_MS,
    jobLeaseMs: config.WORKER_LEASE_MS,
  });
  const forecasts = new ForecastService({
    db,
    provider,
    providerTimeoutMs: config.PROVIDER_TIMEOUT_MS,
    now,
  });
  const reportService = new ReportService(db, provider, config.PROVIDER_TIMEOUT_MS, now);

  registerAuthRoutes(app, config, identity);
  registerSettingsRoutes(app, db);
  registerVenueRoutes(app, db, now);
  registerMarketRoutes(app, db, provider, config.PROVIDER_TIMEOUT_MS, now);
  registerTradingRoutes(app, trading);
  registerPortfolioRoutes(app, db, provider, config.PROVIDER_TIMEOUT_MS, now);
  registerReportRoutes(app, reportService, db, now);
  registerIntelRoutes(app, db, new SignalPaperService({ db, trading, now }), now, universe);
  registerLoopRoutes(app, db, forecasts);
  registerFundamentalRoutes(app, db, now);
  registerEventStudyRoutes(app, db, now);

  const reconcile = createReconcileTrigger(db, config, app.log, deps.reconcileClock);
  app.decorate('reconcile', reconcile);
  const intel = createPipelineTrigger({
    db,
    provider,
    providerTimeoutMs: config.PROVIDER_TIMEOUT_MS,
    now,
    trading,
    intervalMs: config.INTEL_PIPELINE_INTERVAL_MS,
    log: app.log,
    universe,
    mode: config.INTEL_PIPELINE_MODE,
    fundamentalEventAdapters: createPublicOfficialFundamentalAdapters(),
    cfg: pipelineConfig(config),
  });
  app.decorate('intel', intel);
  registerInternalRoutes(app, config, reconcile, intel, db);
  registerStagingGateRoutes(app, db);
  return app;
}
