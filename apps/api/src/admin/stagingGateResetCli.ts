// Operator reset of the staging access gate's attempt counters, for an accidental or hostile lockout.
// STAGING ONLY.
//
//   APP_ENV=staging DATABASE_URL=<runtime url> ... pnpm --filter @synodos/api admin:staging-gate-reset [ip ...]
//
// Ends the current window of the global counter and the shared-client counter, plus the client counters
// of any IP addresses given. Testers who already hold an access cookie are not affected by a lockout and
// need nothing. Procedure: docs/ops/staging-operations-runbook.md §6.
//
// Safety:
// - It refuses to run unless APP_ENV is exactly `staging`. The check happens BEFORE configuration is
//   loaded and before any database connection exists; production, local, test, a missing or an
//   unrecognised APP_ENV exit with code 3 and change nothing.
// - The full staging configuration is then validated (TLS, proxy secret, https origin …) as for the app.
// - The counter updates and the audit event are one transaction (resetGateAttempts).
// - The audit event is system-recorded and operator-initiated, NOT individually authenticated. Record the
//   printed correlation id with your name in the operations log.
// - Errors print messages only: never the connection string or any secret.
import { isIP } from 'node:net';
import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { resetGateAttempts } from '../http/stagingGateRoutes';

const KNOWN_ENVS = new Set(['local', 'test', 'staging', 'production']);
const appEnv = process.env.APP_ENV;
if (appEnv !== 'staging') {
  const shown = appEnv === undefined ? 'unset' : KNOWN_ENVS.has(appEnv) ? appEnv : 'unrecognised';
  console.error(
    `admin:staging-gate-reset is staging-only and refuses to run with APP_ENV ${shown}. Nothing was changed.`,
  );
  process.exit(3);
}

const ips = process.argv.slice(2);
const bad = ips.filter((ip) => !isIP(ip));
if (bad.length) {
  console.error(`not an IP address: ${bad.join(', ')}`);
  process.exit(2);
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(); // names and problems only, never values
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}
if (config.APP_ENV !== 'staging') process.exit(3); // defensive; unreachable after the check above

const db = createPool(config);
try {
  const { windowsEnded, auditCorrelationId } = await resetGateAttempts(db, ips);
  process.stdout.write(
    `staging gate counters reset (${windowsEnded} live window(s) ended)\n` +
      `audit correlation id: ${auditCorrelationId} (record it with your name in the operations log)\n`,
  );
} catch (err) {
  // Error code/class only: driver messages can include host details.
  const e = err as { code?: string; name?: string };
  console.error(`reset failed; nothing was changed (${e.code ?? e.name ?? 'error'})`);
  process.exitCode = 1;
} finally {
  await db.end();
}
