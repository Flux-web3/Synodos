import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { MockMarketDataProvider, type MarketDataProvider } from '@synodos/venues';
import type { AppConfig } from './config';
import type { Db } from './db/pool';
import { migrationStatus } from './db/migrate';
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
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const now = deps.now ?? (() => new Date());
  const provider = deps.provider ?? new MockMarketDataProvider({ now });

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
  await app.register(rateLimit, { global: false, keyGenerator: rateLimitKey });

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
  });
  const reportService = new ReportService(db, provider, config.PROVIDER_TIMEOUT_MS, now);

  registerAuthRoutes(app, config, identity);
  registerSettingsRoutes(app, db);
  registerVenueRoutes(app, db, now);
  registerMarketRoutes(app, db, provider, config.PROVIDER_TIMEOUT_MS, now);
  registerTradingRoutes(app, trading);
  registerPortfolioRoutes(app, db, provider, config.PROVIDER_TIMEOUT_MS);
  registerReportRoutes(app, reportService);
  return app;
}
