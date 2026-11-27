import { defineConfig, devices } from '@playwright/test';

// Isolated E2E stack: its own database and ports, so it never touches the dev environment.
// Runtime connection uses the least-privilege role; the owner credential only resets and migrates.
const E2E_DB =
  process.env.E2E_DATABASE_URL ??
  'postgres://synodos_app:synodos_app_local@localhost:5432/synodos_e2e';
const E2E_ADMIN_DB =
  process.env.E2E_ADMIN_DATABASE_URL ??
  'postgres://synodos:synodos_local_dev@localhost:5432/synodos_e2e';
// Production-like: the API rejects calls that do not come through the web proxy (test-only value).
const E2E_PROXY_SECRET = 'e2e-only-proxy-secret-not-used-anywhere-else';
const API_PORT = 4100;
const WEB_PORT = 3100;
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const chromiumPath =
  process.env.PLAYWRIGHT_CHROMIUM_PATH ??
  (process.env.CI ? undefined : '/opt/pw-browsers/chromium');

// E2E_API_MODE=embedded runs the whole suite against ONE Next.js server with the API dispatched
// in-process (apps/web/src/lib/apiTransport.ts), as a single Vercel project would. Default: HTTP mode.
const EMBEDDED = process.env.E2E_API_MODE === 'embedded';
const GATED_API_PORT = 4101;
const GATED_WEB_PORT = 3101;
const GATED_ORIGIN = `http://localhost:${GATED_WEB_PORT}`;
/** Test-only scheduler bearer secret (exported for the gate spec). Not a secret. */
export const E2E_CRON_SECRET = 'e2e-cron-'.repeat(5);
/** Test-only staging access key (exported for the gate spec). Not a secret. */
export const E2E_STAGING_ACCESS_SECRET = 'e2e-staging-key-'.repeat(3);

const apiEnv = (origin: string) => ({
  APP_ENV: 'test',
  LOG_LEVEL: 'warn',
  DATABASE_URL: E2E_DB,
  DATABASE_MIGRATION_URL: E2E_ADMIN_DB,
  INTERNAL_PROXY_SECRET: E2E_PROXY_SECRET,
  WEB_ORIGIN: origin,
  PUBLIC_WEB_URL: origin,
  MAIL_TRANSPORT: 'console',
  AUTH_RATE_LIMIT_PER_MINUTE: '200',
  // 50 generated propositions on top of the curated fixtures, so discovery and cursor paging span pages.
  INTEL_UNIVERSE: 'small',
});

/** API process. Only the first one resets the database; the second waits for it, then serves. */
const api = (port: number, origin: string, reset: boolean) => ({
  command: reset
    ? 'pnpm exec tsx scripts/ensure-app-role.ts && pnpm exec tsx scripts/reset-test-db.ts && pnpm exec tsx src/server.ts'
    : `until curl -sf http://127.0.0.1:${API_PORT}/health/ready >/dev/null; do sleep 1; done; pnpm exec tsx src/server.ts`,
  cwd: '../api',
  url: `http://127.0.0.1:${port}/health/ready`,
  reuseExistingServer: false,
  timeout: 90_000,
  env: {
    ...apiEnv(origin),
    PORT: String(port),
    HOST: '127.0.0.1',
    // The gated stack's API also serves the scheduled trigger (test-only value, not a secret).
    ...(reset ? {} : { CRON_SECRET: E2E_CRON_SECRET }),
  },
});

const web = {
  command: `pnpm exec next start --port ${WEB_PORT}`,
  url: `${WEB_ORIGIN}/login`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    API_ORIGIN: `http://127.0.0.1:${API_PORT}`,
    INTERNAL_PROXY_SECRET: E2E_PROXY_SECRET,
    // Emulates a platform that overwrites X-Forwarded-For at its edge (Vercel). Test-only: locally the
    // header is client-supplied, which is exactly why this is opt-in and off by default.
    TRUSTED_CLIENT_IP_HEADER: 'x-forwarded-for',
    NEXT_TELEMETRY_DISABLED: '1',
    // The installable app is an implemented but NOT activated capability (DEC-016); these suites test it
    // as activated. The gated staging tier below keeps the default (off) and asserts it.
    PWA_ENABLED: 'true',
  },
};

/** Staging-mode web tier (access gate ON) in front of its own API, for e2e/staging-gate.spec.ts. */
const gatedWeb = {
  command: `pnpm exec next start --port ${GATED_WEB_PORT}`,
  url: `${GATED_ORIGIN}/staging-access`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    APP_ENV: 'staging',
    STAGING_ACCESS_SECRET: E2E_STAGING_ACCESS_SECRET,
    WEB_ORIGIN: GATED_ORIGIN,
    API_ORIGIN: `http://127.0.0.1:${GATED_API_PORT}`,
    INTERNAL_PROXY_SECRET: E2E_PROXY_SECRET,
    TRUSTED_CLIENT_IP_HEADER: 'x-forwarded-for',
    NEXT_TELEMETRY_DISABLED: '1',
  },
};

/** Single server: release-style reset + migrate, then Next.js with the API in-process. */
const embeddedWeb = {
  command:
    'pnpm --dir ../api exec tsx scripts/ensure-app-role.ts && pnpm --dir ../api exec tsx scripts/reset-test-db.ts && ' +
    'pnpm --dir ../api exec tsx src/db/migrateCli.ts && ' +
    `pnpm exec next start --port ${WEB_PORT}`,
  url: `${WEB_ORIGIN}/login`,
  reuseExistingServer: false,
  timeout: 90_000,
  env: {
    ...apiEnv(WEB_ORIGIN),
    API_EMBEDDED_MODULE: new URL('../api/dist/serverless.js', import.meta.url).pathname,
    TRUSTED_CLIENT_IP_HEADER: 'x-forwarded-for',
    NEXT_TELEMETRY_DISABLED: '1',
    PWA_ENABLED: 'true',
  },
};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: chromiumPath ? { executablePath: chromiumPath } : {},
      },
    },
  ],
  // Embedded mode has no API listener, so tests that address the API port directly do not apply there.
  // This embedded run uses APP_ENV=test (no gate). The gate in EMBEDDED mode, with the full staging
  // configuration (TLS verify-full, two instances), is covered by playwright.embedded-staging.config.ts.
  testIgnore: EMBEDDED ? ['**/staging-gate.spec.ts'] : [],
  webServer: EMBEDDED
    ? [embeddedWeb]
    : [api(API_PORT, WEB_ORIGIN, true), web, api(GATED_API_PORT, GATED_ORIGIN, false), gatedWeb],
});
