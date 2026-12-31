// Operator kill switch: stops new signals and every new paper entry, and closes open signal positions.
//
//   DATABASE_URL=<runtime url> ... pnpm --filter @synodos/api admin:kill-switch on "reason"
//   DATABASE_URL=<runtime url> ... pnpm --filter @synodos/api admin:kill-switch off "reason"
//
// Engaging is always allowed (it only restricts). The change and its audit event are one transaction;
// the audit is operator-initiated, not individually authenticated: record the printed correlation id
// with your name in the operations log. Errors print codes only, never connection strings.
import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { setKillSwitch } from '../intel/controls';

const [mode, ...rest] = process.argv.slice(2);
const reason = rest.join(' ').trim();
if ((mode !== 'on' && mode !== 'off') || reason.length < 3 || reason.length > 500) {
  console.error('usage: admin:kill-switch on|off "<reason, 3-500 chars>"');
  process.exit(2);
}
let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}
const db = createPool(config);
try {
  const r = await setKillSwitch(db, mode === 'on', reason);
  process.stdout.write(
    `kill switch ${mode === 'on' ? 'ENGAGED' : 'RELEASED'}${r.changed ? '' : ' (unchanged)'}\n` +
      (mode === 'on'
        ? `signal positions being closed by the exit monitor: ${r.affectedReportIds.length}\n` +
          r.affectedReportIds.map((id) => `  report ${id}\n`).join('')
        : '') +
      `open manual positions (not closed by the switch): ${r.manualPositionsLeftOpen}\n` +
      `audit correlation id: ${r.correlationId} (record it with your name in the operations log)\n`,
  );
} catch (err) {
  const e = err as { code?: string; name?: string };
  console.error(`kill switch change failed; nothing was changed (${e.code ?? e.name ?? 'error'})`);
  process.exitCode = 1;
} finally {
  await db.end();
}
