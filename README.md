# SYNODOS

Prediction-market research, intelligence and **paper** trading platform.

> **Current state (31 December 2026): [HANDOVER.md](HANDOVER.md).** The notes below are older; where they differ, the handover is right.

> **Default-branch baseline: Sprint 0 foundation, paper trading only.** The default branch has no real-money execution path, live-trading switch or approved venue integration. Its market data comes from a deterministic mock adapter describing **fictional** markets. The later Signal-to-Paper, multi-market and Build 4 changes remain in open, unmerged PRs below; they are not part of `main`. See [docs/sprint-0-readiness.md](docs/sprint-0-readiness.md) and [docs/implementation-log.md](docs/implementation-log.md) for implementation and evidence boundaries.

> **Historical delivery snapshot (24 November 2026):** The default branch contained the Sprint 0 foundation. Signal-to-Paper implementation was on open, unmerged PR #5, stacked on open PR #4. The earlier implementation-code checkpoint `d888846` passed hosted CI run [45395168486](https://github.com/Flux-web3/Synodos/actions/runs/45395168486); that was not the current PR #5 head/CI evidence. These changes were not in `main` and nothing was deployed. The PR implementation used synthetic data and paper execution only; models were experimental and uncalibrated. No commercial data rights or regulatory clearance had been obtained.

> **Current PR stack (27 November 2026):** PR #4 → #5 → #7 → #8 are open and unmerged; PR #6 is an independent documentation PR based on #5 and is also open/unmerged. PR #8 contains the Build 4 implementation plus the 27 November documentation corrections; nothing has been merged, deployed or provisioned. The original Build 4 implementation head `24643e95b66b9a288baa99c0cb90ee79dd937478` passed all three CI jobs in run [45886931635](https://github.com/Flux-web3/Synodos/actions/runs/45886931635); later documentation-only commits require their own exact-head CI. Use [PR #8](https://github.com/Flux-web3/Synodos/pull/8) for the moving current head and latest run. Build 4 keeps PWA install/offline deferred under DEC-016 (`PWA_ENABLED` off by default), makes per-queue limits database-enforced across workers, adds browser-alert state integrity, automated accessibility and PWA-security coverage, and fixes process crashes on database connection loss. Manual assistive-technology testing and hosted capacity remain unverified. A browser-alert retry gap discovered after Build 4 is documented in `docs/alerts-browser-channel.md` and `docs/build4-hardening.md`; it is not claimed fixed.
>
> See [docs/build4-hardening.md](docs/build4-hardening.md), [docs/alerts-browser-channel.md](docs/alerts-browser-channel.md) and [docs/implementation-log.md](docs/implementation-log.md).

> **Update (22 December 2026):** two more builds are stacked on #8, both open and unmerged; nothing is merged or deployed.
> - **PR #9 (Build 5)** fixes the browser-alert retry gap mentioned above.
> - **PR #11 (Build 6, branch `feat/build6-close-paper-loop`, stacked on #9) closes the paper loop:**
>   - immutable user forecasts;
>   - durable paper execution on the existing job outbox (the API records the intent; a fenced job executes it);
>   - SYNTHETIC-only market resolution with corrections and disputes;
>   - idempotent settlement with compensating corrections;
>   - forecast scoring at `GET /analytics/forecasts` and `/analytics`, labelled **SIMULATED OUTCOMES**.
>
> Outcomes are synthetic fixtures: they are not real results and not evidence of forecasting skill. See [docs/paper-loop.md](docs/paper-loop.md). Hosted CI has not run on PR #11: GitHub refuses to start jobs because of an account billing problem. PR #10 is a separate draft (a historical snapshot of later work) and is not Build 6.

> **Crypto fundamental intelligence foundation (12 December 2026):** the next stacked build is being developed on `feat/crypto-fundamental-event-foundation` above the Build 6 paper-loop branch. Build 1 adds rights-aware source observations, canonical event versions, source lineage and verified asset links. It uses synthetic fixtures only; source registry/rights are owner-controlled and no external news feed, forecast or live trading capability is enabled. See [docs/fundamental-intelligence-build1.md](docs/fundamental-intelligence-build1.md).\n\n## Sprint 0 foundation on the default branch (verified locally)

- **SYNODOS-account** registration, login/logout, server-side sessions, password reset and change, protected routes. This is the login to SYNODOS only; users do not log in to prediction-market venues through SYNODOS.
- Market discovery over synthetic markets, with independent YES/NO order books.
- **Probability workspace:** user probability estimate → deterministic depth-weighted EV after fees →
  central risk decision → paper trade.
