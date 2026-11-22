# SYNODOS — Sprint 0 Implementation-Readiness Assessment

**Date:** 22 November 2026 · **Branch:** `ccr-96db0a47-351uhr` · **Author:** engineering (AI-assisted)
**Status labels used:** Confirmed / Proposed / Open / Blocked / Verified

## 1. What was inspected

| Source | Finding |
| --- | --- |
| Git repository (`flux-web3/synodos`) | One commit (`0de52ad Initial commit`), one file (`README.md`, 2 lines). Branches `main` and `ccr-96db0a47-351uhr` at the same commit. No code, schema, tests, CI, deployment config, env handling or integrations existed. Working tree clean. |
| Notion — *SYNODOS \| Product & Engineering Workspace* | Root hub, docs 01–15, the 3 Nov 2026 architecture/pricing page, Supabase-vs-Render audit, Supabase workload-fit audit, backlog, feature checklist, risk register, tools register, venue registry. |
| Pages read in full | Root hub; 03 Architecture; 04 Strategy/Probability; 07 Data Model; 13 Trade Decision Reports; 14 Founder Decisions; Platform Architecture 3 Nov; Supabase Workload Fit 3 Nov; backlog items SYN-6, SYN-68, SYN-69. |
| Not read in full (summarised via hub/audit references) | 01 PRD, 02 Market Research, 05 Security, 06 MVP Scope, 08–12, 15 Audit. Requirement IDs (FR-0xx) are taken from the backlog's traceability fields. |
| Local toolchain | Node 22.23, pnpm 10.28, PostgreSQL 16.15 (native), Python 3.13, Chromium + Playwright. **No Docker daemon** in this environment. |

## 2. Reconciliation checkpoints

| Checkpoint (brief) | Verified value | Method |
| --- | --- | --- |
| 77 backlog items / 479 pts | **77 / 479** — matches | Full SQL query of backlog DB, summed |
| Sprint 0: 13 items / 74 pts | **13 / 74** — matches (SYN-1–7, 58, 59, 67, 68, 69, 71) | Same query |
| 85 features | **85** — matches | `COUNT(*)` |
| 54 MVP features | Doc-stated 54; **not independently counted** | Notion query quota exhausted mid-audit |
| 32 risks | **32** — matches | `COUNT(*)` |
| 18 tools, 6 venues | Doc-stated; **not independently counted** | Quota exhausted |

## 3. Discrepancies and conflicts

### D-1 Database/identity vendor — brief vs. documentation (material)
* **Brief:** Vercel + Render + **Render PostgreSQL** + Resend.
* **Latest reconciled docs (3 Nov 2026):** Vercel + **Supabase PostgreSQL/Auth/RLS** + Render API/workers + Render Workflows (finite jobs) + Resend. Render PostgreSQL is a "benchmark-triggered alternative". **DEC-011 remains Open.**
* **Resolution applied:** follow the docs as source of truth, but build a **vendor-portable PostgreSQL 16 schema** (no Supabase-only features such as `auth.uid()` RLS policies). The same migrations run locally, on Supabase, or on Render PG. Decision returned to owner (see §7, A-1).

### D-2 Internal documentation conflicts (record; propose correction)
1. *Platform Architecture 3 Nov*, §6 toolchain table lists **"Database: Render PostgreSQL"**, contradicting the page's own §1/§3 Supabase recommendation.
2. Same page §10 step 3: "Provision isolated staging environments, **Render Postgres**…" — same conflict.
3. Same page lists "Supabase Pro alternative… only if broader BaaS features are preferred over Render PG" in the pricing table — stale pre-reconciliation wording.
* **Proposed correction:** update those three rows to "Supabase PostgreSQL (DEC-011 pending); Render PG = fallback".

### D-3 Sprint 0 scope — brief vs. backlog (material)
The documented Sprint 0 is predominantly **compliance, contracts and gates**. The brief's Sprint 0 additionally pulls forward work the backlog sequences into Sprints 1–5:

| Brief Sprint 0 area | Backlog item(s) | Backlog sprint |
| --- | --- | --- |
| Auth, sessions, settings | SYN-8 | Sprint 1 |
| Schema + migration framework | SYN-9 | Sprint 1 |
| Provider abstraction + mocks | SYN-10 (and SYN-13 fixtures) | Sprint 1 |
| EV/fee calculator | SYN-25 | Sprint 4 |
| Paper engine, costs, partial fills | SYN-27, SYN-28 | Sprint 5 |
| Central RiskService | SYN-29 | Sprint 5 |
| Trade report model, lifecycle, assembler, tests | SYN-51, 52, 56, 57 | Sprint 5 |
| UI shell | SYN-14/15/33/54 (partial) | Sprints 2–6 |

* **Resolution applied:** the owner's brief is an explicit instruction and the backlog states sprint buckets are "proposed sequencing only". Engineering items are pulled forward as **foundations** (contracts, invariants, deterministic logic, mock data). Nothing is marked Done in Notion without review (per SYN-6 DoD: protected branch requires review).

### D-4 Paper-only vs. product positioning (no conflict, clarified)
Doc 14 confirms SYNODOS "is not a paper-trading-only product". The brief's "initial release paper only" is consistent with launch gates. Implementation makes live execution **structurally absent** (no code path, no flag, DB `CHECK (mode = 'PAPER')`), not merely switched off. A future live path requires a new ADR, a separate service and a migration that changes the constraint.

