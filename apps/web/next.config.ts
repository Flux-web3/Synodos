import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const webRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(webRoot, '..', '..');

/**
 * Trace globs for every package the API bundle needs at runtime, including dependencies of dependencies.
 * pnpm keeps those only in the root store (node_modules/.pnpm/<package>/node_modules, where a package's own
 * dependencies are linked beside it), so including apps/api/node_modules alone packages `pg` without
 * `pg-types` and the embedded API cannot start. Development dependencies are left out. A missing required
 * package fails the build.
 */
function apiRuntimeGlobs(): string[] {
  const apiRoot = join(webRoot, '..', 'api');
  const manifest = (dir: string) =>
    JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
  // Workspace packages are compiled into the bundle; everything else is loaded from node_modules.
  const direct = Object.keys(manifest(apiRoot).dependencies ?? {}).filter(
    (name) => !name.startsWith('@synodos/'),
  );
  const stores = new Set<string>();
  const visit = (nodeModules: string, name: string, optional: boolean): void => {
    const link = join(nodeModules, name);
    if (!existsSync(link)) {
      if (optional) return; // e.g. native binaries for other platforms
      throw new Error(`API runtime dependency ${name} is not installed`);
    }
    const packageDir = realpathSync(link);
    const store = packageDir.slice(0, -name.length - 1);
    if (stores.has(`${store}:${name}`)) return;
    stores.add(`${store}:${name}`);
    const { dependencies = {}, optionalDependencies = {} } = manifest(packageDir);
    for (const dep of Object.keys(dependencies)) visit(store, dep, dep in optionalDependencies);
    for (const dep of Object.keys(optionalDependencies)) visit(store, dep, true);
  };
  for (const name of direct) visit(join(apiRoot, 'node_modules'), name, false);
  const storeDirs = new Set([...stores].map((s) => s.slice(0, s.lastIndexOf(':'))));
  return [
    ...direct.map((name) => `../api/node_modules/${name}`),
    ...[...storeDirs].map((dir) => `${relative(webRoot, dir)}/**/*`),
  ];
}

// The browser always talks to same-origin /api/*, which src/app/api/[...path]/route.ts forwards to
// API_ORIGIN at runtime. The session cookie stays first-party and the API origin never reaches the client.
const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@synodos/domain'],
  // Embedded mode (one Vercel project; see src/lib/apiTransport.ts): the API bundle is loaded at runtime
  // from API_EMBEDDED_MODULE, so the file tracer cannot see it. These includes package the API bundle, its
  // migrations (readiness compares them with the database) and its runtime dependencies into every server
  // route. Local `next start` does not depend on them; e2e-embedded-staging/packaging.spec.ts loads the API
  // from the traced files alone.
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: {
    '/**': ['../api/dist/**/*.js', '../api/migrations/*.sql', ...apiRuntimeGlobs()],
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
