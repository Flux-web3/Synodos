# Validating the paper queue limits on a hosted database

**Status, 22 Dec 2026: plan only. Nothing hosted was created, changed or load-tested.** There is no hosted SYNODOS database
to test: none exists in the connected Supabase or Neon accounts, the new Vercel project has no variables set, and
[staging-readiness.md](../staging-readiness.md) lists hosting as blocked. Other projects in those accounts must not be used.

## 1. What is already known: latency decides

The same benchmarks were repeated on one local machine with a delay added to every database round trip. Short runs, two
per cell; read them as direction, not capacity.

**Paper orders:** 60 queued orders, 3 workers × 4 slots, jobs per second.

| Added round trip | Limit 2 | Limit 4 | Limit 8 | Limit 12 |
| --- | --- | --- | --- | --- |
| none (240 orders) | 145, 127 | 198, 217 | 146, 136 | 168, 185 |
| 2 ms | 18, 19 | 32, 30 | 30, 39 | 43, 40 |
| 5 ms | 10, 12 | 15, 18 | 27, 24 | 22, 29 |
| 20 ms | 2.5, 2.6 | 5, 5 | 8.5, 7 | 8, 8 |

**Settlement beside paper orders:** 1 worker × 3 slots, 3 markets; longest wait of an order, in seconds.

| Added round trip | Limit 1 | Limit 2 | Limit 8 |
| --- | --- | --- | --- |
| none (1,200 positions) | 1.0, 0.9 | 1.0, 1.0 | 1.2, 1.7 |
| 2 ms (119 positions) | 0.1, 1.0 | 1.0, 1.0 | 1.0, 1.0 |
| 5 ms (180 positions) | 0.2, 0.1 | 1.0, 1.2 | 3.3, 1.2 |

At 5 ms, settlement ran at 15–20 reports/s with limits 1 and 2, against about 190–320 without the delay.

**2,500 live propositions:** 3 workers × 4 slots, limit 4 per queue, no injected faults. 41 jobs/s are needed.

| Added round trip | Jobs/s while work was waiting | Backlog |
| --- | --- | --- |
| none | 63 | cleared every minute |
| 2 ms | 35 | not cleared before the next minute's work |
| 5 ms | 25 | grows from minute to minute |

Raw: `docs/perf/results/paper-queues-rtt{2,5,20}.json`, `stress-2500-runrtt{0,2,5}.json`. The 20 ms run was stopped by its
time limit before the settlement part.

**Two limits of these numbers:**
- **The hosting planned in November has no worker**; [hosting-configuration.md](hosting-configuration.md) now recommends one.
  Without it the app runs jobs inside web requests (`INTEL_PIPELINE_MODE=inline`), with 2–3 database
  connections per instance and at most 30 s per request ([matrix](staging-environment-matrix.md)). A queue limit above the
  connection count gains nothing within one instance. The proposition figures assume three always-on workers and do not
  apply to that setup, which has not been measured.
- A real network adds variation, a connection pooler and shared hardware. A fixed delay does not.

## 2. Rules for any hosted test

1. **Disposable database only:** a new, empty project used for nothing else, deleted afterwards by the owner. Never the
   staging or production database, and never another project in the account.
2. **Do not point the existing benchmarks at a hosted server.** `scripts/load/*` drop and recreate their database, so they
   accept only `*_load_test` names, and `paper-queue-bench.ts` is fixed to `localhost`. A hosted variant must be written
   first: explicit host allow-list, no `DROP`, a hard cap on rows and run time. That is a code change for a later approval.
3. Synthetic data only. $0: free tier, no card.
4. **Stop at once** on: any DEAD job, any reconciliation mismatch, any order wait over 30 s, more than 80 % of the allowed
   connections in use, or a provider quota warning.

## 3. Steps

| Step | What | Writes | Needs your approval |
| --- | --- | --- | --- |
| 0 | Local delay simulation (§1) | local only | done |
| 1 | From the place where the app will run: 200 × `SELECT 1` through the same pooler; record median and p95 | none | yes: a disposable database |
| 2 | Apply migrations; run the lockdown and runtime-role checks | schema on the disposable database | same approval |
| 3 | Orders: limits 2, 4, 8, 12; 60 orders per cell; twice, second time in reverse order | about 500 orders | yes: the hosted variant |
| 4 | Settlement: limits 1, 2, 8; about 180 positions, orders arriving meanwhile; same order rule | about 1,100 settlement records | same |
| 5 | Propositions: 500, 1,000, then 2,500; 10 minutes each; stop at the first size whose backlog does not clear | up to about 40,000 jobs | same; check the free quota first |
| 6 | After release: set the limits, then watch §4 for a week of real use, with no load test | none | yes: the limits |

**Decide by these rules, fixed before measuring:**
- **`paper:exec`:** the smallest limit within 10 % of the best throughput in both runs, no higher than the connections
  available to workers.
- **`paper:settlement`:** the largest limit at which the longest order wait stays under 2 s, and at least 2 below one
  worker's slots.
- **Propositions:** the largest size whose backlog clears within 40 s of every minute, less a third as reserve.

## 4. Monitoring

Read-only, works with the runtime role, prints no user data (tested locally):

```bash
psql "$DATABASE_URL" -X -f scripts/db/paper-queue-health.sql
```

`admin:jobs status` adds worker heartbeats and error categories.

| Measure | Where | Proposed threshold | First action |
| --- | --- | --- | --- |
| Queue depth and oldest wait | part 1 | `paper:exec` over 10 s; `paper:settlement` over 5 min | is a worker running? then database latency |
| Wait and throughput of finished jobs | part 2 | p95 wait over 5 s | compare `running` with `limit` |
| Settlement latency | part 3 | over 5 min | part 4: deferred or dead? |
| Worker saturation | part 1: `running` = `limit` in three checks in a row while `due` is not 0 | sustained | raise the limit only if connections are free |
| Retries | part 4, `retrying` | any that stay for 10 min | `admin:jobs dead`, error categories |
| Stuck jobs | part 4: `lease_expired`, `most_deferrals` over 25, `dead` | any | `admin:jobs dead`; fix; `admin:jobs retry <id>` |
| Orders at risk | part 5 | oldest over 60 s, or any expired | as for `paper:exec` |
| Resolved but unpaid | part 6 | any | look for a DEAD `SETTLE_MARKET` job |

- **Wait** counts from job creation to its last start, so it includes retries and deferrals.
- Run it by hand, or from a scheduler you already have. **Nothing sends alerts by itself yet.**
- These thresholds are proposals. No real use has been observed.
