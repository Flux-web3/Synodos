# SYNODOS

Prediction-market research, intelligence and **paper** trading platform.

> **Default-branch baseline:** Sprint 0 foundation, paper trading only. There is no real-money execution path,
> no live trading switch and no approved real-venue integration in `main`. The main-branch market catalogue
> uses a deterministic mock adapter describing **fictional** markets. See [docs/sprint-0-readiness.md](docs/sprint-0-readiness.md)
> and [docs/implementation-log.md](docs/implementation-log.md) for the dated implementation evidence.

> **Current delivery boundary (25 November 2026):** Signal-to-Paper implementation is in open, unmerged PR [#5](https://github.com/Flux-web3/Synodos/pull/5), stacked on open PR [#4](https://github.com/Flux-web3/Synodos/pull/4). PR #5 head `02f67e50178d424e5f4daa90849c8f7490c9abcd` passed all three required hosted CI jobs in run [45456750761](https://github.com/Flux-web3/Synodos/actions/runs/45456750761). Implementation-code tests also passed on earlier head `d888846` in run [45395168486](https://github.com/Flux-web3/Synodos/actions/runs/45395168486). PR #5 is not in `main`; PRs #4 and #5 remain open/unmerged, and nothing is deployed. The PR implementation uses synthetic data and paper execution only; models remain experimental and uncalibrated. No commercial data rights or regulatory clearance have been obtained. Documentation reconciliation is in open, docs-only PR [#6](https://github.com/Flux-web3/Synodos/pull/6), head `7810cc1`; its latest run `45561940246` had a successful secret scan, while the remaining required checks were still running at the last verification. Do not treat PR #6's post-correction CI as green until it completes.

## What works on `main` (verified locally)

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
- On `main`, stale-order reconciliation (crash-safe release of risk reservations) and deterministic forecast
  scoring (Brier, log loss, reliability) exist in the domain package; persisted forecasts are not wired to
  scoring there. PR #5 adds persisted **synthetic** forecasts/resolutions, scoring, a performance view and
  walk-forward replay. Those diagnostics do not establish real-world calibration or skill.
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
pnpm test:integration     # API against PostgreSQL (resets the *_test database)
pnpm build
pnpm test:e2e             # Playwright; starts an isolated API + web on ports 4100/3100 (*_e2e database)
```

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
- [Next milestone plan](docs/next-sprint-plan.md)
- [Sprint 0 readiness assessment](docs/sprint-0-readiness.md) — discrepancies, blockers, decisions needed
- [Implementation log](docs/implementation-log.md) — what was built, evidence, outstanding work
- [Architecture decision records](docs/adr/README.md)
- [Database schema and migrations](docs/database.md)
- [Environment variables](docs/environment.md)
- [Security notes](docs/security.md)
- [Venue account authorization model](docs/venue-account-authorization.md) — SYNODOS login versus venue API/wallet authorization; future trading permissions and no-withdrawal boundary

Product source of truth: the *SYNODOS | Product & Engineering Workspace* in Notion.
