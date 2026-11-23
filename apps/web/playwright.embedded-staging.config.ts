import { defineConfig, devices } from '@playwright/test';
import { INSTANCES } from './e2e-embedded-staging/settings';

// EMBEDDED-STAGING E2E: the staging access gate in the intended deployment shape.
//
// - one Next.js production build, with the API IN-PROCESS (API_EMBEDDED_MODULE → apiTransport.ts);
// - the full staging configuration in ONE environment (APP_ENV=staging): TLS verify-full to PostgreSQL,
//   proxy secret, CRON_SECRET, PostgreSQL rate-limit store, https origin, Secure cookies;
// - TWO such instances (A, B) on one database, so the shared attempt counter is exercised across
//   independent in-process APIs, as on a multi-instance serverless host.
//
// Different from the other two modes:
//   playwright.config.ts (HTTP mode)      gate on the web tier only; its API is a separate APP_ENV=test
//                                         process over plain HTTP.
//   playwright.config.ts (E2E_API_MODE=embedded)  embedded API, but APP_ENV=test: no gate.
//
// The browser's TLS leg uses a throwaway CA, so certificate errors are ignored for the browser→edge hop
// only. The application's own TLS check (to PostgreSQL) is verify-full against that CA.
const chromiumPath =
  process.env.PLAYWRIGHT_CHROMIUM_PATH ??
  (process.env.CI ? undefined : '/opt/pw-browsers/chromium');

const instance = (name: 'A' | 'B', setup: boolean) => ({
  command: setup
    ? `node e2e-embedded-staging/stack.mjs ${name} --setup`
    : // B starts only after A has reset and migrated the database.
      `until curl -skf ${INSTANCES.A.origin}/api/health/ready >/dev/null; do sleep 1; done; node e2e-embedded-staging/stack.mjs ${name}`,
  url: `${INSTANCES[name].origin}/api/health/ready`,
  ignoreHTTPSErrors: true,
  reuseExistingServer: false,
  timeout: 180_000,
  stdout: 'ignore' as const,
  stderr: 'pipe' as const,
});

export default defineConfig({
  testDir: './e2e-embedded-staging',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report-embedded-staging' }],
  ],
  use: {
    baseURL: INSTANCES.A.origin,
    ignoreHTTPSErrors: true,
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
  webServer: [instance('A', true), instance('B', false)],
});
