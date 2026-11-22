# SYNODOS

Prediction-market research, intelligence and **paper** trading platform.

> **Release status: Sprint 0 foundation, paper trading only.** There is no real-money execution path,
> no live trading switch and no approved venue integration. All market data comes from a deterministic
> mock adapter describing **fictional** markets. See [docs/sprint-0-readiness.md](docs/sprint-0-readiness.md)
> and [docs/implementation-log.md](docs/implementation-log.md) for exactly what is verified and what is not.

## What works today (verified locally)

- Account registration, login/logout, server-side sessions, password reset and change, protected routes.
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
#   role synodos / password synodos_local_dev, databases synodos_dev and synodos_test
docker compose up -d postgres        # optional, if Docker is available
cp .env.example .env                 # local placeholders only — no secrets
pnpm db:migrate
pnpm dev:api                         # http://127.0.0.1:4000 (applies migrations in local)
API_ORIGIN=http://127.0.0.1:4000 pnpm dev:web   # http://localhost:3000
```

Open http://localhost:3000, create an account and use the Probability workspace. Password-reset emails
are printed to the API's stdout in `local` (no mail provider is integrated).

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

- [Sprint 0 readiness assessment](docs/sprint-0-readiness.md) — discrepancies, blockers, decisions needed
- [Implementation log](docs/implementation-log.md) — what was built, evidence, outstanding work
- [Architecture decision records](docs/adr/README.md)
- [Database schema and migrations](docs/database.md)
- [Environment variables](docs/environment.md)
- [Security notes](docs/security.md)

Product source of truth: the *SYNODOS | Product & Engineering Workspace* in Notion.
