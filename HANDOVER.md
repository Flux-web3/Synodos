# SYNODOS — owner handover

**1 January 2027.** SYNODOS is a research, intelligence and **paper trading** platform for prediction markets. All market data, results and trades are
synthetic. **No real order can be placed**, nothing is deployed, and nothing shows real forecasting performance.

**In one minute**

- The product works and is tested locally, now with the new design. **All current work is on GitHub since 1 January 2027, in `handover/2027-01-01`.** Nothing of it is merged.
- **The transfer is not complete.** What is missing: [transfer checklist](docs/handover/transfer-checklist.md).
- `main` holds only the foundation of November. Everything since is in open pull requests.
- Hosted CI runs again since the repository became public. The first run stopped at a step whose correction is not yet on PR #11's branch. A push without a pull request starts no CI.
- Continue with [NEXT-CLAUDE-SESSION.md](NEXT-CLAUDE-SESSION.md).

| Subject | Document |
| --- | --- |
| **What is done, stored, on GitHub, deployed, missing** | [transfer-checklist.md](docs/handover/transfer-checklist.md) |
| Full project audit | [project-audit.md](docs/handover/project-audit.md) |
| Workers and automation | [worker-inventory.md](docs/handover/worker-inventory.md) |
| Branches, commits, pull requests | [github-reconciliation.md](docs/handover/github-reconciliation.md) |
| Defects, unfinished work, next tasks | [outstanding-work.md](docs/handover/outstanding-work.md) |
| Gates, approvals, release sequence | [release-approvals.md](docs/handover/release-approvals.md) |
| Parts of the system and their state | [architecture.md](docs/handover/architecture.md) |
| How to test, run CI, protect databases, restore archives | [runbook.md](docs/handover/runbook.md) |
| Security, public exposure, data rights | [security-register.md](docs/handover/security-register.md) |
| Test results | [verification.md](docs/handover/verification.md) |
| Rules for GitHub and Notion | [documentation-policy.md](docs/handover/documentation-policy.md) |

## 1. Scope

**Observe + Paper.** Users look at markets and signals, give their own probability, trade on paper, and read a report for every decision. Product source:
Notion, *SYNODOS | Product & Engineering Workspace*. Not in scope: live trading, venue accounts, custody, copied or automatic real execution.

## 2. Architecture

pnpm monorepo, strict TypeScript, Node 22, PostgreSQL 16.

| Part | Content |
| --- | --- |
| `apps/web` | Next.js pages, in the design of [docs/design/redesign](docs/design/redesign/04-implementation-handoff.md); forwards `/api/*` to the API or runs it in the same process |
| `apps/api` | Fastify API, background worker, admin commands, migrations |
| `packages/domain` | calculations without input or output: decimals, fees, simulation, risk, scoring |
| `packages/venues` | market data interface, synthetic sources, rules of the venues |

```text
source → catalogue, prices, features → evaluation → signals → alerts
                                                       │
user or signal → risk check → report + frozen snapshot + order (one transaction)
                                                       │
                                  job queue → simulated fill → position, ledger
                                                       │
                   exit monitor / market result → exit or settlement → report, scoring
```

Rules the code enforces: the report exists before the order is sent; money is decimal; history is append-only; unknown rights, fees or old data reject;
the database accepts only `mode = 'PAPER'`. Decisions: [docs/adr](docs/adr/README.md). Details: [paper-loop.md](docs/paper-loop.md),
[multi-market-platform.md](docs/multi-market-platform.md).

## 3. Database

- **No hosted database.** Tables and roles: [database.md](docs/database.md). The runtime role `synodos_app` cannot delete or change history.
- **Migrations** (`apps/api/migrations`, never edit one that was applied): 0001–0016 PR #11; 0017–0026 and 0029 PR #10; 0027, 0028, 0030, 0031 portfolio.
  The candidate has 31 without gaps.
- **44 recovered databases** in the original PostgreSQL cluster of the working container (`/var/lib/postgresql/16/main`). It is switched off and must stay so.
  Its files are unchanged ([verification](docs/handover/verification.md)). A cold copy is the archive `synodos-evidence-databases-cold.tar`; a server was started from it on 1 January ([runbook](docs/handover/runbook.md) section 3). **The container is temporary: the archive must
  be stored elsewhere.** Do not delete, reset or start them, whatever their names are.
- **Lost for good:** 134 test databases were deleted by mistake on 23 December. Five of them held evidence: 579 fills and 429 reports, all synthetic
  ([details](docs/ops/release-candidate.md)).

## 4. Interfaces and services

| Service | Use | State |
| --- | --- | --- |
| GitHub `Flux-web3/Synodos` | code, CI | active, public since 31 December |
| Vercel project `synodos` | planned hosting | every deployment failed (11 after the push of 1 January); no environment variables; Hobby plan does not allow commercial use |
| Supabase, Neon | planned database | **no SYNODOS project** |
| Notion | product source, backlog | active |
| Market data, e-mail, AI | — | none connected |

API: about 50 routes, defined in `routes.ts` files under `apps/api/src`; all except health, sign-in and registration need a session. Internal routes need `CRON_SECRET`.
Environment variables: [environment.md](docs/environment.md). Hosting: [hosting-configuration.md](docs/ops/hosting-configuration.md), [hosted gates](docs/ops/hosted-release-gates.md).

## 5. Security and data rights

- SYNODOS never asks for venue passwords, seed phrases, private keys or permission to withdraw. Connecting an outside account needs its own explicit consent
  ([rules](docs/venue-account-authorization.md)).
- A source is used, shown or exported only with a current, recorded right. Licences for real sources are missing.
- Three official event sources are prepared and **switched off**.
- **The repository is public.** No secret was found in it. What else can be seen, and what you may want to remove: [register](docs/handover/security-register.md).
- More: [security.md](docs/security.md).

## 6. Tests

Tests **delete databases**. Make a throwaway server first ([runbook](docs/handover/runbook.md) section 1).

```bash
pnpm install --frozen-lockfile
pnpm format:check && pnpm lint && pnpm typecheck && pnpm build && pnpm test
pnpm test:e2e && E2E_API_MODE=embedded pnpm test:e2e
pnpm --filter @synodos/web test:e2e:embedded-staging
```

Results: [verification.md](docs/handover/verification.md). Local results are not hosted CI.

## 7. Incidents and technical debt

No incident is open, since nothing runs. The most important debts: no host or alarm for the worker, the rule for outages is unproven with a real provider, and the
hosted CI has not run on the present commits. Full list: [outstanding work](docs/handover/outstanding-work.md).

## 8. Where to continue from, and the archives

**GitHub and Notion are enough to continue the work:** the branch `handover/2027-01-01` contains every current branch of the work
([reconciliation](docs/handover/github-reconciliation.md) section 2). In Notion: *SYNODOS | Product & Engineering Workspace*, page
*21 — Handover, Release Status & Continuity*.

```bash
git clone https://github.com/Flux-web3/Synodos.git && cd Synodos && git checkout handover/2027-01-01
```

Archives are only for what does not belong in a public repository: databases, raw logs, replaced candidates. They need a private place that lasts; today they
have none ([transfer checklist](docs/handover/transfer-checklist.md) section 2). Restoring them: [runbook](docs/handover/runbook.md) section 4.
