// Operator reset of the staging access gate's attempt counters, for an accidental or hostile lockout.
//
//   DATABASE_URL=<runtime url> APP_ENV=staging ... pnpm --filter @synodos/api admin:staging-gate-reset [ip ...]
//
// Ends the current window of the global counter and the shared-client counter, plus the client counters
// of any IP addresses given. Testers who already hold an access cookie are not affected by a lockout and
// need nothing. Procedure: docs/ops/staging-operations-runbook.md §6. The reset is audited
// (staging_gate.attempts_reset_by_operator). During an ongoing attack a reset only helps until the
// counter fills again: block the source at the platform first, where the platform offers that.
import { isIP } from 'node:net';
import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { resetGateAttempts } from '../http/stagingGateRoutes';

const ips = process.argv.slice(2);
const bad = ips.filter((ip) => !isIP(ip));
if (bad.length) {
  console.error(`not an IP address: ${bad.join(', ')}`);
  process.exit(2);
}
const config = loadConfig();
const db = createPool(config);
try {
  const { windowsEnded } = await resetGateAttempts(db, ips);
  process.stdout.write(`staging gate counters reset (${windowsEnded} live window(s) ended)\n`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
