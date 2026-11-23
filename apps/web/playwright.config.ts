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
  webServer: [
    {
      command:
        'pnpm exec tsx scripts/ensure-app-role.ts && pnpm exec tsx scripts/reset-test-db.ts && pnpm exec tsx src/server.ts',
      cwd: '../api',
      url: `http://127.0.0.1:${API_PORT}/health/ready`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        APP_ENV: 'test',
        PORT: String(API_PORT),
        HOST: '127.0.0.1',
        LOG_LEVEL: 'warn',
        DATABASE_URL: E2E_DB,
        DATABASE_MIGRATION_URL: E2E_ADMIN_DB,
        INTERNAL_PROXY_SECRET: E2E_PROXY_SECRET,
        WEB_ORIGIN,
        PUBLIC_WEB_URL: WEB_ORIGIN,
        MAIL_TRANSPORT: 'console',
        AUTH_RATE_LIMIT_PER_MINUTE: '200',
      },
    },
    {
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
      },
    },
  ],
});
