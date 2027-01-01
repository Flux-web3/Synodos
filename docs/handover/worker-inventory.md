# Workers and automation

**1 January 2027.** Code read at the candidate of 31 December; the redesign changed no worker. GitHub, Vercel, Supabase and Neon queried live again on 1 January: unchanged.

**Nothing of SYNODOS runs anywhere.** There is no successful deployment, no hosted database and no worker host. The only
thing that executes on a schedule is a GitHub workflow whose job is always skipped. "Last execution" of the job kinds is therefore only
the local test runs in [verification.md](verification.md).

## 1. Processes

| Name | Purpose | Location | Trigger | Needs | Status | On GitHub | Failure handling | Owner action |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Background worker** | runs the job kinds in section 2 | `apps/api/src/worker.ts` → `node apps/api/dist/worker.js` | process start; schedules checked every 5 s | database, `INTEL_PIPELINE_MODE=worker` on the API | **stopped; never hosted** | code yes, **no deployment definition** | leases, fences, retries, dead letters; SIGTERM drains; heartbeat in `worker_heartbeats`; `/live`, `/ready` on loopback | choose a host ([hosted gates](../ops/hosted-release-gates.md) §3) |
| **API server timers** | stale-order reconciler (30 s), pipeline (60 s) | `apps/api/src/server.ts` | timer in the process | database | stopped | yes | idempotent; row locks with SKIP LOCKED | none |
| **Embedded API** | the same work on requests, without a long-running process | `apps/api/src/serverless.ts`, `apps/web/src/app/api/[...path]/route.ts` | a request, throttled | database, `CRON_SECRET`, `RATE_LIMIT_STORE=postgres` | not deployed | yes | as above; at most 30 s per call | decide hosting |
| **Vercel cron** | calls `/api/internal/reconcile` | `apps/web/vercel.json` | daily 04:23 UTC | a production deployment, `CRON_SECRET` | **configured, never executes**: every deployment failed | yes | idempotent | see section 4, W2 |
| **Browser timers** | alerts (30 s), pending report (2 s) | `AlertNotifier.tsx`, alerts and report pages | open page | API | only with an open page | yes | an alert is claimed before it is shown | none |

## 2. Job kinds

Queue: table `jobs`. At most 5 attempts with growing pauses (5 s to 5 min); lease 60 s; a crashed last attempt ends DEAD (`LEASE_EXPIRED`);
at most 50 deferrals. Scheduled kinds are created once per time slot, so several workers cannot duplicate them. All handlers can be
repeated safely. Dead jobs: `admin:jobs dead`, `admin:jobs retry`.

