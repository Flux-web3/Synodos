import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The browser always talks to same-origin /api/*, which src/app/api/[...path]/route.ts forwards to
// API_ORIGIN at runtime. The session cookie stays first-party and the API origin never reaches the client.
const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@synodos/domain'],
  // Embedded mode (one Vercel project; see src/lib/apiTransport.ts): the API bundle is loaded at runtime
  // from API_EMBEDDED_MODULE, so the file tracer cannot see it. These includes package the API bundle, its
  // migrations (readiness compares them with the database) and its runtime dependencies into every server
  // route. Local `next start` does not depend on them. Whether Vercel's packaging resolves the pnpm
  // symlinks under apps/api/node_modules must be verified on the first real deployment.
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: {
    '/**': ['../api/dist/**/*.js', '../api/migrations/*.sql', '../api/node_modules/**/*'],
  },
  async headers() {
    return [
      {
        // The service worker must always be revalidated so a new release replaces it promptly.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, max-age=0, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      {
        source: '/manifest.webmanifest',
        headers: [{ key: 'Content-Type', value: 'application/manifest+json' }],
      },
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), payment=()',
          },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
    ];
  },
};

export default config;