## 4. Sprint 0 item disposition

| ID | Item | Disposition in this pass |
| --- | --- | --- |
| SYN-1 | Target jurisdictions & eligibility | **Blocked** — founder + counsel (DEC-009) |
| SYN-2 | Venue API terms & multi-customer permissions | **Blocked** — legal/commercial; registry encoded with current documented status |
| SYN-3 | ADRs & service boundaries | **Implemented (Proposed ADRs)** — `docs/adr/` |
| SYN-4 | Threat model & signer trust boundary | **Partially** — Sprint 0 web/API threat notes in `docs/security.md`; signer review blocked on venue auth research |
| SYN-5 | Canonical event/market/outcome/resolution contracts | **Implemented** (zod contracts + DB) — no real venue samples yet |
| SYN-6 | Repo, environments, CI gates | **Implemented** — CI workflow written; branch protection + secret manager need owner action |
| SYN-7 | First read-only venue feasibility | **Blocked** — DEC-003/DEC-015 commercial data rights |
| SYN-58 | Instrument families & contract semantics | **Partially** — binary-outcome family modelled; others rejected fail-closed |
| SYN-59 | Capability, data-rights & terms registry gate | **Implemented** (registry + enforcement) |
| SYN-67 | Polymarket data clearance | **Blocked** — written agreement required |
| SYN-68 | Data-rights policy, fail-closed | **Implemented** (evaluator, enforcement points, tests); real policies all non-ALLOW |
| SYN-69 | Order capability profiles & conformance tests | **Implemented** for mock + Robinhood conformance fixture (research-only) |
| SYN-71 | Privacy processing inventory / DPIA | **Blocked** — jurisdiction decision |

## 5. Architecture suitability assessment

The documented topology is sound for a read-only/paper MVP. Points that need engineering attention:

1. **IPv4/IPv6:** Render is IPv4-only; Supabase direct + dedicated pooler are IPv6 by default. Persistent Render workers must use **Supavisor session mode (port 5432, TLS)**; transaction mode breaks prepared statements (node-postgres uses unnamed statements by default, but named statements would break). Config exposes `DATABASE_URL` + `DATABASE_SSL` and pool sizing.
2. **Cross-site cookies:** web on Vercel and API on Render are different sites. Third-party cookies are unreliable. **Decision:** the Next.js app proxies `/api/*` to the API (rewrites), so the session cookie is first-party, `HttpOnly`, `SameSite=Lax`, `Secure`.
3. **Queue:** Supabase Queues is Public Alpha → excluded. Durable state is in Postgres tables (orders in `AUTHORIZED` state act as the durable intent). In Sprint 0, paper execution runs in-process behind an `ExecutionPort`; moving it to a Render worker with a lease-claimed outbox is the next step (ADR-005).
4. **Market data:** high-frequency books stay out of transactional tables; only the decision-time snapshot is persisted (inside the report snapshot and `market_snapshots`).
5. **Python worker:** not introduced — no statistical workload exists yet.
6. **Cost:** nothing provisioned; $0 incurred.

## 6. What exists after this pass (verified 22 Nov 2026 — details in `docs/implementation-log.md`)
Monorepo (`apps/web`, `apps/api`, `packages/domain`, `packages/venues`); six sequenced SQL migrations with a
checksum guard and DB-level invariants; session auth with password reset and change; versioned risk policy;
venue registry with fail-closed data-rights gate; deterministic mock market data (fictional markets, labelled
SIMULATED); deterministic paper execution with partial fills, typed fees and slippage; position accounting
with realised and estimated unrealised P&L; Trade Decision Reports persisted and hashed **before** simulated
submission (failure blocks the trade — tested and mutation-checked); append-only report timeline; JSON/CSV
export; web UI over all of the above. Evidence: 56 domain + 11 venue + 59 API integration tests and 6
Playwright journeys passing; production build passing; dependency audit clean.

## 7. Decisions requiring owner approval

| # | Decision | Recommendation | Impact if deferred |
| --- | --- | --- | --- |
| A-1 | **DEC-011** stack (Supabase vs Render PG) | Approve Supabase PG as documented; keep schema portable | Blocks staging provisioning only |
| A-2 | Identity: app-owned sessions (implemented) vs Supabase Auth | Keep app-owned for MVP (works on either DB, no vendor lock, no parallel identity system); revisit if Supabase Auth features (OAuth/MFA) are wanted | Swapping later costs ~1 story |
| A-3 | Accept Sprint 0 scope pull-forward (D-3) and re-baseline Sprints 1–5 | Accept; re-point SYN-8/9/10/25/27/29/51/52/56/57 as "foundation delivered, Review" | Backlog drifts from reality |
| A-4 | PDF export | Implement in Sprint 1 with a server-side renderer (dependency choice needed) | JSON/CSV available now |
| A-5 | Email verification before paper trading | Required before private beta | Registration currently allows unverified accounts |
| A-6 | GitHub branch protection + secret manager | Enable on `main` (owner action) | CI is advisory only |
| A-7 | DEC-003/015 first data venue + written data rights | Founder/legal | No real market data can be ingested |

## 8. Blockers (external)
Commercial data rights for all five venues (Kalshi written permission; Polymarket ToS 11 Aug 2026 + ICE licensing; Opinion/Predict.fun/SX Bet unconfirmed), legal entity and jurisdictions (DEC-009), payment underwriting (DEC-014), signer model (DEC-004). None blocks the paper/mock foundation.
