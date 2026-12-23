// Operator job tooling (restricted: shell access to a host holding the runtime DATABASE_URL).
//
//   pnpm --filter @synodos/api admin:jobs status
//   pnpm --filter @synodos/api admin:jobs dead [--kind EVALUATE_PROPOSITION] [--limit 50]
//   pnpm --filter @synodos/api admin:jobs retry <id> [<id> ...]
//   pnpm --filter @synodos/api admin:jobs retry-dead [--kind KIND] [--limit 100]
//   pnpm --filter @synodos/api admin:jobs set-limit <queue|*> <maxRunning>   (shared per-queue running cap)
//
// There is deliberately NO HTTP endpoint that retries jobs. Retries are audited (operator-initiated, not
// individually authenticated): record the printed correlation id with your name in the operations log.
// Output never includes payloads, connection strings or secrets.
import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { deadJobs, opsStatus, retryDeadJobs, setQueueLimit } from '../intel/ops';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const KIND = /^[A-Z_]{3,40}$/;
const usage = () => {
  console.error(
    'usage: admin:jobs status | dead [--kind K] [--limit N] | retry <id...> | retry-dead [--kind K] [--limit N] | set-limit <queue|*> <n>',
  );
  process.exit(2);
};
if (!cmd || !['status', 'dead', 'retry', 'retry-dead', 'set-limit'].includes(cmd)) usage();
const QUEUE = /^(\*|default|[a-z_]+:[A-Za-z0-9_.:-]{1,120})$/;
if (cmd === 'set-limit' && (!QUEUE.test(rest[0] ?? '') || !/^\d{1,4}$/.test(rest[1] ?? '')))
  usage();
const kind = flag('kind');
if (kind !== undefined && !KIND.test(kind)) usage();
const limit = flag('limit') !== undefined ? Number(flag('limit')) : undefined;
if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) usage();
const ids = cmd === 'retry' ? rest.filter((x) => !x.startsWith('--')) : undefined;
if (cmd === 'retry' && (!ids?.length || ids.some((x) => !/^\d{1,18}$/.test(x)))) usage();

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}
const db = createPool(config);
try {
  if (cmd === 'status') process.stdout.write(`${JSON.stringify(await opsStatus(db), null, 2)}\n`);
  else if (cmd === 'dead')
    process.stdout.write(`${JSON.stringify(await deadJobs(db, { kind, limit }), null, 2)}\n`);
  else if (cmd === 'set-limit') {
    const r = await setQueueLimit(db, rest[0]!, Number(rest[1]));
    process.stdout.write(
      `queue ${r.queue}: limit ${r.oldLimit ?? '(default)'} -> ${r.newLimit}\naudit correlation id: ${r.correlationId}\n`,
    );
  } else {
    const r = await retryDeadJobs(db, { ids, kind, limit });
    process.stdout.write(
      `requeued ${r.requeued} dead job(s)\naudit correlation id: ${r.correlationId} (record it with your name in the operations log)\n`,
    );
  }
} catch (err) {
  const e = err as { code?: string; name?: string };
  console.error(`admin:jobs failed (${e.code ?? e.name ?? 'error'})`);
  process.exitCode = 1;
} finally {
  await db.end();
}
