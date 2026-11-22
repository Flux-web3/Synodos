import { defineConfig, devices } from '@playwright/test';

// Isolated E2E stack: its own database and ports, so it never touches the dev environment.
const E2E_DB =
  process.env.E2E_DATABASE_URL ?? 'postgres://synodos:synodos_local_dev@localhost:5432/synodos_e2e';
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
      command: 'pnpm exec tsx scripts/reset-test-db.ts && pnpm exec tsx src/server.ts',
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
      env: { API_ORIGIN: `http://127.0.0.1:${API_PORT}`, NEXT_TELEMETRY_DISABLED: '1' },
    },
  ],
});
