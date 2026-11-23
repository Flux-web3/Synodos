#!/usr/bin/env node
// Single-host launcher: runs the web tier and the API as ONE unit on one machine or container, with the
// API listening on loopback only. Used for LOCAL-ONLY staging (the current fallback) and for any
// single-container host. The Vercel target (ADR-014) does not use it: there the API runs in-process
// (apps/web/src/lib/apiTransport.ts). It was first written for a Render Free proposal, now superseded.
//
// Controls enforced here (fail closed — the process exits non-zero instead of starting):
//   - DATABASE_MIGRATION_URL (the schema OWNER credential) must NOT be present in the runtime
//     environment. Migrations are a separate owner step from a workstation (staging-operations-runbook).
//   - The API binds 127.0.0.1 on API_INTERNAL_PORT; the web server binds $PORT. They must differ.
//   - The web process receives an allowlisted environment: no database URLs or other API-only values.
//   - With APP_ENV=staging, a valid STAGING_ACCESS_SECRET (internal access gate) is required; it is passed to
//     the web process only, never to the API.
//   - If either process exits, the other is stopped and the launcher exits, so the platform restarts
//     the whole unit rather than serving a web tier with no API (or the reverse).
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;

/**
 * Mirror of stagingSecretProblem() in apps/web/src/lib/stagingGate.ts (kept dependency-free here; both are
 * tested against the same cases in start-single-service.test.mjs).
 */
export function stagingSecretProblem(secret, proxySecret) {
  if (!secret) return 'STAGING_ACCESS_SECRET is required when APP_ENV=staging';
  if (!/^[A-Za-z0-9+/=_-]{43,256}$/.test(secret))
    return 'STAGING_ACCESS_SECRET must be 43-256 base64/base64url/hex characters (e.g. openssl rand -base64 32)';
  if (new Set(secret).size < 10) return 'STAGING_ACCESS_SECRET has too little variety to be random';
  if (proxySecret && secret === proxySecret)
    return 'STAGING_ACCESS_SECRET must differ from INTERNAL_PROXY_SECRET';
  return null;
}

/** Exported for tests: returns the two child environments or throws with every problem found. */
export function planChildren(input) {
  const problems = [];
  const publicPort = input.PORT ?? '3000';
  const apiPort = input.API_INTERNAL_PORT ?? '4000';
  if (input.DATABASE_MIGRATION_URL)
    problems.push(
      'DATABASE_MIGRATION_URL is set: the owner credential must not be present on the runtime host',
    );
  if (publicPort === apiPort) problems.push(`API_INTERNAL_PORT (${apiPort}) must differ from PORT`);
  if (!input.INTERNAL_PROXY_SECRET) problems.push('INTERNAL_PROXY_SECRET is required');
  if (input.API_ORIGIN && input.API_ORIGIN !== `http://127.0.0.1:${apiPort}`)
    problems.push('API_ORIGIN must not be set: the web tier always reaches the API on loopback');
  if (input.APP_ENV === 'staging') {
    // The internal access gate (web tier) must be configured before anything is served.
    const gateProblem = stagingSecretProblem(
      input.STAGING_ACCESS_SECRET,
      input.INTERNAL_PROXY_SECRET,
    );
    if (gateProblem) problems.push(gateProblem);
    if (!input.WEB_ORIGIN)
      problems.push('WEB_ORIGIN is required (staging access gate origin check)');
  }
  if (problems.length) throw new Error(problems.join('; '));

  const api = { ...input, HOST: '127.0.0.1', PORT: apiPort };
  delete api.API_INTERNAL_PORT;
  delete api.STAGING_ACCESS_SECRET; // the API never needs (or logs) the gate secret

  const WEB_ALLOW = [
    'PATH',
    'HOME',
    'TZ',
    'LANG',
    'NODE_ENV',
    'NODE_VERSION',
    'NODE_OPTIONS_WEB',
    'INTERNAL_PROXY_SECRET',
    'TRUSTED_CLIENT_IP_HEADER',
    'APP_ENV',
    'STAGING_ACCESS_SECRET',
    'WEB_ORIGIN',
  ];
  const web = Object.fromEntries(
    WEB_ALLOW.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]),
  );
  if (web.NODE_OPTIONS_WEB) {
    web.NODE_OPTIONS = web.NODE_OPTIONS_WEB;
    delete web.NODE_OPTIONS_WEB;
  }
  Object.assign(web, {
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    API_ORIGIN: `http://127.0.0.1:${apiPort}`,
    PORT: publicPort,
  });
  return { api, web, publicPort };
}

function main() {
  let plan;
  try {
    plan = planChildren(env);
  } catch (err) {
    console.error(`[launcher] refusing to start: ${err.message}`);
    process.exit(1);
  }
  const children = [];
  let stopping = false;
  const stopAll = (code) => {
    if (stopping) return;
    stopping = true;
    for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
    setTimeout(() => process.exit(code), 10_000).unref();
    Promise.all(
      children.map((c) => new Promise((r) => (c.exitCode !== null ? r() : c.on('exit', r)))),
    ).then(() => process.exit(code));
  };
  const run = (name, args, childEnv) => {
    const child = spawn(process.execPath, args, { cwd: root, env: childEnv, stdio: 'inherit' });
    child.on('exit', (code, signal) => {
      console.error(`[launcher] ${name} exited (code=${code}, signal=${signal}); stopping`);
      stopAll(stopping ? 0 : 1);
    });
    children.push(child);
  };
  run('api', ['apps/api/dist/server.js'], plan.api);
  run(
    'web',
    [
      resolve(root, 'apps/web/node_modules/next/dist/bin/next'),
      'start',
      'apps/web',
      '--hostname',
      '0.0.0.0',
      '--port',
      plan.publicPort,
    ],
    plan.web,
  );
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => stopAll(0));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
