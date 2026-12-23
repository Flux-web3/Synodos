// Test fixture: an independent worker PROCESS that repeatedly claims jobs and finishes a random subset,
// so several processes contend for the same queues through PostgreSQL only (no shared memory).
import pg from 'pg';
import { claimJobsDetailed, finishJob, type JobKind, type JobRow } from '../../src/intel/jobs';

const env = (k: string, d?: string) => process.env[k] ?? d ?? '';
const db = new pg.Pool({ connectionString: env('DATABASE_URL'), max: 2 });
const now = new Date(env('NOW'));
const kinds = env('KINDS') ? (env('KINDS').split(',') as JobKind[]) : undefined;
const cap = Number(env('CAP', '1000'));
const iterations = Number(env('ITER', '40'));
const batch = Number(env('BATCH', '3'));
const finishProb = Number(env('FINISH_PROB', '0.5'));
const worker = env('WORKER', `p${process.pid}`);
let seed = Number(env('SEED', String(process.pid)));
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

const held: JobRow[] = [];
const claimed: string[] = [];
const reasons: Record<string, number> = {};
let finished = 0;
for (let i = 0; i < iterations; i += 1) {
  const r = await claimJobsDetailed(db as never, worker, batch, now, {
    kinds,
    perQueueRunning: cap,
    leaseMs: 600_000,
  });
  for (const q of r.queues) reasons[q.reason] = (reasons[q.reason] ?? 0) + 1;
  held.push(...r.jobs);
  claimed.push(...r.jobs.map((j) => j.id));
  for (let k = held.length - 1; k >= 0; k -= 1)
    if (rand() < finishProb) {
      await finishJob(db as never, held[k]!, { ok: true }, now, 1);
      held.splice(k, 1);
      finished += 1;
    }
}
process.stdout.write(
  `RESULT ${JSON.stringify({ worker, claimed, finished, holding: held.length, reasons })}\n`,
);
await db.end();
