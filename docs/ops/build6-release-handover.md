# Build 6 — release handover (PR #11)

> **Replaced on 31 December 2026** by [approvals and release sequence](../handover/release-approvals.md) and [reconciliation](../handover/github-reconciliation.md): new commits, and hosted
> CI runs again because the repository is public. Kept as the record of 30 December.

**22 Dec 2026.** Frozen head: `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef`.

| Question | Answer |
| --- | --- |
| Is development complete? | **Yes.** All five work items are met; no open defect is known |
| Can it be merged? | **Not yet.** Gates 1–4 in §2 are open |
| Can it be deployed? | **No.** There is no hosted database, worker or configuration ([list](hosting-configuration.md)) |

Paper trading only. Outcomes are synthetic: nothing here is evidence of forecasting skill.

## 1. Verification

Local runs, not GitHub CI, on the exact head `4d73491`:

| Check | Result |
| --- | --- |
| Format, lint, typecheck, build, dependency audit, secret scan | pass |
| Unit / script tests | 195 / 26 |
| Migrations twice, lockdown, runtime-role probes | pass; 72 probes |
| API integration: plain / pooler / Supabase-shaped / Neon-shaped | 287 each |
| Browser tests: HTTP / embedded / embedded staging | 79 / 66 + 1 skipped by design / 9 |
| Mutation campaign | 52 of 52 killed |
| Real workers killed during execution (one-off script) | 300 orders: no duplicate or lost fill; 4 expired unfilled ([details](../paper-loop.md)) |

| Not run on this head | Status |
| --- | --- |
| Upgrade 0014 → 0016 with data kept | passed at `624ae0a`; migrations unchanged since |
| Latency and load benchmarks | run on earlier commits; API code unchanged since `456bbef` |
| GitHub CI, run 51174045903, two attempts | **blocked by billing: 0 steps ran.** Not a pass, not a code failure |
| Anything on a hosted database or on Vercel | not possible yet |

## 2. Release gates

| # | Gate | Who | Passed when | State |
| --- | --- | --- | --- | --- |
| 1 | GitHub CI on the exact head | owner fixes billing, then a re-run | all three jobs succeed with more than 0 steps on PR #11's head ([steps](build6-merge-runbook.md) §6) | open |
| 2 | Owner review of PR #11 | owner | acceptance recorded on the PR | open |
| 3 | Vercel deployments suppressed | owner | the Ignored Build Step says "Don't build anything", and the next push that happens anyway shows `CANCELED` | open: the push of `4d73491` was still built |
| 4 | Approval to merge | owner | explicit approval of the route: only #11, base changed to `main`, merge commit ([route A](build6-merge-runbook.md)) | open |

- Gate 3 comes before gate 4 because a push to `main` starts a **production** deployment.
- Changing the base does not start CI. If the head or the base changes, gate 1 starts again.
- Deployment is a separate, later decision with its own list: [hosting-configuration.md](hosting-configuration.md) §7.

## 3. Owner decisions, 22 Dec 2026

| Decision | Value | Condition |
| --- | --- | --- |
| ADR-005 | **accepted**: background paper execution, queued (202) API responses | — |
| `paper:exec` | **8** | every deployment |
| `paper:settlement` | **2** | only where a separate worker process runs. Without one, leave the default: the value was measured with a worker |

**Nothing has been applied:** no hosted environment exists. At deployment, after the migrations, run once per environment with
that environment's database settings:

```bash
pnpm --filter @synodos/api admin:jobs set-limit paper:exec 8
pnpm --filter @synodos/api admin:jobs set-limit paper:settlement 2   # only with a separate worker
pnpm --filter @synodos/api admin:jobs status
```

8 is also the general default. Setting it explicitly keeps it at 8 if the default changes. Each change is audited and takes
effect at the next claim. Keep the worker at 4 slots, the setting used in the measurements.

**Still open, for deployment only:**
- **`WORKER_LEASE_MS`.** With the default 60 s, an order held by a killed worker expires unfilled. That is safe. Filling it instead
  needs a lease well below the 60 s order deadline; only 5 s was tested.
- **Proposition ceiling.** Start a hosted database at 1,000 ([evidence](../build6-owner-brief.md) §3). 10,000 is not supported.

## 4. This documentation follow-up

It is separate from PR #11 and changes only documentation. Merge it after PR #11, through its own pull request and CI run.
Until then, PR #11's own files still call ADR-005 "pending" and overstate recovery after a killed worker; its description
is correct.

Next build: [next-build-plan.md](../next-build-plan.md).
