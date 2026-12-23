import { loadConfig, type AppConfig } from '../src/config';
import { explicitDatabase } from '../../../scripts/db/explicit-database.mjs';

/** Runtime connection: the least-privilege synodos_app role, exactly as in staging/production. */
export const TEST_DATABASE_URL = explicitDatabase('TEST_DATABASE_URL', '_test');

/** Owner connection: ONLY for resetting/migrating the test database and for privileged test fixtures. */
export const TEST_ADMIN_DATABASE_URL = explicitDatabase('TEST_ADMIN_DATABASE_URL', '_test');

/**
 * Per-file database clones: each suite gets a migrated and seeded isolated database.
 * Names keep the mandatory _test suffix.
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
  'settlement',
  'fundamental',
  'eventstudy',
  'wiring',
  'studyroute',
  'recovery',
  'isolation',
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
    ...(process.env.DATABASE_POOL_MODE
      ? { DATABASE_POOL_MODE: process.env.DATABASE_POOL_MODE }
      : {}),
    ...overrides,
  });
}