| Kind | Work | Trigger |
| --- | --- | --- |
| `SYNC_CATALOG` | market ingestion | 15 min |
| `INGEST_OBSERVATIONS` → `INGEST_INSTRUMENT` → `COMPUTE_FEATURES` | prices and features, one job per instrument | 5 min |
| `LIFECYCLE_CHECK` | listings opened, closed, removed | 1 min |
| `PLAN_EVALUATION` → `EVALUATE_PROPOSITION` | forecasts and signals | 1 min (`INTEL_EVAL_INTERVAL_MS`) |
| `DELIVER_ALERTS` | in-app alerts | a signal |
| `EXECUTE_PAPER_ORDER` | **paper execution**, queue `paper:exec`, limit 8 | an accepted entry or exit |
| `MONITOR_PAPER_EXITS` | target, stop, time and **kill-switch** exits of signal positions | 1 min |
| `RESOLVE_MARKETS` | **resolver**, synthetic results only | 5 min |
| `SETTLE_MARKET` | **settlement** of a market, queue `paper:settlement` (limit 2 only with a separate worker) | a resolution |
| `SETTLE_PROPOSITIONS` | settlement of signal positions by observed price | 5 min |
| `SCORE_SIGNALS` | **scoring** | 15 min |
| `INGEST_FUNDAMENTAL_EVENTS` | **event ingestion** from official sources (PR #10) | one scan queues the next, after `fundamental:scan`; failed chains restart after 5 min to 1 h. **All sources are off** |
| `PURGE_JOBS` | deletes finished jobs after 48 h | 1 h |
| `GENERATE_SIGNALS` | handler exists, **nothing schedules it** | — |
| `EVALUATE_SIGNALS` | name only, no handler | — |

Manual scoring of user forecasts needs no worker: `GET /analytics/forecasts` calculates it on request.

## 3. GitHub, provider and database automation

| Name | Purpose | Trigger | Status and last execution | Owner action |
| --- | --- | --- | --- | --- |
| **CI**, `.github/workflows/ci.yml` | three test jobs | pull request, push to `main`, manual | active. Last: run 51174045903, third attempt, 31 Dec 17:05 UTC, on PR #11 `4d734915…`: **the first real run since billing blocked it**; it failed while installing PgBouncer ([verification](verification.md)) | approve the push that contains the correction |
| **Staging health (daily, free)**, `staging-health.yml` | checks a staging address | daily 06:17 UTC, manual | active, **37 runs, none did anything**: skipped until the variable `STAGING_BASE_URL` exists. Last: 31 Dec 14:33 UTC | set the variable when staging exists |
| **Vercel Git integration** | builds every pushed branch | push | active; 11 deployments, **all failed**, the last one started by the push of 1 January 2027: a preview, not production; `STATIC_BUILD_NO_OUT_DIR` after a successful build, because the project's root directory is not `apps/web`. Every further push adds one. "Don't build anything" was never saved | gate 2 in [approvals](release-approvals.md) |
| **CodeRabbit** | review comments on pull requests | pull request | external app; its settings are not visible here | none |
| **Database triggers** | 51 on PR #11's migrations: append-only tables, allowed state changes, paper only | every write | part of the migrations; no hosted database | none |

No scheduled task of the Claude account concerns SYNODOS.

## 4. Findings

| | Finding | State |
| --- | --- | --- |
| W1 | **The worker has no deployment definition** (no Dockerfile, no host configuration) | open; needs the hosting decision |
| W2 | **The Vercel cron calls only the reconciler.** Without visitors, no market is resolved, no position settled and no kill-switch exit made: `/internal/pipeline` has no scheduler and the web app does not forward it. The Hobby plan allows one run a day | open; a separate worker solves it |
| W3 | Nothing reports a stopped worker. `/internal/ops/status` shows the last heartbeat, but nobody asks | open; needs the host |
| W4 | `GENERATE_SIGNALS`, `EVALUATE_SIGNALS` are remains of an older design | harmless, left as they are |
| W5 | Duplicate workers, orphaned schedules, workers with old code | none found |
| W6 | Scripts outside the repository | only helper scripts of the audits; they are in the archives |

## 5. Activation

"Last verified" for all: 31 December, by local tests only. Nothing below is active, and nothing may be activated without the owner.

| | Configuration | Now | What the owner must do first |
| --- | --- | --- | --- |
| Background worker and all job kinds | `DATABASE_URL`, `INTEL_PIPELINE_MODE=worker`; optional `INTEL_EVAL_INTERVAL_MS` and the `paper:settlement` limit | inactive | approve host, database, secrets and deployment (A9) |
| Event sources (`INGEST_FUNDAMENTAL_EVENTS`) | a source row that is enabled **and** a recorded right | inactive, no right recorded | approve rights (A10), then an operator starts `fundamental:scan` |
| Market source other than synthetic | none exists | impossible | A10 and new code |
| Vercel cron | `apps/web/vercel.json`, `CRON_SECRET` | inactive | approve a deployment (A9) |
| Staging health | variable `STAGING_BASE_URL` | starts daily, does nothing | set the variable after a deployment |
| CI | `.github/workflows/ci.yml` | active on pull requests and pushes to `main` | approve a push (A4) |

A numbers: [approvals](release-approvals.md).

## 6. Commands

Local only, after `pnpm build`, with the environment of [environment.md](../environment.md).

```bash
pnpm --filter @synodos/api worker                       # start
node apps/api/dist/worker.js --once                     # run what is due, then exit
pnpm --filter @synodos/api admin:jobs status            # queues, workers, dead jobs
pnpm --filter @synodos/api admin:kill-switch on "<reason>"
pnpm --filter @synodos/api admin:resolve-market --help  # synthetic results
```

Other tools: `scripts/db/*` (backup, restore, privilege checks, provider emulation), `apps/api/scripts/load/*` (load tests),
`scripts/mutation/*` (planted faults), `scripts/staging/start-single-service.mjs` (one machine), `scripts/release/build-candidate.sh`.
Tests, load tests and mutation runs delete databases: they need an explicit throwaway server.
