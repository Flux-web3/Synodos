import { loadConfig, type AppConfig } from '../src/config';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://synodos:synodos_local_dev@localhost:5432/synodos_test';

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    APP_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    WEB_ORIGIN: 'http://localhost:3000',
    PUBLIC_WEB_URL: 'http://localhost:3000',
    MAIL_TRANSPORT: 'memory',
    AUTH_RATE_LIMIT_PER_MINUTE: '1000',
    PROVIDER_TIMEOUT_MS: '500',
    ...overrides,
  });
}
