import { loadConfig, type AppConfig } from '../src/config';

/** Runtime connection: the least-privilege synodos_app role, exactly as in staging/production. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://synodos_app:synodos_app_local@localhost:5432/synodos_test';

/** Owner connection: ONLY for resetting/migrating the test database and for privileged test fixtures. */
export const TEST_ADMIN_DATABASE_URL =
  process.env.TEST_ADMIN_DATABASE_URL ??
  'postgres://synodos:synodos_local_dev@localhost:5432/synodos_test';

/**
 * A per-file clone of the migrated test database (globalSetup copies it before any test runs). Use it for
 * files whose assertions depend on pipeline state that other files change by moving the injected clock
 * (the shared database is not monotonic in time across files). Names keep the `_test` suffix guard.
 */
export const ISOLATED_DATABASES = [
  'rights',
  'platform',
  'fairness',
  'alerts',
  'loop',
  'portfolio',
  'history',
  'reports',
  'scalp',
  'valuestop',
  'buyers',
  'sellers',
  'integrity',
  'killswitch',
  'killraces',
] as const;
export function isolatedUrl(url: string, name: (typeof ISOLATED_DATABASES)[number]): string {
  const u = new URL(url);
  u.pathname = u.pathname.replace(/_test$/, `_${name}_test`);
  return u.toString();
}

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    APP_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    DATABASE_MIGRATION_URL: TEST_ADMIN_DATABASE_URL,
    WEB_ORIGIN: 'http://localhost:3000',
    PUBLIC_WEB_URL: 'http://localhost:3000',
    MAIL_TRANSPORT: 'memory',
    AUTH_RATE_LIMIT_PER_MINUTE: '1000',
    PROVIDER_TIMEOUT_MS: '500',
    // Lets the whole suite run through a transaction-mode pooler (CI: PgBouncer, see ci.yml).
    ...(process.env.DATABASE_POOL_MODE
      ? { DATABASE_POOL_MODE: process.env.DATABASE_POOL_MODE }
      : {}),
    ...overrides,
  });
}
