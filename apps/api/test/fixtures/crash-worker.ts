// Test fixture: a worker process that claims one job and is then killed (SIGKILL) by the test, to prove
// that a real crash is recovered by lease expiry and that the dead worker's token can no longer write.
import pg from 'pg';
import { claimJobs } from '../../src/intel/jobs';

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const jobs = await claimJobs(db as never, `crash-${process.pid}`, 1, new Date(), {
  leaseMs: Number(process.env.LEASE_MS ?? 10_000),
  kinds: ['EVALUATE_SIGNALS'],
});
process.stdout.write(
  `CLAIMED ${JSON.stringify(jobs.map((j) => ({ id: j.id, token: j.lease_token })))}\n`,
);
setInterval(() => undefined, 60_000); // "busy" until killed
