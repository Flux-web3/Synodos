# Architecture and state of each part

**31 December 2026**, read at the candidate `b328fe427f634c643a7e2672e2f51eac8b36a950`. Overview and data flow: [HANDOVER.md](../../HANDOVER.md) section 2.
Decisions: [docs/adr](../adr/README.md).

## 1. Components

| Component | Source | Entry point |
| --- | --- | --- |
| Web application | `apps/web/src/app` (pages), `apps/web/src/components` | `next start` |
| API proxy, or API in the web process | `apps/web/src/app/api/[...path]/route.ts` | `API_ORIGIN` or `API_EMBEDDED_MODULE`; [environment.md](../environment.md) |
| API | `apps/api/src/server.ts`, `serverless.ts` | `node apps/api/dist/server.js` |
| Accounts and sessions | `apps/api/src/auth` | `/auth/*` |
| Discovery, features, signals, alerts, scoring, settlement | `apps/api/src/intel` | jobs |
| Paper trading and reports | `apps/api/src/trading` | routes and `EXECUTE_PAPER_ORDER` |
| Background worker | `apps/api/src/worker.ts` | `node apps/api/dist/worker.js` |
| Calculations | `packages/domain` | library |
| Market data interface, venue rules | `packages/venues` | library |
| Migrations | `apps/api/migrations` | `pnpm db:migrate` |
| CI | `.github/workflows` | GitHub |
| Database tools | `scripts/db` | by hand |

## 2. State

These are seven separate facts. "Tested" means locally, on the candidate ([verification](verification.md)); no candidate commit was tested on GitHub.
"Pushed" is about the present version.

| Part | Implemented | Tested | Committed | Pushed | Deployed | Configured | Running |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Accounts, sessions, access gate | yes | yes | yes | yes | no | no | no |
| Catalogue, features, signals, alerts | yes, synthetic data | yes | yes | PR #11, without the last corrections | no | no | no |
| Official event sources, event studies | yes | yes, with fixtures | yes | PR #10, without 21 corrections | no | sources **off** | no |
| Forecasts and scoring | yes | yes | yes | PR #11, without the last corrections | no | no | no |
| Paper execution, exits, settlement | yes | yes | yes | PR #11, without the last corrections | no | no | no |
| Kill switch | yes | yes | yes | **the full version: no** | no | no | no |
| Portfolio breakdowns, shared order books | yes | yes | yes | **no** | no | no | no |
| Background worker | yes | yes | yes | PR #11 | no | **no host definition** | no |
| Redesign | yes, on its branch | **not on the candidate** | yes | yes, no pull request | no | no | no |
| Hosted CI | yes | failed on 31 December | yes | correction: **no** | — | yes | on push only |
| Hosting (Vercel) | configuration only | no | yes | yes | **10 of 10 failed** | no variables | no |
| Hosted database | migrations only | emulated | yes | in part | no | no project | no |
| Real market data | interface only | no | — | — | no | no rights | no |
| Live trading | **no, by decision** | — | — | — | — | — | — |