- **Scalp workspace:** executable round-trip economics (entry asks, exit bids, both legs' fees, break-even)
  → risk decision (scalp entries are off by default, DEC-012) → paper trade.
- **Trade Decision Reports:** the report and its frozen, hashed pre-trade snapshot are committed
  **before** the simulated order is submitted; a failed report write blocks the trade. Fills, exits and
  closure append to the same report. Search, JSON and CSV export.
- Paper portfolio with append-only ledger, realized P&L from fills and estimated unrealized P&L.
- Versioned per-user risk policy; data-rights and capability gates that fail closed.
- Stale-order reconciliation (crash-safe release of risk reservations) and deterministic forecast scoring
  (Brier, log loss, reliability) in the domain package — scoring is not yet wired to stored forecasts.
- Deployment safety: least-privilege runtime DB role, fail-loud startup on migration drift or misconfiguration,
  direct-API access refused. **Nothing is deployed** — see [docs/staging-readiness.md](docs/staging-readiness.md).

## Repository layout

| Path | Contents |
| --- | --- |
| `packages/domain` | Pure, deterministic logic: decimals, fees, EV, sizing, paper fill simulator, positions, order state machine, risk, data rights, capability profiles, report contracts and hashing |
| `packages/venues` | Read-only market-data port, mock provider, venue registry, conformance harness |
| `apps/api` | Fastify API, SQL migrations, auth, paper trading, reports |
| `apps/web` | Next.js 16 web application and Playwright E2E tests |
| `docs/` | Readiness report, ADRs, database, environment, security, implementation log |

## Quick start (local)

Prerequisites: Node 22 (`.nvmrc`), pnpm 10, PostgreSQL 16.

```bash
pnpm install
# Database: either docker compose (see docker-compose.yml) or a local PostgreSQL 16 with:
#   role synodos / password synodos_local_dev, databases synodos_dev, synodos_test, synodos_e2e, plus the
#   least-privilege runtime role (docker compose does this automatically via scripts/init-local-db.sql):
#   psql "postgres://synodos:synodos_local_dev@localhost:5432/postgres" -v app_password=synodos_app_local -f scripts/db/create-app-role.sql
#   integration tests also need test-only roles (created automatically in CI):
#   psql -U postgres -v owner=synodos -f scripts/db/create-test-roles.sql
docker compose up -d postgres        # optional, if Docker is available
cp .env.example .env                 # local placeholders only — no secrets
pnpm db:migrate
pnpm dev:api                         # http://127.0.0.1:4000 (applies migrations in local)
API_ORIGIN=http://127.0.0.1:4000 pnpm dev:web   # http://localhost:3000
```

Open http://localhost:3000, create a **SYNODOS account** and use the Probability workspace. This local login is for SYNODOS; venue credentials or trading-account connections are not part of the current paper-only build. Password-reset emails are printed to the API's stdout in `local` (no mail provider is integrated).

## Quality gates

```bash
pnpm format:check && pnpm lint && pnpm typecheck
pnpm test:unit            # domain + venues
pnpm test:integration     # API against PostgreSQL (drops and recreates the *_test databases)
pnpm build
pnpm test:e2e             # Playwright; starts an isolated API + web on ports 4100/3100 (*_e2e database)
```

The API and browser tests **drop databases**, so they have no default server: without the variables below they stop
before connecting. Name a disposable PostgreSQL only, never one that holds anything you want to keep. For the local
database of the quick start:

```bash
export TEST_DATABASE_URL=postgres://synodos_app:synodos_app_local@localhost:5432/synodos_test
export TEST_ADMIN_DATABASE_URL=postgres://synodos:synodos_local_dev@localhost:5432/synodos_test
export E2E_DATABASE_URL=postgres://synodos_app:synodos_app_local@localhost:5432/synodos_e2e
export E2E_ADMIN_DATABASE_URL=postgres://synodos:synodos_local_dev@localhost:5432/synodos_e2e
```

API tests that need no database: `pnpm --filter @synodos/api test:unit`.

CI (`.github/workflows/ci.yml`) runs all of the above plus `pnpm audit` and a gitleaks secret scan.

## Documentation

- [Identity & venue-authorization audit](docs/identity-venue-authorization-audit.md) — SYNODOS login vs future venue grants
- [Product design package (WP2)](docs/design/README.md) — prototype, screens, specifications
- [PR #1 release-readiness assessment](docs/release-readiness-pr1.md) — final review R1–R5, recommendations, accepted risks
- [Branch protection (owner action)](docs/ops/branch-protection.md)
- [Independent audit, 22 Nov 2026](docs/audit-2026-11-22.md) — findings D1–D17, fixes, boot drill
- [Verified test report](docs/test-report.md) — local vs hosted CI counts, secret scan
- [Staging readiness](docs/staging-readiness.md) and [runbooks](docs/runbooks.md)
- [Architecture & scope reconciliation](docs/architecture-reconciliation.md) — DEC-011, identity, DEC-016 (recommendations only)
- [Build 6 owner brief](docs/build6-owner-brief.md) — open decisions, queue limits, proposition ceiling
- [Hosting owner brief](docs/hosting-owner-brief.md) and [configuration](docs/ops/hosting-configuration.md) — Vercel, database, worker; production blocked
- [Release candidate](docs/ops/release-candidate.md) — order, conflicts, gates and steps for PR #11, the portfolio branch and PR #10
- [Evidence manifest](docs/ops/release-evidence.md) — every check of the release candidate with command, commit and result
- [Final review](docs/ops/owner-review.md) — findings in the three parts of the release candidate
- [Hosted release gates](docs/ops/hosted-release-gates.md) — billing, Vercel, database, worker, secrets, migration and rollback
- [Build 6 merge runbook](docs/ops/build6-merge-runbook.md) — PR order, protections, billing and CI re-run
- [Hosted queue validation](docs/ops/hosted-queue-validation.md) — latency results, test plan, monitoring
- [Closed paper loop (Build 6)](docs/paper-loop.md) — forecasts, durable execution, synthetic resolution, settlement equations, scoring
- [Next milestone plan](docs/next-sprint-plan.md)
- [Sprint 0 readiness assessment](docs/sprint-0-readiness.md) — discrepancies, blockers, decisions needed
- [Implementation log](docs/implementation-log.md) — what was built, evidence, outstanding work
- [Architecture decision records](docs/adr/README.md)
- [Database schema and migrations](docs/database.md)
- [Environment variables](docs/environment.md)
- [Security notes](docs/security.md)
- [Venue account authorization model](docs/venue-account-authorization.md) — SYNODOS login versus venue API/wallet authorization; future trading permissions and no-withdrawal boundary

Product source of truth: the *SYNODOS | Product & Engineering Workspace* in Notion.


### Fundamental Intelligence build status

- **Build 1:** rights-aware source registry, append-only rights and observation evidence, canonical event versions, event lineage and verified asset links. See [Build 1 implementation notes](docs/fundamental-intelligence-build1.md).
- **Build 2:** bounded adapter contract and durable, lease-fenced fixture ingestion/normalization path. The production adapter registry is empty; no external source is connected or enabled. See [Build 2 implementation notes](docs/fundamental-intelligence-build2.md).
- Both builds are draft work on `feat/crypto-fundamental-event-foundation`; neither is production-deployed. Observe + Paper boundaries remain unchanged.


- **Build 3:** adds dormant public-official adapters for the BLS release calendar, Federal Reserve Board monetary-policy RSS and USGS significant-earthquake GeoJSON. Seeded source descriptors are disabled and have no rights grants. See [Build 3 implementation notes](docs/fundamental-intelligence-build3.md).


**Manual activation path:** once an owner has approved the applicable source-rights row and enabled a source, run `pnpm --filter @synodos/api fundamental:scan <source-id> [batch-size]`. The CLI validates source eligibility before queuing; the worker rechecks it before each fetch. The first scan schedules later scans using that adapter's polling interval.


- **Build 4:** adds a rights-checked `/fundamental/events` API and a Fundamentals page. Derived event/asset context requires a separate `can_display_derived` permission; existing grants default to denied. See [Build 4 implementation notes](docs/fundamental-intelligence-build4.md).


- **Build 5:** adds owner-managed verified coin identities, collision-safe alias resolution and append-only alias retirement, plus authenticated verified-asset search and Fundamentals coin filtering. See [Build 5 implementation notes](docs/fundamental-intelligence-build5.md).


- **Build 6 — point-in-time move attribution:** adds a rights-checked manual investigation endpoint and Fundamentals UI panel. It checks whether the full event pipeline was ready before a user-entered move start and labels only strict evidence as a *potential catalyst*. It does not infer causality/direction, generate probabilities or detect live surges. See [Build 6 implementation notes](docs/fundamental-intelligence-build6.md).
