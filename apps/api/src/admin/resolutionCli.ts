// Operator tool: record a SYNTHETIC market resolution event (fixture), a correction, a dispute or the
// determination of a dispute. There is no external resolution provider; only SYNTHETIC markets are
// accepted (the service refuses anything else, and the schema pins data_class to SYNTHETIC).
//
//   DATABASE_URL=<runtime url> ... pnpm --filter @synodos/api admin:resolve-market \
//     --market <marketId> --status RESOLVED|VOID|DISPUTED [--outcome <outcomeId>] \
//     --evidence "<fixture reference>" [--supersedes <eventId of the current head>] [--key <dedupe key>]
//
// The event and its SETTLE_MARKET job are written in one transaction; the worker (or inline pipeline)
// settles. A correction must name the current head (--supersedes), so two operators cannot race.
// Errors print codes only, never connection strings.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { appendResolutionEvent } from '../loop/resolution';

const usage =
  'usage: admin:resolve-market --market <id> --status RESOLVED|VOID|DISPUTED [--outcome <id>] --evidence "<ref>" [--supersedes <eventId>] [--key <dedupeKey>]';
let args;
try {
  args = parseArgs({
    options: {
      market: { type: 'string' },
      status: { type: 'string' },
      outcome: { type: 'string' },
      evidence: { type: 'string' },
      supersedes: { type: 'string' },
      key: { type: 'string' },
    },
  }).values;
} catch {
  console.error(usage);
  process.exit(2);
}
const status = args.status as 'RESOLVED' | 'VOID' | 'DISPUTED' | undefined;
if (
  !args.market ||
  !status ||
  !['RESOLVED', 'VOID', 'DISPUTED'].includes(status) ||
  !args.evidence
) {
  console.error(usage);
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
  const now = new Date();
  const out = await appendResolutionEvent(
    db,
    {
      marketId: args.market,
      status,
      outcomeId: args.outcome ?? null,
      source: 'SYNTHETIC_FIXTURE',
      evidenceRef: args.evidence,
      evidence: { tool: 'admin:resolve-market' },
      supersedesEventId: args.supersedes ?? null,
      dedupeKey: args.key ?? `operator:${randomUUID()}`,
      recordedBy: 'operator:admin-cli',
      resolvedAt: now,
    },
    now,
  );
  process.stdout.write(
    `${out.created ? 'recorded' : 'already recorded'} SYNTHETIC resolution event ${out.event.event_id}\n` +
      `market ${out.event.market_id}: ${out.event.status}${out.event.outcome_id ? ` (${out.event.outcome_id})` : ''}\n` +
      'settlement is queued (SETTLE_MARKET); record the event id with your name in the operations log\n',
  );
} catch (err) {
  const e = err as { code?: string; name?: string; message?: string; statusCode?: number };
  console.error(
    `resolution not recorded; nothing was changed (${e.code ?? e.name ?? 'error'}${e.statusCode ? ` ${e.statusCode}` : ''}: ${String(e.message ?? '').slice(0, 200)})`,
  );
  process.exitCode = 1;
} finally {
  await db.end();
}
