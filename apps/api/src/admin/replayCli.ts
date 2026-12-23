// Walk-forward REPLAY over the SYNTHETIC underlying (never real data). Writes only REPLAY-mode
// propositions, forecasts and resolutions, which are scored separately from LIVE_SYNTHETIC.
//
//   DATABASE_URL=... pnpm --filter @synodos/api intel:replay <fromDay YYYY-MM-DD> <days 1-365> [runId]
//
// Refuses production: replay output is a research diagnostic, not customer data.
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { runReplay } from '../intel/settlement';

const [fromDay, daysRaw, runIdArg] = process.argv.slice(2);
const days = Number(daysRaw);
if (
  !fromDay ||
  !/^\d{4}-\d{2}-\d{2}$/.test(fromDay) ||
  !Number.isInteger(days) ||
  days < 1 ||
  days > 365
) {
  console.error('usage: intel:replay <fromDay YYYY-MM-DD> <days 1-365> [runId]');
  process.exit(2);
}
if (process.env.APP_ENV === 'production') {
  console.error('intel:replay refuses to run with APP_ENV production. Nothing was changed.');
  process.exit(3);
}
let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}
const db = createPool(config);
const runId = runIdArg ?? `replay-${fromDay}-${days}d-${randomUUID().slice(0, 8)}`;
try {
  const r = await runReplay(db, { runId, fromDay, days, now: new Date() });
  process.stdout.write(
    `REPLAY (SYNTHETIC) run ${runId}: ${r.forecasts} forecasts, ${r.resolutions} resolutions\n`,
  );
} catch (err) {
  const e = err as { code?: string; name?: string; message?: string };
  console.error(
    `replay failed (${e.code ?? e.name ?? 'error'})${e.name === 'LookAheadError' ? `: ${e.message}` : ''}`,
  );
  process.exitCode = 1;
} finally {
  await db.end();
}
