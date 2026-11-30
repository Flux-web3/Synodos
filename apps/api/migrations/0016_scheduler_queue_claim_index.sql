-- 0016: Build 6 scheduler performance (measured, docs/perf/README.md "Build 6 scheduler investigation").
--
-- The per-queue claim (intel/jobs.ts claimJobsDetailed) selects `WHERE queue = $q AND <claimable>
-- ORDER BY priority, run_after, id LIMIT n FOR UPDATE SKIP LOCKED` once for every queue that receives work.
-- With only jobs_claim_idx (status, priority, run_after, id) PostgreSQL scans every active job and filters
-- by queue: about 5 ms per queue at 20,000 queued, so a claim touching 20 queues spent ~100 ms there.
-- This partial index gives each queue a direct, already-ordered range over active rows only (finished
-- history never enters it). Hard per-queue fairness is unchanged: the claim logic is not modified.
CREATE INDEX jobs_queue_claim_idx ON jobs (queue, priority, run_after, id)
  WHERE status IN ('QUEUED', 'RUNNING');
