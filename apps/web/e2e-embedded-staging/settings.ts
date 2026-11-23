// Shared settings for the embedded-staging E2E fixture (stack.mjs, via Node type stripping) and its spec. TEST-ONLY values:
// every "secret" here is a fixed, published test literal used nowhere else.
import { fileURLToPath } from 'node:url';

const webDir = fileURLToPath(new URL('..', import.meta.url));

/** Generated per run (gitignored): throwaway CA + localhost certificate. */
export const TLS_DIR = process.env.E2E_TLS_DIR ?? `${webDir}.e2e-embedded-staging/tls`;
/** Server output of each instance, inspected by the spec for secret leakage. */
export const LOG_DIR = `${webDir}.e2e-embedded-staging/logs`;

export const CONFIG = {
  runtimeDbUrl:
    process.env.E2E_DATABASE_URL ??
    'postgres://synodos_app:synodos_app_local@localhost:5432/synodos_e2e',
  adminDbUrl:
    process.env.E2E_ADMIN_DATABASE_URL ??
    'postgres://synodos:synodos_local_dev@localhost:5432/synodos_e2e',
  stagingAccessSecret: 'e2e-embedded-staging-key-'.repeat(2),
  proxySecret: 'e2e-embedded-proxy-secret-'.repeat(2),
  cronSecret: 'e2e-embedded-cron-secret-'.repeat(2),
};

/** Two independent instances (two processes, two in-process APIs) on one database. */
export const INSTANCES = {
  A: { appPort: 3301, edgePort: 3443, origin: 'https://localhost:3443' },
  B: { appPort: 3302, edgePort: 3444, origin: 'https://localhost:3444' },
};

/**
 * The staging environment of one instance. Note what is ABSENT: no DATABASE_MIGRATION_URL (owner
 * credential), no COOKIE_SECURE override, no API_ORIGIN (embedded mode has no API URL).
 */
export function stagingEnv(origin: string, embeddedModule: string): Record<string, string> {
  return {
    APP_ENV: 'staging',
    LOG_LEVEL: 'info',
    STAGING_ACCESS_SECRET: CONFIG.stagingAccessSecret,
    INTERNAL_PROXY_SECRET: CONFIG.proxySecret,
    CRON_SECRET: CONFIG.cronSecret,
    API_EMBEDDED_MODULE: embeddedModule,
    DATABASE_URL: CONFIG.runtimeDbUrl,
    DATABASE_SSL: 'verify-full',
    DATABASE_SSL_CA_FILE: `${TLS_DIR}/ca.crt`,
    DATABASE_POOL_MODE: 'session',
    DATABASE_POOL_MAX: '3',
    RATE_LIMIT_STORE: 'postgres',
    WEB_ORIGIN: origin,
    PUBLIC_WEB_URL: origin,
    MAIL_TRANSPORT: 'console',
    TRUSTED_CLIENT_IP_HEADER: 'x-forwarded-for',
  };
}
