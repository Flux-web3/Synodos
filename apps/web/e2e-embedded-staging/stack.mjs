// TEST FIXTURE ONLY: one SYNODOS instance in EMBEDDED mode with the real STAGING configuration.
//
//   node e2e-embedded-staging/stack.mjs <A|B> [--setup]
//
// It runs the actual production build: `next start` serving apps/web, with the Fastify API loaded
// in-process from apps/api/dist/serverless.js through src/lib/apiTransport.ts. The environment is the
// staging environment the matrix prescribes (APP_ENV=staging, TLS verify-full to PostgreSQL, proxy secret,
// CRON_SECRET, PostgreSQL rate-limit store, https WEB_ORIGIN, Secure cookies). No validation is relaxed.
//
// In front of it is a small HTTPS edge that plays the platform's role (Vercel terminates TLS and
// overwrites X-Forwarded-For). The edge sets X-Forwarded-For from the test-only `x-e2e-client-ip` header
// (or the socket address) and drops any client-sent X-Forwarded-For, so tests can act as distinct clients.
//
// --setup (instance A only): enables PostgreSQL TLS with a throwaway CA, ensures the runtime role,
// resets the E2E database and applies migrations as the OWNER, in a separate process with a test-only
// environment. The staging instances never receive the owner credential.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { CONFIG, INSTANCES, LOG_DIR, TLS_DIR, stagingEnv } from './settings.ts';

const name = process.argv[2];
const instance = INSTANCES[name];
if (!instance) throw new Error('usage: stack.mjs <A|B> [--setup]');
const webDir = fileURLToPath(new URL('..', import.meta.url));
const apiDir = fileURLToPath(new URL('../../api', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
mkdirSync(LOG_DIR, { recursive: true });
const logFile = `${LOG_DIR}/instance-${name}.log`;
writeFileSync(logFile, '');

if (process.argv.includes('--setup')) {
  execFileSync('bash', [`${repoRoot}scripts/e2e/embedded-staging-tls.sh`], {
    stdio: 'inherit',
    env: { ...process.env, E2E_TLS_DIR: TLS_DIR },
  });
  // Owner-side preparation, exactly as the release procedure does it from a workstation.
  const ownerEnv = {
    ...process.env,
    APP_ENV: 'test',
    DATABASE_URL: CONFIG.runtimeDbUrl,
    DATABASE_MIGRATION_URL: CONFIG.adminDbUrl,
    WEB_ORIGIN: 'http://localhost',
    PUBLIC_WEB_URL: 'http://localhost',
  };
  for (const script of [
    'scripts/ensure-app-role.ts',
    'scripts/reset-test-db.ts',
    'src/db/migrateCli.ts',
  ])
    execFileSync('pnpm', ['exec', 'tsx', script], { cwd: apiDir, stdio: 'inherit', env: ownerEnv });
}

// The staging environment (settings.ts stagingEnv): the same object the operator CLI test uses.
const stagingEnvironment = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  ...stagingEnv(instance.origin, `${apiDir}/dist/serverless.js`),
};

const log = (chunk) => {
  appendFileSync(logFile, chunk);
  process.stdout.write(chunk);
};
const next = spawn('pnpm', ['exec', 'next', 'start', '--port', String(instance.appPort)], {
  cwd: webDir,
  env: stagingEnvironment,
  stdio: ['ignore', 'pipe', 'pipe'],
});
next.stdout.on('data', log);
next.stderr.on('data', log);
next.on('exit', (code) => {
  log(`[stack ${name}] next exited with ${code}\n`);
  process.exit(code ?? 1);
});

// HTTPS edge → http://127.0.0.1:<appPort>
const HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
]);
const edge = createServer(
  { cert: readFileSync(`${TLS_DIR}/server.crt`), key: readFileSync(`${TLS_DIR}/server.key`) },
  (req, res) => {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (HOP.has(k) || k === 'x-forwarded-for' || k === 'x-e2e-client-ip') continue;
      headers[k] = v;
    }
    const asserted = String(req.headers['x-e2e-client-ip'] ?? '').trim();
    headers['x-forwarded-for'] = isIP(asserted) ? asserted : (req.socket.remoteAddress ?? '');
    headers['x-forwarded-proto'] = 'https';
    headers['x-forwarded-host'] = req.headers.host ?? '';
    const upstream = httpRequest(
      { host: '127.0.0.1', port: instance.appPort, method: req.method, path: req.url, headers },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  },
);
edge.listen(instance.edgePort, '127.0.0.1', () =>
  log(`[stack ${name}] https edge on ${instance.origin} → 127.0.0.1:${instance.appPort}\n`),
);

for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => {
    next.kill('SIGTERM');
    edge.close();
    setTimeout(() => process.exit(0), 2_000).unref();
  });
