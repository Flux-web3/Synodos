// Serverless request handler for the SYNODOS API (Web Fetch API: Request in, Response out).
//
// Used where there is no long-running process: a Vercel Function, or in-process from the Next.js
// /api/[...path] route handler (embedded mode, so the API has no public URL of its own). It differs from
// server.ts only in process lifecycle; the Fastify application, every hook (proxy secret, CSRF, session,
// security headers, rate limits) and every route are identical:
//
//   - never calls listen(); requests are dispatched with Fastify's inject(), which runs the full request
//     lifecycle (onRequest hooks, parsing, validation, handlers, onSend, error handler);
//   - initialises once per instance (memoised), even under concurrent first requests;
//   - never migrates. Deployed instances VERIFY migrations and runtime-role privileges and, on any problem,
//     answer every request with 503 instead of serving (fail closed, without crash-looping);
//   - never starts a timer: reconciliation runs on incoming requests at most once per
//     RECONCILE_INTERVAL_MS (see runtime.ts) and from the CRON_SECRET-protected /internal/reconcile route.
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppDeps } from './app';
import { loadConfig, type AppConfig } from './config';
import { resolveMigrationsDir } from './db/migrate';
import { createPool, type Db } from './db/pool';
import { isDeployed, startupProblems } from './runtime';
import { syncReferenceData } from './trading/referenceData';

type Ready = { ok: true; app: FastifyInstance; db: Db } | { ok: false; db: Db | null };

export interface FetchHandlerOptions {
  /** Environment to load the config from (default: process.env). */
  env?: Record<string, string | undefined>;
  /** Extra app dependencies (tests). */
  deps?: Partial<Omit<AppDeps, 'config' | 'db'>>;
  /** After a failed initialisation, wait this long before trying again (default 30 s). */
  retryAfterMs?: number;
}

export interface FetchHandler {
  (request: Request): Promise<Response>;
  /** Closes the app and the database pool (tests, graceful shutdown). */
  close(): Promise<void>;
  /** Number of initialisations performed (tests: proves memoisation). */
  initCount(): number;
}

/** Problems that make a configuration unfit for serverless execution, checked before anything runs. */
export function serverlessConfigProblems(config: AppConfig): string[] {
  const problems: string[] = [];
  if (isDeployed(config) && config.RATE_LIMIT_STORE !== 'postgres')
    problems.push(
      'RATE_LIMIT_STORE=postgres is required for serverless: in-memory counters are per instance, so ' +
        'brute-force limits would multiply with the number of instances and reset on every cold start',
    );
  if (isDeployed(config) && !config.CRON_SECRET)
    problems.push(
      'CRON_SECRET is required for serverless: idle-period reconciliation runs only via /internal/reconcile',
    );
  return problems;
}

const UNAVAILABLE = () =>
  Response.json(
    { error: { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' } },
    { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '30' } },
  );

export function createFetchHandler(options: FetchHandlerOptions = {}): FetchHandler {
  const retryAfterMs = options.retryAfterMs ?? 30_000;
  let ready: Promise<Ready> | null = null;
  let failedAt = 0;
  let inits = 0;

  async function init(): Promise<Ready> {
    inits += 1;
    let db: Db | null = null;
    try {
      const config = loadConfig(options.env ?? process.env);
      const configProblems = serverlessConfigProblems(config);
      if (configProblems.length) {
        for (const p of configProblems) console.error(`[serverless] FATAL: ${p}`);
        return { ok: false, db: null };
      }
      db = createPool(config);
      const migrationsDir = resolveMigrationsDir();
      const problems = await startupProblems(db, migrationsDir, config.DATABASE_POOL_MODE);
      for (const p of problems)
        console.error(
          `[serverless] ${isDeployed(config) ? 'FATAL' : 'WARNING (local/test only)'}: ${p}`,
        );
      if (problems.length && isDeployed(config)) return { ok: false, db };
      await syncReferenceData(db);
      const app = await buildApp({ ...options.deps, config, db, migrationsDir });
      await app.ready();
      return { ok: true, app, db };
    } catch (err) {
      // Never echo configuration values; loadConfig errors already name variables only.
      console.error(`[serverless] initialisation failed: ${(err as Error).message}`);
      return { ok: false, db };
    }
  }

  async function getReady(): Promise<Ready> {
    if (ready) {
      const r = await ready;
      if (r.ok || Date.now() - failedAt < retryAfterMs) return r;
      // Retry after a back-off: a database that was briefly unreachable must not take the instance
      // down for its whole lifetime, and a broken deployment must not hammer the database.
      await r.db?.end().catch(() => undefined);
      ready = null;
    }
    ready = init().then((r) => {
      if (!r.ok) failedAt = Date.now();
      return r;
    });
    return ready;
  }

  const handler = (async (request: Request): Promise<Response> => {
    const r = await getReady();
    if (!r.ok) return UNAVAILABLE();
    await r.app.reconcile.maybeRun();
    await r.app.intel.maybeRun();

    const url = new URL(request.url);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const res = await r.app.inject({
      method: request.method as 'GET',
      url: `${url.pathname}${url.search}`,
      headers,
      payload: hasBody ? Buffer.from(await request.arrayBuffer()) : undefined,
    });

    const out = new Headers();
    for (const [key, value] of Object.entries(res.headers)) {
      if (value === undefined || key === 'content-length' || key === 'transfer-encoding') continue;
      if (Array.isArray(value)) for (const v of value) out.append(key, String(v));
      else out.set(key, String(value));
    }
    const nullBody = res.statusCode === 204 || res.statusCode === 304 || request.method === 'HEAD';
    return new Response(nullBody ? null : res.rawPayload, { status: res.statusCode, headers: out });
  }) as FetchHandler;

  handler.close = async () => {
    if (!ready) return;
    const r = await ready;
    if (r.ok) await r.app.close();
    await r.db?.end().catch(() => undefined);
    ready = null;
  };
  handler.initCount = () => inits;
  return handler;
}
