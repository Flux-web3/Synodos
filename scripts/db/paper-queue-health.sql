-- Paper queue health. READ ONLY: runs in a read-only transaction with a 3 s limit and prints no payloads or users.
--   psql "$DATABASE_URL" -X -f scripts/db/paper-queue-health.sql        (runtime role synodos_app is enough)
-- Meaning and thresholds: docs/ops/hosted-queue-validation.md
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
-- 1. Depth, saturation and oldest wait per queue
WITH lim AS (SELECT max_running AS d FROM queue_limits WHERE queue = '*')
SELECT j.queue,
       count(*) FILTER (WHERE status = 'QUEUED' AND run_after <= now())            AS due,
       count(*) FILTER (WHERE status = 'RUNNING' AND locked_until >= now())        AS running,
       COALESCE(max(l.max_running), (SELECT d FROM lim))                           AS "limit",
       round(EXTRACT(EPOCH FROM now() - min(run_after) FILTER (WHERE status = 'QUEUED' AND run_after <= now()))) AS oldest_wait_s
  FROM jobs j LEFT JOIN queue_limits l ON l.queue = j.queue
 WHERE status IN ('QUEUED', 'RUNNING') AND j.queue LIKE 'paper:%' GROUP BY j.queue;
-- 2. Wait, run time and throughput of finished paper jobs, last hour
SELECT kind, count(*) AS done, round(count(*) / 3600.0, 3) AS per_second,
       round(percentile_cont(0.5)  WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM started_at - created_at))::numeric, 2) AS wait_p50_s,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM started_at - created_at))::numeric, 2) AS wait_p95_s,
       percentile_disc(0.95) WITHIN GROUP (ORDER BY last_duration_ms) AS run_p95_ms
  FROM jobs WHERE status = 'SUCCEEDED' AND completed_at > now() - interval '1 hour'
   AND kind IN ('EXECUTE_PAPER_ORDER', 'SETTLE_MARKET') GROUP BY kind;
-- 3. Settlement latency: resolution recorded -> report settled, last day
SELECT s.kind, count(*) AS reports,
       round(percentile_cont(0.5)  WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM s.created_at - e.recorded_at))::numeric, 1) AS p50_s,
       round(max(EXTRACT(EPOCH FROM s.created_at - e.recorded_at))::numeric, 1) AS max_s
  FROM market_settlements s JOIN market_resolution_events e ON e.event_id = s.resolution_event_id
 WHERE s.created_at > now() - interval '1 day' GROUP BY s.kind;
-- 4. Retries, deferrals, dead and stuck jobs
SELECT kind, count(*) FILTER (WHERE status = 'QUEUED' AND attempts > 0)  AS retrying,
       max(defer_count) FILTER (WHERE status = 'QUEUED')                 AS most_deferrals,
       count(*) FILTER (WHERE status = 'DEAD')                           AS dead,
       count(*) FILTER (WHERE status = 'RUNNING' AND locked_until < now()) AS lease_expired
  FROM jobs WHERE status <> 'SUCCEEDED' GROUP BY kind ORDER BY kind;
-- 5. Orders at risk, and resolved markets still holding open positions
SELECT count(*) FILTER (WHERE status = 'AUTHORIZED') AS authorized,
       round(EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE status = 'AUTHORIZED'))) AS oldest_authorized_s,
       count(*) FILTER (WHERE status = 'EXPIRED' AND created_at > now() - interval '1 hour') AS expired_last_hour
  FROM orders;
SELECT count(*) AS unsettled_positions FROM positions p
  JOIN LATERAL (SELECT status, recorded_at FROM market_resolution_events e
                 WHERE e.market_id = p.market_id ORDER BY e.id DESC LIMIT 1) head ON true
 WHERE p.status = 'OPEN' AND head.status IN ('RESOLVED', 'VOID') AND head.recorded_at < now() - interval '15 minutes';
ROLLBACK;
