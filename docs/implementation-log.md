# Implementation log — Sprint 0 foundation

**Period:** 22 November 2026 · **Branch:** `ccr-96db0a47-351uhr` (PR #1 merged by the owner on 22 Nov 2026 as `e61fe8b`; WP3 follows on the same branch name)
**Environment:** local only. Nothing was deployed, provisioned or purchased. No live trading code exists.

Status labels: **Verified** (implemented and proven by automated tests run in this session) ·
**Implemented, not fully verified** · **Partial** · **Blocked** · **Proposed** · **Not started**.

## 1. What was inspected

Repository (one commit, one README — no prior code), the Notion workspace (hub, docs 03, 04, 07, 13, 14,
3 Nov architecture and Supabase audits, backlog database, SYN-6/68/69 acceptance criteria) and the local
toolchain. Findings and reconciliation counts: [sprint-0-readiness.md](sprint-0-readiness.md).

## 2. What was implemented

| Area | Status | Evidence |
| --- | --- | --- |
| Monorepo, strict TypeScript, ESLint (money rule: no `parseFloat`), Prettier, Vitest | Verified | `pnpm lint`, `typecheck`, `format:check` pass |
| CI workflow (format, lint, types, unit, migrations ×2, integration, build, audit, gitleaks, E2E) | Verified (hosted) | Run 45062966663: all 3 jobs success (see post-Sprint 0 audit below) |
| Config validation, structured redacted logging, error envelope, request ids, graceful shutdown | Verified | integration tests |
| Migrations 0001–0006 with checksum guard and DB-level invariants | Verified | `db.test.ts` (idempotent, tamper detection, immutability, PAPER-only, no order without report) |
| Auth: register, login, logout, sessions, reset, change password, rate limit, CSRF, proxy trust | Verified | `auth.test.ts` (19 tests), E2E |
| Settings: preferences, versioned risk policy | Verified | `reports.test.ts`, E2E |
| Domain: decimal, fees, book walk, probability EV, scalp round trip, sizing | Verified | 56 unit tests with hand-computed values |
| Order state machine, capability profiles, data-rights evaluator, central RiskService, exit gate | Verified | unit + integration tests |
| Provider port, deterministic mock adapter, venue registry, conformance harness, Robinhood fixture | Verified | 11 venue tests |
| Paper execution: report-before-submit, idempotency, reservations, IOC/FOK partial fills, exits, reconciliation state | Verified | `trading.test.ts` (22 tests) + mutation check (moving submission before persistence fails 3 tests) |
| Trade Decision Reports: frozen hashed snapshot, append-only timeline, integrity check, list/filter, JSON/CSV export | Verified | `reports.test.ts`, E2E |
| Web app: auth screens, shell, dashboard, markets, detail, Probability and Scalp workspaces, portfolio, history, reports, settings | Verified (critical journeys) | 6 Playwright journeys; visual review at desktop and mobile widths |
| PDF export | Not started | Decision A-4 |
| Research/LLM provider, probability model, strategy runners, settlement | Not started | Later sprints by design |

## 3. Files and modules

`packages/domain/src` (decimal, contracts, execution, portfolio, orders, capability, rights, risk, reports,
strategy) · `packages/venues/src` (provider, mock, registry, conformance) · `apps/api/src` (config, logger,
errors, audit, db, auth, http, mail, markets, portfolio, reports, settings, trading) · `apps/api/migrations` ·
`apps/web/src` (app routes, components, lib, proxy) · `apps/web/e2e` · `.github/workflows/ci.yml` · `docs/`.

## 4. Database changes

Six new migrations on a new database (no production data exists). See [database.md](database.md). The local
development database was recreated once: migration 0005 was amended before it was ever committed, and the
checksum guard correctly refused to start against the stale copy.

## 5. Tests executed (final run, 22 Nov 2026)

| Suite | Result |
| --- | --- |
| Domain unit | 56 passed |
| Venues unit / conformance | 11 passed |
| API integration (PostgreSQL 16) | 59 passed |
| Playwright E2E (Chromium) | 6 passed |
| Production build (API bundle + Next.js) | passed |
| `pnpm audit --prod` | no known vulnerabilities |

## 6. Bugs discovered and resolved during the build

1. `jsonb` parameters: node-postgres serialises JS arrays as Postgres arrays → fill recording failed. All jsonb
   parameters are now JSON-stringified. The failure path itself worked as designed (report marked
   `RECONCILIATION_REQUIRED`, no false success).
2. `UNKNOWN` orders released their risk reservation; they now hold it until reconciled.
3. `TRUNCATE` bypassed row-level immutability triggers → migration 0006.
4. Next.js `rewrites()` are resolved at build time and baked the API origin into the artifact → replaced by a
   runtime route-handler proxy.
5. `trustProxy: true` let clients spoof `X-Forwarded-For` and evade the auth rate limit → `TRUST_PROXY_HOPS`.
6. Unquoted `--filter ./packages/**` was expanded by the shell, so `test:unit`/`build` targeted the wrong
   packages → quoted.
7. Risk check for probability exits used a placeholder instead of the user's actual exit conditions → fixed;
   preview now reports a missing exit plan as a failing check.
8. Preview and simulator could diverge when a depth haircut ≠ 1 → shared parameter.
9. UI: overlapping EV figures and a broken mobile navigation bar → fixed after visual review.
10. Several tests were weaker than their names claimed (e.g. "commit before submit" checked after the fact) →
    rewritten to observe committed state from a separate connection at submission time.

## 7. Outstanding issues

- CI has never run on GitHub; branch protection is not configured (owner action).
- Email verification, MFA, distributed rate limiting, production mail transport.
- RLS (pending DEC-011). Paper engine still runs in-process (ADR-005 next step: worker + lease-claimed outbox).
- Resting orders (GTC/GTD), queue position, adverse selection and book evolution are not simulated; paper
  results are therefore optimistic relative to live execution and are labelled as simulated.
- No settlement/resolution flow; probability forecasts are not yet scored.
- Paper starting capital is fixed at registration (no reset flow).

## 8. Security implications

See [security.md](security.md). The application collects SYNODOS-account credentials and stores password hashes/sessions as described in ADR-012. It does not collect prediction-market venue usernames/passwords or venue trading authorization in the current MVP; live execution is absent by construction.

## 9. Infrastructure implications

None incurred. The code is ready for Vercel (web; `API_ORIGIN` at runtime) and Render (API; `TRUST_PROXY_HOPS`,
`DATABASE_SSL=verify-full`, Supavisor session pooler if Supabase is chosen). Migrations run as a release step.

## 10. Decisions requiring approval

See readiness §7: A-1 DEC-011 stack, A-2 identity approach, A-3 Sprint 0 scope pull-forward and backlog
re-baseline, A-4 PDF export, A-5 email verification gate, A-6 branch protection/secret manager, A-7 first data venue.

## 11. Recommended next milestone

1. Owner decisions A-1, A-3, A-6; enable CI and branch protection; open a reviewed PR.
2. Move paper execution to a Render worker with a lease-claimed outbox (ADR-005) and add settlement + forecast scoring.
3. Email verification; Resend adapter; staging environment on the approved stack with restore drill.
4. Research provider abstraction (SYN-18) with evidence registry and prompt-injection guardrails (SYN-21), keeping
   all financial arithmetic deterministic.
5. In parallel (non-engineering): DEC-009 jurisdictions and DEC-015 written data rights — the gate for any real market data.

## Backlog status (applied in Notion on 22 Nov 2026; log page "16 — Sprint 0 Implementation Log")

| Item | Proposed status |
| --- | --- |
| SYN-3 ADRs | Review (ADRs are Proposed) |
| SYN-5 canonical contracts, SYN-59 registry gate, SYN-68 data-rights enforcement | Review |
| SYN-6 repo/CI | In Progress (CI unrun; branch protection, secret manager, environments pending) |
| SYN-69 capability profiles | In Progress (cancel-race test not applicable until resting orders exist) |
| SYN-4, SYN-58 | In Progress (partial) |
| SYN-1, 2, 7, 67, 71 | Blocked (founder / counsel / venue) |
| Pulled forward: SYN-8, 9, 10, 25, 27, 28, 29, 51, 52, 56, 57 | In Progress (foundations delivered; full acceptance criteria not re-verified against Notion item pages) |
| SYN-54, SYN-55 (report UI, exports) | Left unchanged in Backlog: UI and JSON/CSV exist, PDF does not |

No item was marked Done; Done requires owner review and CI evidence.

---

# Post-Sprint 0 audit, fixes and staging preparation (22 Nov 2026, later session)

Full detail: [audit-2026-11-22.md](audit-2026-11-22.md), [test-report.md](test-report.md),
[staging-readiness.md](staging-readiness.md), [runbooks.md](runbooks.md),
[architecture-reconciliation.md](architecture-reconciliation.md), [next-sprint-plan.md](next-sprint-plan.md).

| Area | Status | Evidence |
| --- | --- | --- |
| 17 audit findings (D1–D17), incl. 5 High: tamper-hash bypass, owner-role runtime, silent NUMERIC rounding, stranded orders/reservations, direct-API XFF spoofing | Fixed, verified | regression tests per finding; mutation check re-run |
| Migration 0007 least privilege; runtime role `synodos_app`; deployed startup refuses over-privilege/drift | Verified locally + hosted CI | `db.test.ts`; staging boot drill |
| Hosted CI | Verified | first run 45029524843 (gitleaks false positives) → 45062966663 all green |
| Staging docs, runbooks, secrets inventory, backup/restore drill | Completed; provider steps not verified | runbooks markers [verified]/[provider] |
| TLS: production requires `verify-full`; pinned CA option; `db:migrate:deploy` without dev deps | Verified | tests + boot drill |
| Forecast scoring engine (SYN-24 item 1) | Implemented, unit-tested; not wired to storage | 11 tests |
| Notion DEC-016 (Observe/Paper signal-led MVP) reconciled | Recommendations only | architecture-reconciliation.md |

Final counts (local): domain 81, venues 11, API 76, E2E 7 — 175 passed, 0 failed, 0 skipped.
Nothing deployed, provisioned or purchased. No live path exists.

---

# WP3 — zero-spend staging preparation (22–23 Nov 2026)

See [ops/wp3-staging-preparation.md](ops/wp3-staging-preparation.md).

- **Migration 0009** revokes PUBLIC's default USAGE on schema `public`. It was found by the new lockdown script; the test schema now mirrors PostgreSQL defaults.
- **Trusted client-IP chain:** the web proxy asserts the end-user IP; the API trusts it only with the proxy secret; rate limits are per end user.
- **Executable lockdown verification scripts**, also run in CI.
- **Staging documents:** architecture decision (Render PostgreSQL recommended; DEC-011 awaits the founder), cost model, environment matrix, Supabase verification package, operations runbook, and a draft Render blueprint (not applied).
- **Read-only vendor inspection:** nothing provisioned on Render. Resend is on the Free plan with no domains, and its only API key belongs to FortaFlow and must not be reused.
- **Local test counts:** domain 104, venues 14, API 92, E2E 9 (219). The hosted CI result for the WP3 commit is recorded on its run.

---

# WP3 correction — zero-cost infrastructure and free-tier staging (23 Nov 2026)

**Founder constraint:** staging and the current phase cost exactly **$0**. The paid scenarios are withdrawn. See [ops/wp3-staging-preparation.md](ops/wp3-staging-preparation.md) §2 (Z1–Z9) and [ADR-014](adr/014-zero-cost-staging-topology.md).

- **Selected design (DEC-011 input):**
  - one Render Free service runs Next.js (public) and the API (loopback) via `scripts/staging/start-single-service.mjs`;
  - Neon Free PostgreSQL 16;
  - local-only staging and Supabase Free as fallbacks;
  - Cloudflare Pages/Workers rejected on evidence.
- **Neon emulation:**
  - `scripts/db/neon-emulation-test.sh`, a new CI step, runs with a non-superuser owner;
  - migrations, lockdown, 15/15 runtime refusals and the full integration suite pass;
  - console-style roles are rejected.
- **Honest email:**
  - `Mailer.deliverable` and `GET /auth/capabilities`;
  - deployed reset returns 503 `EMAIL_DELIVERY_UNAVAILABLE` with no token;
  - the UI shows that email is unavailable.
- **argon2id concurrency** is bounded to 2 per process, for the 512 MB instance.
- **Backups:**
  - encrypted backup/restore scripts (`pg_dump` → `age`);
  - the drill found the `apply_app_grants()` EXECUTE gap after a privilege-less restore, which is fixed by **migration 0010** and **check R7**.
- **Release and monitoring:**
  - procedural release control (branch-protection.md §5);
  - daily free health workflow (inert until `STAGING_BASE_URL` is set).
- **No change to the money, paper-only, report-before-submission or tenant-isolation code paths.** Nothing provisioned, deployed or purchased; no card added.

---

# Staging reassessment — Vercel + Supabase + GitHub (23 Nov 2026)

**Founder direction:** Vercel + Supabase + GitHub, $0, external testers, Render not required. See [ops/staging-architecture-decision.md](ops/staging-architecture-decision.md) and the revised [ADR-014](adr/014-zero-cost-staging-topology.md).

- **Baseline (verified):** PR #2 merged as `f11c3aa`; post-merge CI green. The reassessment branch was restarted from it.
- **Serverless API.** `serverless.ts` is a fetch handler with:
  - no `listen()`;
  - memoised init;
  - verify-only startup that fails closed with 503;
  - no timers.

  `server.ts` shares the startup and reconcile code (`runtime.ts`).
- **Single Vercel project.** The web `/api` route and `(app)` layout dispatch to the API in-process (`apiTransport.ts`), so no API URL exists. Supporting pieces:
  - `vercel.json` (validated by tests);
  - tracing includes (manifest verified locally);
  - E2E runs in embedded mode in CI.
- **Reconciliation:**
  - request-triggered sweep at the unchanged 30 s interval;
  - bearer-authenticated `/internal/reconcile` for Vercel Cron (daily), which passes the staging gate only with `CRON_SECRET`.
- **Rate limiting:**
  - **migration 0011** adds a shared, bounded PostgreSQL store, required for serverless;
  - the rate-limit lifecycle is proven against the installed Fastify sources;
  - argon2 permit-handoff race fixed (adversarial deterministic test); bounded queue → 503.
- **Supabase.**
  - `DATABASE_POOL_MODE=transaction` with a role-level `statement_timeout` (enforced at startup); migrations forced to session mode.
  - `provider-emulation-test.sh` covers both a Supabase shape and a Neon shape.
  - The full suite also runs through PgBouncer in transaction mode (CI).
- **Defects fixed:**
  - the pool had no `'error'` listener, so an idle-connection error crashed the process;
  - the runtime privilege check now reports missing schema access cleanly;
  - a latent E2E race in the settings test.
- **Testers:**
  - staging access gate (signed `__Host-` cookie, rate limited, prefetch-safe);
  - operator-assisted password recovery (`admin:reset-link`);
  - honest "no email" UI.
- **Backups:** restore requires the checksum and revokes the runtime role's CONNECT if the lockdown fails (drilled).
- **Not done:** nothing deployed, provisioned or purchased. Vercel and Supabase accounts were inspected read-only.
- **Blocked:**
  - **B1:** Vercel Hobby non-commercial terms;
  - **B2:** both Supabase free-project slots are used by FortaFlow Org;
  - **B3:** no free hosted email.

## Phase 2: hosting compliance and closed-beta readiness (23 Nov 2026)

Branch `ccr-96db0a47-351uhr`, restarted from `main` at `ffc99cf` (post-merge CI 45219185508 green).
Full report: [ops/phase2-hosting-compliance-assessment.md](ops/phase2-hosting-compliance-assessment.md).

- **Verified state:**
  - `main` is `ffc99cf`;
  - PRs #1–#3 are merged, with none open;
  - the repository is private;
  - `main` is unprotected (404 "Branch not protected"; rulesets `[]`).
- **Accounts (read-only):**
  - Supabase "FortaFlow Org" holds 2 active FortaFlow projects;
  - neither is unused (staging: 19 migrations, no users; the older project has 5 users and 6 Edge
    Functions);
  - the FortaFlow Vercel project uses both (Production/Preview, inferred);
  - no change made.
- **Experiments (local, no deploy):**
  - the real API bundle fails to start in workerd;
  - Fastify cannot start in Workers (`new Function` forbidden);
  - `pg` works over Workers sockets;
  - WASM argon2 is blocked (runtime compile);
  - **Node** CPU benchmarks on this host, not Workers CPU measurements (corrected in revision 2):
    argon2id native 13.1 ms / WASM 77.2 ms; PBKDF2 100k 15.6 ms / 600k 97.7 ms;
  - **Node** process CPU per request: paper entry 20.5 ms, login 22.8 ms;
  - OpenNext builds the web (1.26 MiB gzip), but returns 500 after the gate on its experimental Node
    middleware;
  - vinext builds, but the gate env was not applied in preview.
- **Code (`9805c04`):**
  - shared staging-gate attempt counter (`POST /internal/staging-gate/attempt`, PostgreSQL, fail closed);
  - `/api/internal/*` refused by the web proxy;
  - 6 API tests, 2 web unit tests and 1 E2E test (mutation-checked).
- **Gates:**
  - format, lint and typecheck: clean;
  - tests: domain 104, venues 14, API 128, scripts 21;
  - build: clean;
  - E2E: HTTP 20/20; embedded 9 passed, 1 skipped (by design).
- **Docs:**
  - assessment;
  - provider enquiry drafts (not submitted);
  - dated notes in the decision record, ADR-014, security, branch protection and readiness.
- **Not done:**
  - nothing deployed, created, paused, upgraded, submitted or sent;
  - no repository settings changed.
- **Open, for the founder:**
  - submit the enquiries;
  - choose a project to pause (if any);
  - confirm the GitHub plan;
  - decide DEC-011.

### Phase 2, revision 2: independent review of PR #4 (23 Nov 2026)

- **Embedded gate gap: root cause.**
  - Embedded mode has one environment, so `APP_ENV=staging` also enforces the API's deployed validation.
  - The earlier manual run was correctly refused (TLS disabled, `COOKIE_SECURE=false`, http origin).
  - **Fix:** a test fixture that meets staging requirements: a throwaway CA, PostgreSQL TLS `verify-full`,
    a local HTTPS edge, and two embedded instances. No validation was relaxed.
  - New suite `test:e2e:embedded-staging` (8 tests), added as a CI step. Mutation-checked.
- **Security fixes:**
  - **S12 (Medium):** one client can no longer drain the global gate budget.
  - **S11 (Low):** rate-limit slot collisions can only extend a window.
  - Both are mutation-checked, and neither needs a migration.
- **Operations:**
  - once-per-window alert log `staging_gate.global_limit_reached`;
  - operator reset `admin:staging-gate-reset` (runtime role, no HTTP route); revision 3 makes it
    staging-only and transactional, and corrects its attribution (system-recorded, operator-initiated).
- **Copy:** the staging-access page now describes invited testers, the non-password key, the separate
  SYNODOS account, and synthetic paper-only data.
- **Docs corrected:**
  - capacity: High ≈ 1.7 months to 500 MB (was "~5 months"); measurement clarified (1.34 MB over 28
    trades; 14 MB is the whole database);
  - GitHub Pro inference withdrawn;
  - Cloudflare evidence split into direct workerd results and Node benchmarks;
  - lockout trade-off and rate-limit store review documented.
- **Tests:** see the PR #4 description and the assessment §12.1 for exact counts.

### Phase 2, revision 3: second follow-up review of PR #4 (23 Nov 2026)

Findings from PR #4 comment 7116890776, all fixed on the PR branch:

- **S14 (Medium):** the operator CLI was not environment-scoped. It now checks for exactly
  `APP_ENV=staging` before config and before any pool exists; any other value exits 3 and nothing
  changes.
  - CLI spawn tests: 6 refusals, 0 connections; the real DB is unchanged.
  - Staging passes the guard, is validated, then connects.
  - The embedded E2E also checks a refusal.
- **S15 (Medium):** the reset and its audit event now run in one `withTransaction`. Real-PostgreSQL
  trigger failure injection showed that a failing counter update or a failing audit insert rolls back
  everything, and the call rejects.
- **S16 (Medium, availability):** the in-memory first layer now uses the same rule as the shared layer:
  an over-limit client does not count globally. The overflow bucket is bounded and fail-safe. One older
  unit assertion encoded the old behaviour and was updated deliberately.
- **S17 (Low):** attribution is now truthful.
  - Actor SYSTEM, no actor id.
  - Metadata: `initiatedVia`, `databaseRole` (shared runtime role) and
    `attribution: operator-initiated; not individually authenticated`.
  - A correlation id is printed for the ops log.
  - No migration.
- **Docs:** the Supabase restore window is 90 days (conservative) repository-wide. The 1-year
  statements are marked superseded/conflicting. Enquiry Q6 is kept.
- **Mutation checks:**
  - CLI guard: 6 tests fail;
  - transaction: 2 fail;
  - local drain: 3 fail;
  - S12 and S11 re-checked: 1 each.

## Signal-to-Paper MVP (Observe + Paper), PR #5 — 24 November 2026

**Delivery state:** PR [#5](https://github.com/Flux-web3/Synodos/pull/5) is open and unmerged at head
`d888846f27fd425b86f599c97aef8174d0f3d4b9`, stacked on open PR [#4](https://github.com/Flux-web3/Synodos/pull/4)
(head `4e931007a6fcd450a8331fd8abc50f5c11ab6205`). Hosted CI run
[45395168486](https://github.com/Flux-web3/Synodos/actions/runs/45395168486) passed on the exact PR #5
head. Nothing is deployed or provisioned. The feature set below is branch code, not a merged `main`
release.

**Implemented on synthetic fixtures; locally verified and CI-tested:**
- Observation quality/features; threshold semantics; EXACT / reviewed EQUIVALENT / RELATED / UNVERIFIED
  contract matching; immutable signal versions and state events.
- Per-listing, venue-isolated SignalVenueAction plans using only that venue's books, fees and rules.
- Rights-aware ingestion/publication, with current rights revalidated at display, alert and paper-entry
  time; unknown, malformed, conflicting, expired, revoked or missing-purpose policies fail closed.
- PostgreSQL migration 0012, outbox/jobs, signal registry, deduplicated opt-in in-app/browser notifications.
- Signal-linked paper entry with report-before-submit in Transaction A, system-attributed exits,
  synthetic resolution/settlement and forecast scoring/replay with a look-ahead guard.
- Signal feed/detail, venue comparison, watchlist, alerts and performance views; audited kill-switch CLI.

**Defects corrected with regression coverage:** job ordering; real-clock quote freshness; caller/database
clock mismatch; synthetic snapshot provenance; PR #4 tampered-MAC E2E flake; and R1, which had reused
generation-time rights as current authorization. Policy updates and consuming actions now synchronize;
historical signal provenance remains immutable.

**Latest verification on this head:** format/lint/typecheck/build pass; domain 149, venues 14, API 173,
scripts 24; database lockdown pass; runtime-negative 27/27; Supabase/Neon emulation and transaction
pooler tests pass; HTTP E2E 25/25, embedded 14/14, embedded-staging 8/8; rights regression tests and
mutation checks pass. Hosted CI run 45395168486 is green on `d888846`. Earlier run 45351595511 passed on
the superseded `ca37f96` head and is not current-head evidence.

**Still open:** licensed real-provider data and commercial rights (DEC-015/017); regulatory classification
of paid/actionable signals (SYN-87); hosting approval under DEC-011 and the $0 constraint; PWA
installability/offline and push/email (not current MVP scope); model calibration on real data; owner
acceptance of backlog items in Review. PR #5's fixed 60-second job lease has no heartbeat, per-claim
ownership token or graceful drain; see `docs/signal-to-paper-mvp.md` §5.2. No item is marked Done
by this implementation note.

**Important boundary:** commercial/regulatory correspondence has occurred, but no real provider API or
production data feed is connected, no data licence is signed, and no venue credentials are collected.
All test market data is synthetic; model outputs are experimental and uncalibrated.


## Build 3 — multi-market intelligence, scalable processing and installable PWA (24–25 Nov 2026)

**Chain:** PR #7 (`feat/multi-market-platform`) → PR #5 (`feat/signal-to-paper-mvp`) → PR #4. PR #6 is the owner's
separate docs-reconciliation PR, also stacked on #5. Nothing was
merged, deployed or purchased.

**Scope:** Observe + Paper only; SYNTHETIC data only.

**Detail:**
- [multi-market-platform.md](multi-market-platform.md);
- [ADR-016](adr/016-job-lease-protocol-and-fan-out.md);
- [ADR-017](adr/017-pwa-and-offline-policy.md);
- [pwa.md](pwa.md);
- [perf/README.md](perf/README.md).

### Batch 1 — R1 rights remediation (on PR #5, commit d888846, hosted CI green)
- Display, alerts and paper entry re-evaluate CURRENT source and venue policies under advisory locks.
- They fail closed on missing, malformed, expired, revoked or ambiguous policies.
- Generation-time policy versions and hashes are kept as provenance.
- 8 tests; mutation-checked.

### Batches 2–3 — backend (40ce041, 0ce8a2e)
- Migration 0013.
- Deterministic synthetic universe (profiles up to 10,000 propositions).
- Paged, resumable, versioned catalogue sync.
- Per-instrument and per-proposition fan-out with fairness, limiters and backpressure.
- Lease-token runtime with fenced writes, dead letters, operator CLI and dedicated worker.
- Batch ingestion.
- Keyset cursors and discovery filters.
- Alert quiet hours and suppression log.
- `signal-eval-v1` scoring.

Defects found by the new tests and fixed:
- DLQ retry wrote a runtime-unauthorised column;
- scoring used the DB wall clock;
- alert retries counted as rate-limited;
- `/signals?live=false` returned 500;
- `signals.expires_at` was never set;
- `venue_listings FOR UPDATE` was refused for the runtime role.

### Batches 4–6 — web (e75d8ef, 7265d21)
- Discover catalogue and proposition detail.
- Paged signals, watchlist and alerts.
- Version-aware deep links.
- Evaluation workspace.
- PWA: manifest, icons, static-only service worker, offline page, cache clearing on sign-in and
  sign-out, offline paper refusal.
- 16 new E2E journeys at phone, tablet and desktop sizes.

### Batch 7 — security revalidation (75ea0f7)
- Reports frozen from a signal now follow CURRENT rights for view and export.
- Data classes are never mixed in performance.

### Batch 8 — load harness, docs, PR #7
- `pnpm --filter @synodos/api load -- --profile small|medium|large|stress`, results under
  `docs/perf/`.

### Status (evidence labels)
| Item | Status |
| --- | --- |
| Backend workstreams A–D, G–I | Implemented and verified locally (API 200/200; mutations killed) |
| Web workstreams E–F | Implemented and verified locally (E2E HTTP 41/41, embedded 30/30, embedded-staging 8/8) |
| Load profiles small/medium/large | Measured locally (one container); stress optional |
| Hosted CI on the PR #7 head | Reported on PR #7 |
| Deployment / hosted staging | Not done (DEC-011 open; $0 constraint) |
| Real data, alert channels beyond in-app/browser | Blocked (DEC-015/017, DEC-012) |

## Build 4 — reliability, accessibility, product boundary and release readiness (25–26 Nov 2026)

**Branch:** `feat/build4-hardening`, stacked on PR #7 (`1dd873a`). Nothing is merged or deployed; the budget
is $0 (local PostgreSQL and existing CI). Details: [build4-hardening.md](build4-hardening.md).

| Workstream | Status | Evidence |
| --- | --- | --- |
| A — PWA boundary (DEC-016 unchanged; capability isolated behind `PWA_ENABLED`, default off; kill switch) | Implemented; tested and passed | staging-gate E2E; MA1 |
| B — hard per-queue fairness (defect: 11 running against a cap of 4) | Implemented; tested and passed | fairness.test.ts (10 multi-process scenarios); MB1–3; 0 violations in 7 stress runs |
| C — browser permission lifecycle and honest delivery states | Implemented; tested and passed | 13 API + 14 E2E; MC1–5, WC1–4 |
| D — accessibility (12 defects fixed) | Implemented; automated tests passed | accessibility.spec.ts (7); MD1–7. **Manual screen-reader matrix: not tested** |
| E — stress 2,500/5,000/10,000 with faults | Measured locally | 10,000 reached safely but beyond sustained capacity at this configuration. **Process crash on database loss found and fixed** (ME1–2) |
| F — PWA security regression | Tested and passed | pwa-security.spec.ts (6); MF1–3 |
| G — security/integrity regression | Tested and passed | no-live-path.test.ts; 28/28 risk-gate mutants (8 survived before); MG4–12 |
| H — docs and Notion | Updated | this log, ADR-016/017, design 01/07/08/09, perf, security, pwa, accessibility, alerts channel |


## Build 4 implementation-head CI and documentation-audit follow-up — 27 November 2026

The final Build 4 implementation head before the 27 November documentation-only reconciliation was `24643e95b66b9a288baa99c0cb90ee79dd937478`, based on PR #7 at `1dd873a200f43068a2942ba61058ee53bb9cc467`. Its exact-head hosted CI [45886931635](https://github.com/Flux-web3/Synodos/actions/runs/45886931635) passed all three required jobs: integration/lockdown/emulations/PgBouncer; E2E HTTP 70/70, embedded 57 plus one pre-existing skip, embedded-staging 8/8; and full-history secret scan. This is implementation-head evidence, not CI evidence for later documentation-only commits. PR #8 remains open and unmerged; its latest head/CI is maintained on the [PR page](https://github.com/Flux-web3/Synodos/pull/8).

The 27 November documentation audit corrected the Build 3 fairness/accessibility status description: the earlier Build 3 soft per-process cap is superseded by Build 4's shared database-enforced hard per-queue cap, while manual screen-reader testing remains outstanding. It also identified a browser-alert retry gap: `AlertNotifier` marks an alert locally seen before its server claim request succeeds, so a transient pre-commit request failure can suppress later attempts in that page session. Build 4 did not test or fix this case. The server's exclusive database claim remains the duplicate-prevention authority; an ambiguous committed claim must not be automatically reset. See `docs/alerts-browser-channel.md` and `docs/build4-hardening.md`.

## Build 5 — browser alert retry safety (27–29 Nov 2026)

**Branch:** `fix/browser-alert-retry-safety`, stacked on PR #8 (`24643e9`). Nothing is merged or deployed; $0.

| Item | Status | Evidence |
| --- | --- | --- |
| Missed browser alert after a transient claim failure | Reproduced, then fixed | E2E A and D failed on Build 4; all pass after the fix |
| No duplicate Notification API call (lost response, failed report, two tabs, overlapping checks) | Tested and passed | E2E B, C, E, G; 63/63 over 3 repeats; 42/42 on CI's headless shell |
| Page-load baseline and existing permission, expiry, opt-out, quiet-hours, rights and supersession behaviour | Tested and passed | E2E F and Build 4 tests 1–14; API alerts-browser 13 |
| Mutations | 12 valid mutants killed; 1 invalid (equivalent) mutant documented | [build4-hardening.md](build4-hardening.md) Build 5 section |

## Build 6 — close the paper loop (30 Nov 2026; race fixes and verification 22 Dec 2026)

**PR #11**, branch `feat/build6-close-paper-loop`, stacked on PR #9 (`4249714`). Nothing is merged or deployed; $0. Design:
[paper-loop.md](paper-loop.md). PR #10 is a separate draft that uses this branch as its base; it is not Build 6.

| Workstream | Status | Evidence |
| --- | --- | --- |
| Forecasts, durable execution, SYNTHETIC resolution, settlement, scoring (migrations 0015–0016) | Implemented; tested and passed | `paper-loop.test.ts` A–D; domain property tests |
| Race: a fill could commit after a resolution; a forecast could be recorded after its outcome | Defect found, fixed (`551c6b4`) | C2: five tests, all fail on the earlier code |
| Race: a correction overtaking a settlement in progress was lost | Defect found, fixed (`b8c7b59`) | C2: the test fails on the earlier code |
| Resolution head sorted by id as text: a correction could be ignored | Defect found, fixed (`a385435`) | C3: the test fails on the earlier code |
| Simultaneous first orders on a market were refused with 503 | Older defect (since the first API commit) found, fixed (`9eeac10`) | `trading.test.ts`: fails 6 of 6 runs on the earlier code, passes 6 of 6 after |
| A job out of deferrals counted as done: a settlement could be dropped, a minute's evaluations skipped | Older defect (Build 3) found, fixed (`456bbef`) | three tests, all fail on the earlier code |
| Mutation campaign | 52 of 52 mutants killed | below |
| Suspected 25 % pipeline slowdown | Did not reproduce on one machine | [perf/README.md](perf/README.md) |

**Four existing tests were rewritten** to the durable-execution contract (a failed recording leaves the order
AUTHORIZED and retried with a 202, not UNKNOWN with a 500):
1. `trading.test.ts`, recording failure after simulation: still asserts no false success, no fills and a held
   reservation; now also asserts no ledger rows and the queued retry.
2. `serverless.test.ts`, stranded order: the reconciler now expires it (report CANCELLED, previously FAILED); cash
   is still asserted untouched.
3. `audit-regressions.test.ts` D5, UNKNOWN orders: the API can no longer produce this state, so the test inserts it.
4. `audit-regressions.test.ts` D5, late recording: still refused; the response is now the persisted EXPIRED order.

**Mutation campaign** (`scripts/mutation/build6.py`, results in `scripts/mutation/build6-results.json`, commit
`456bbef`). A kill needs a test that ran and failed an assertion; sources are restored from a backup and checked by
SHA-256.
- The first run of 44 left **15 survivors**: untested guards, including settlement after a partial exit, the lease
  fence against a stale worker, and frozen-input checks. 7 more failed in ways the runner did not recognise as
  assertions.
- All 15 guards were already correct in the code. The C3 tests now cover them. The runner learned vitest's
  `.rejects` message form, and one test helper was changed to assert instead of throw.
- The second full run killed all 44: 0 survivors, 0 errors, 0 invalid. A test helper changed afterwards (`7dabe2b`);
  five mutants (A2, A3, F4, S2, S7) were rerun with it and killed.
- A 45th mutant (R6) covers the resolution-head fix. The full set was then run again on `9edc696`: 45 killed.
- Seven more (R7, U1, U2, J1–J4) cover the resolution history and the two later fixes. Full run on `456bbef`: 52 killed.
- An earlier list of 23 mutants was never committed and is lost; this set was written afresh.

**Verification** (local, 22 Dec 2026, all on commit `456bbef`; Node v22.24.0, PostgreSQL 16.16). The commands are those of
`.github/workflows/ci.yml`.

| Gate | Command | Result (exit code) |
| --- | --- | --- |
| Format, lint, typecheck | `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | 0, 0, 0 |
| Unit | `pnpm test:unit` | 0: domain 181, venues 14 |
| Script tests | `pnpm test:scripts` | 0: 26 |
| Migrations, empty database, twice | `pnpm db:migrate` × 2 | 0: 16 applied, then 0 |
| Lockdown; runtime-role negatives | `verify-lockdown.sql`; `verify-runtime-negative.sql` | 0: PASS; PASS, 72 probes |
| API integration | `pnpm test:integration` | 0: 287 |
| Supabase- and Neon-shaped emulation | `scripts/db/provider-emulation-test.sh` | 0, 0: 287 each |
| Transaction-mode pooler | `scripts/db/pooler-transaction-test.sh` | 0: 287 |
| Build; audit | `pnpm build`; `pnpm audit --audit-level high` | 0; 0 |
| Secret scan, full history | gitleaks v8.24.2 | 0: no leaks |
| E2E, HTTP | `pnpm test:e2e` | 0: 79 |
| E2E, embedded | `E2E_API_MODE=embedded pnpm test:e2e` | 0: 66, 1 skipped (it tests the separate API, which this mode lacks) |
| E2E, embedded staging | `pnpm --filter @synodos/web test:e2e:embedded-staging` | 0: 8 (9 since `4fee102`) |

Until `af6dc85`, only documentation, the mutation results, benchmark results and the read-only `scripts/db/paper-queue-health.sql` changed
after it.

**Packaging fix, `4fee102` (22 Dec 2026).** Vercel's own builder, run offline, showed that the function package lacked the API's
transitive dependencies: every API call would have answered 502 on a serverless host. `apps/web/next.config.ts` now includes them.
A new test starts the API from the packaged files alone; it fails on the earlier configuration (`Cannot find module 'avvio'`).
Rerun on `4fee102`, all passed: format, lint, typecheck, unit, scripts, migrations, lockdown, build, audit, secret scan, API
integration (287, and 287 through the pooler), E2E 79 / 66 + 1 skipped / 9. Not rerun: the two provider emulations and the mutation
campaign, because the API code did not change.

Checked once, at `624ae0a` (migrations unchanged since):
- **Upgrade 0014 → 0016** on a database filled by PR #9's own tests: 14 reports, and every order, ledger entry, fill
  and position unchanged by hash. A second run applied nothing. Lockdown and the 72 probes pass afterwards.
- **A migration that fails part-way** (0016 with an injected error) left nothing of itself behind; the real one then
  applied.
- **Rollback:** PR #9's build refuses to migrate the upgraded database ("Applied migration 0015… is missing"), as
  runbook §5 describes. Schema rollback is forward-only.

**Failures met on the way, and what was done:**
- `pnpm audit` failed on new `cross-spawn` advisories (one critical, two high; Windows only, reached only through
  ESLint). Fixed by a lockfile bump to 7.1.2. One low-severity advisory remains, below the gate.
- Both provider emulations first failed two of the new tests: the helper read a column that a non-superuser owner
  cannot see. The helper was changed; the product code was not.
- **The resolution-head defect was found by a benchmark, not by a test.** Its third event on one market crossed ids 9 →
  13 and was ignored. Every earlier gate had passed with the defect present, because no test's event ids gained a digit
  within one market's chain.
- **The two older defects were found by adding database latency to the benchmarks.** The 503 had been seen once before and
  not investigated. The server log then showed the cause: `markets` has two unique keys and the insert guarded one.
- **Two earlier recommendations were withdrawn** after the same runs: `paper:exec` = 4, and 2,500 propositions on any
  database.
- E2E failed in six ways. All were faults in the tests, and no guarantee was relaxed. For the last two, forcing the race
  reproduces the failure with the old test and passes with the new one:
  - *Date-dependent signal:* tests expected one fixed proposition to be triggered, but synthetic prices follow the
    clock. It fails the same way on PR #9. Tests now pick a signal that is triggered.
  - *Thin margin:* the mock book moves every minute, and risk controls correctly refused an entry whose price had
    moved. Tests now pick the widest margin.
  - *Interrupted service-worker update:* it hung in Playwright's worker routing (7 of 50 navigations with routing, 0 of
    300 without). Changed to run from the static offline page: 100 of 100 passed.
  - *Kill switch:* the test read the caches before their deletion had finished. It now waits.
  - *Superseded alert:* the signal was re-evaluated between inserting an alert and checking it, so skipping it was
    correct. The helper sends another only if the database shows a newer version.
  - *Who settled:* the API's own pipeline settled the market before the test's worker did. The test now checks that the
    job succeeded and settled once, not which process ran it.

**Not done:**
- **Hosted CI has not run.** GitHub refused to start the jobs for PR #11 (0 steps, no runner): "recent account payments
  have failed or your spending limit needs to be increased". The results above are local and do not replace it.
- Not merged. Owner review of the build and approval to merge are pending.
- The pipeline, scheduler and stress benchmarks ran at `5d27e18`, before the later fixes. Only the 2,500-proposition stress
  run was repeated, with latency added. Settlement itself was measured old against new
  ([perf/README.md](perf/README.md)).
- **Vercel:** the owner connected a project on 22 Dec 2026. Its first deployment, of `main`, failed on a project setting
  ([ops/staging-operations-runbook.md](ops/staging-operations-runbook.md) §2a). Nothing hosted works yet. Production is blocked:
  [ops/hosting-configuration.md](ops/hosting-configuration.md) §7.
- Nothing has been measured on a hosted database: none exists. Plan:
  [ops/hosted-queue-validation.md](ops/hosted-queue-validation.md).
- Merge and CI steps: [ops/build6-merge-runbook.md](ops/build6-merge-runbook.md).

**Closed for development, 22 Dec 2026, at `4d73491`:**
- Every local gate was rerun on that commit and passed, including both provider emulations and the 52 mutants.
- Real workers were killed with SIGKILL during execution: no duplicate or lost fill. With the default lease the affected
  orders expire unfilled; the documentation had implied that they are always executed ([paper-loop.md](paper-loop.md) §2).
- The owner accepted ADR-005 and the queue limits.
- Test matrix, decisions and release gates: [ops/build6-release-handover.md](ops/build6-release-handover.md).

## Next build — portfolio breakdown and history (22–23 Dec 2026, local branch, not released)

Specification and step status: [next-build-plan.md](next-build-plan.md) §9. Steps 1–7 are implemented.

### Steps 1–4 (`ced4962`)

- **Shared order book.** Several positions in one outcome were each valued against all of its bids: two positions of 10
  with bids for 10 counted $10 instead of $5. The combined quantity is now sold once and split by quantity. Exit fees are
  those of that one sale; separate exits can differ by fee rounding.
- **History.** One SQL definition of a report's figures serves the portfolio, history and export. The export used to stop
  at 1,000 rows, and the two history pages at 200 and 100, without saying so. An export that does not add up to its
  totals is now an error.
- **A slow query was found by the large tests.** With out-of-date statistics PostgreSQL read all ledger totals again for
  every report, so time grew with the square of the history. Reports, ledger and corrections are now grouped in one pass.
- **Deliberate faults:** 41 of 41 caught, 8 of them on shared liquidity. The snapshot fault for the export first failed by
  timeout, which proves nothing; it was replaced by a weaker isolation level, which fails on the figures.
- **Measured** in process on a local database with synthetic reports, median of 9 requests, statistics out of date. This
  is not a supported capacity:

| Reports | Portfolio with breakdown | History page of 50 | With two filters | Full export |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 79 ms | 21 ms | 54 ms | 144 ms (0.3 MB) |
| 2,500 | 189 ms | 46 ms | 156 ms | 239 ms (0.8 MB) |
| 10,008 | 649 ms | 146 ms | 538 ms | 1,009 ms (3.1 MB) |

- The export is built in memory. A host that limits response size would refuse a larger one, not shorten it.

### Steps 5–7 (from `488cdfe`)

- **Decisions.** Every decision opens with its stored checks, inputs and reason codes. The log is paged. What is shown
  follows the rights in force now, for venue prices and for signal content; a signal that cannot be found counts as not
  permitted.
- **Timeline.** Rows link to snapshot, evidence, estimate, intent, risk, decision, order, fill and settlement.
- **Export audit: two leaks fixed.** The timeline of the JSON export named the internal user id as actor of a manual
  exit. The note of an automated exit quoted the signal's target or stop after its rights were withdrawn. No password,
  session, token or account value was found in any export.
- **Report reads** used separate queries, so a settlement in between could mix two states. They now use one snapshot.
- **Snapshot v2:** exit buffer, momentum and volatility, the other outcome, and the limits the trade passed with the
  margin of each. The other outcome's book is read in parallel; a failure or delay leaves the field unavailable and never
  blocks the trade. The extra wait is at most 250 ms. No signal records volatility for scalps today, so that field is
  always "unavailable" with the reason.
- **Old reports.** Three v1 reports written by `ced4962` are test fixtures: they verify, open and export with the same hash.
- **Deliberate faults, steps 5–7:** 37, all caught in the end. One survived at first: momentum of a signal scalp stayed
  visible after its rights were withdrawn and no test noticed. The product code was right; the test was missing and is added.
- **Measured** like the table above, before (`ced4962`) and after (`488cdfe`), in one session. Not a supported capacity:

| | 1,000 before | 1,000 after | 2,500 before | 2,500 after |
| --- | ---: | ---: | ---: | ---: |
| Portfolio with breakdown | 91 ms | 94 ms | 196 ms | 214 ms |
| History page of 50 | 24 ms | 23 ms | 48 ms | 49 ms |
| Full export | 137 ms | 142 ms | 330 ms | 370 ms |
| One report | 3.5 ms | 6.9 ms | 3.3 ms | 4.7 ms |
| One decision | — | 2.9 ms | — | 2.3 ms |

A paper entry takes 30 ms before and after (median of 40). A stored snapshot grows from 5.0 to 6.0 kB on average.

| # | Evidence for the acceptance criteria |
| --- | --- |
| A1 | `portfolio-breakdown.test.ts:126`; 1,000 generated portfolios in `packages/domain/test/portfolio-breakdown.test.ts:565`; v1 and v2 reports together: `report-details.test.ts`, "v1 and v2 reports together reconcile" |
| A2 | The same tests, at version level; browser: `portfolio.spec.ts:78` |
| A3 | `packages/domain/test/portfolio-breakdown.test.ts:96`; browser: `portfolio.spec.ts:78` |
| A4 | `history.test.ts:320` |
| A5 | `portfolio-breakdown.test.ts:189`; browser: `portfolio.spec.ts:103` |
| A6 | `history.test.ts:376` |
| A7 | `history.test.ts:256` |
| A8 | `history.test.ts:558`, `:590`, `:602` |
| A9 | `portfolio-breakdown.test.ts:359`, `:390`; `report-details.test.ts`, "a settlement during the read" |
| A10 | `report-details.test.ts`, "decision details"; browser: `report-details.spec.ts:78`, `:106` |
| A11 | `report-details.test.ts`, "snapshot version 2"; `packages/domain/test/alternatives.test.ts`; browser: `report-details.spec.ts:154` |
| A12 | `report-details.test.ts`, "reports stored before version 2" and "is private"; `history.test.ts:642` |

These are local results. Outcomes are synthetic: they show that the accounting is right, not that any forecast is good.

## Scalp corrections after the product review (23 December 2026)

The owner accepted the portfolio breakdown and the Probability report. The Scalp report was sent back for two defects.

- **Stop already reached at entry.** All 15 tradable scalps in the review had `stop = bid`: v1 measured the stop from the
  ask, but the exit monitor watches the bid. Rule, reasons and entry checks:
  [signal-to-paper-mvp.md](signal-to-paper-mvp.md) §3.2. Strategy version `price-scalp-momentum-v2`; actions made by v1 fail the
  entry check and cannot be opened.
- **Exit text of another venue.** The words came from the signal's anchor venue. A position now gets the words of its own
  plan, and the exit note names its venue. A scalp report also lists every exit and settlement from the records: venue,
  reason, quantity, average price and planned level. Levels follow current data rights.
- **Reports stored earlier are not rewritten.** They keep the text they were frozen with.
- **Evidence.** The 15 original books are a fixture, captured from the code before the fix:
  `packages/domain/test/protective-stop.test.ts`. End to end with the same clock: `apps/api/test/scalp-exits.test.ts`. There
  12 of the 15 can be entered; the other three signals had already turned and are refused as before.
- **Left open then, fixed next:** the Probability signal stop (see the next section).

## Probability stop correction (23 December 2026)

- **Defect.** v1 set the stop to `max(1 tick, average entry − 0.10)`. For entries under 0.11 that raised the stop to 0.01:
  a different risk than planned, and with a bid of 0.01 a stop already reached. Reproduced on the unchanged code: 3 of 102
  tradable plans had a raised stop, and one of them (bid 0.01, ask 0.05) had stop = bid.
- **Second gap, same path.** The stop was not compared with the book the entry filled on. Of 140 plans, 5 had reached their
  stop 15 minutes later. About a third could be entered at a price from which the fall to the stop was 0.11 or more.
- **Rule and entry checks:** [signal-to-paper-mvp.md](signal-to-paper-mvp.md) §3.1. Strategy version `probability-value-v2`.
  The other 99 of the 102 plans kept exactly the same stop.
- **Shared buyers.** The depth check at entry (scalps too) now counts what the portfolio already holds or has ordered in
  the outcome, and is repeated under the portfolio lock.
- **Manual and signal scalps** keep their different distances (1 and 2 ticks); reason in §3.2.
- **Stored reports are not rewritten.** Reports of v1 stay readable and keep their hash.
- **Consequence.** The stop is frozen in the plan, and a plan is only replaced when the signal changes. After the first
  minute about a quarter to a third of the entries are refused because the price has risen by a tick or more.
- **Evidence.** `packages/domain/test/probability-stop.test.ts`, `apps/api/test/probability-stops.test.ts`. 19 deliberate
  faults in the stop, entry, monitor, valuation and data-rights code were all caught. 11 reports written by `e0a1716`, 7 of
  them Probability v1 trades, were opened by the new code on the same database: same content, hash check and page text.
- **Tests that had to change.** `rights-current.test.ts` and three browser tests entered a plan after its price had risen;
  the refusal is right. They now enter while the price is still the plan's. No check was loosened.
- **Known limit then, fixed next (see the next section):** the paper simulator fills every order on the whole snapshot. Two positions sold on the same
  snapshot can both be filled by the same bids, so realized exits can be too good when the bids are thin. Tried: two
  positions of 10, bids for 10 in total; both exits filled 10, while the valuation gave each 5 and marked it partial. The portfolio
  valuation does not do this: it sells all positions of an outcome once. Correcting the simulator is a change of the fill
  model (`paper-book-walk-v1`) and is open for the owner.

## 23 December 2026: one bid is sold to once (fill model v2, local)

- **Defect.** Every simulated exit walked the whole order book. On the code before this change, two exits of 10 on bids for 10
  sold 20, within one portfolio and between two. In the running application, `e01b16a` sold 272 contracts to a bid for 136.
- **Fix.** Exits get their part of the bids when they are authorized, under a lock per snapshot, and are filled with that part
  only. Rule, algorithm, release and limits: [ADR-007](adr/007-paper-fill-model.md). Tables and guards: [database](database.md)
  (migration 0017, renamed to 0027 later that day). The portfolio valuation leaves out the bids that exits already used.
- **Paths.** Manual, stop, target, time, invalidation and risk exits all use `PaperTradingService.exit` and the same job.
  Settlement needs no buyers.
- **Crash and retry.** A repeated request returns the first result. A repeated job, a killed worker or a cut connection sells
  nothing twice. An exit that expires, fails or rolls back frees its bids with the status change, once.
- **Unchanged.** Stop rules, the 0.10 loss limit, scalp distances, fees, limits and price order.
- **Old records.** 13 reports and 17 v1 fills written by `e01b16a`, with Probability, Scalp, settled, corrected and void
  trades: all rows were identical after the migration, all hashes verified, and report content and P&L were the same. Only the
  current estimate of two open positions had moved with the market.
- **Evidence.** `packages/domain/test/shared-bids.test.ts`, now `shared-book.test.ts` (three properties on 2,000 generated books each),
  `apps/api/test/shared-buyers.test.ts`, `apps/api/test/probability-stops.test.ts` ("several stops reached on the same bids").
  33 deliberate faults: the first run caught 31 of 32. Removing the lock survived, because exits of one market also meet
  at its row. Two tests of the locks were added; with them that fault and one new fault (no lock in the database guard) are caught.
- **Local checks:** format, lint, type check and build pass; 318 unit, 417 API, 26 script and 88 browser tests pass, none skipped;
  `verify-lockdown.sql` and `verify-runtime-negative.sql` pass. Hosted CI has not run (GitHub billing).
- **Open, not changed:**
  - Entries on one snapshot can still be filled by the same *sellers*. The same defect exists on the buying side. Fixed next, see below.
  - The capability profile of the mock venue still names `paper-book-walk-v1` in its source reference; it is a frozen version.
  - Users share buyers within a snapshot (see ADR-007). The owner confirmed this scope afterwards, for buying and selling.

## 23 December 2026: one offer is bought from once (fill model v3, local)

Owner decision: all paper portfolios of all users share finite market liquidity, for buying and for selling.

- **Defect**, reproduced on the unchanged `410089f`:

| Entries | Offered | Bought before |
| --- | ---: | ---: |
| manual, one user, two entries | 10 | 20 |
| manual, 12 users at once | 55 | 120 |
| queued and executed by workers, NO outcome, 6 users | 15 | 60 |
| Probability signal, two users | 10 | 20 |
| Scalp signal, two users | 10 | 20 |

- **Fix.** Entries are evaluated on the offers that are left and get their part in the transaction that authorizes them, under a lock per
  snapshot. If the offers changed since the evaluation, the entry is evaluated again under the lock. Rule, algorithm, fairness and
  comparability: [ADR-007](adr/007-paper-fill-model.md). Tables and guards: [database](database.md) (migration 0028).
- **Paths.** Manual, Probability and Scalp entries all use `PaperTradingService.enter`. Immediate execution, workers, repeated jobs and
  recovery all use `executeQueued`. Nothing else creates an order or a fill. The preview shows the same figures and stores nothing.
- **Deadlock found by the new tests and fixed.** An entry locked its portfolio row with `FOR UPDATE`. A refusal of the same user in the same
  market held the market row and had to refer to that portfolio: each waited for the other, and one request failed with 503. The lock is
  now `FOR NO KEY UPDATE`, which still puts entries of a portfolio in order. No money was at risk; the failed request left nothing behind.
- **Unchanged.** Signals, stop rules, the 0.10 loss limit, scalp distances, fees, limits, price order and the minimum fill ratio.

**Both sides of the lifecycle compared**

| Step | Entry | Exit | Same? |
| --- | --- | --- | --- |
| Reservation | cash, per portfolio | contracts: the report is CLOSING, one exit at a time | different asset, same effect |
| Allocation | in Transaction A, lock `asks:` | in Transaction A, lock `bids:` | yes, one function |
| Decision on what is left | evaluated again under the lock; can be refused | risk does not depend on price; an exit without buyers is CANCELLED | by design: leaving is never refused for price |
| Database guard | depth, market, outcome, status **and limit price** | the same without the limit price | the entry guard is stricter; the exit limit is enforced in the application |
| Execution | own allocation only | own allocation only | yes |
| Partial, unfilled | CANCELLED with quantity and reason | the same; the position stays open | yes |
| Expiry, failure | cash and offers free with the status | report open again and bids free with the status | yes |
| Rollback | nothing remains | nothing remains | yes |
| Repeated request | first result, also when simultaneous | first result; **409 when simultaneous** | one order in both; the answer differs |
| Repeated job, crash, recovery | no-op, or executed once | the same | yes, same code |
| Orders of the version before | EXPIRED `NO_ASKS_ALLOCATED` | EXPIRED `NO_BIDS_ALLOCATED` | yes |

- **Tests.** `apps/api/test/shared-sellers.test.ts` (41), `packages/domain/test/shared-book.test.ts` (every case for both sides, 2,000 generated
  books per property), and one test each in the Probability and Scalp files. At the end, over everything the file recorded: no offer
  bought beyond its size, every purchase equal to its allocation, and the cash, contracts and cost of more than 60 portfolio pages equal to the liquidity
  they consumed.
- **Existing tests that changed.** `trading.test.ts`: the FOK entry now comes before the entry that empties the book.
  `probability-stops.test.ts`: the second of two simultaneous entries is refused by the full evaluation, with another reason code; a second
  case keeps the old path covered. No check was loosened.
- **Deliberate faults:** 40, all caught in the end. One survived at first: entries using the lock of the exits. That is safe but makes
  entries wait for exits; a test was added.
- **Old records.** Databases written by `410089f` (v2) and `e01b16a` (v1), 22 reports and 50 fills each, with exits, settlements, a
  correction, a void and five books on which 80 contracts had been bought from 25: after the upgrade every row was identical, all hashes
  verified, and reports and portfolios read the same. Ledger, positions and fees reconcile. The unfinished entries expired and released
  their cash.
- **Migrations.** State of all branches, plan and tests of both merge orders: [next-build-plan](next-build-plan.md) section 7. The number 0017 is
  used here and in PR #10. Renamed to 0027 the same day; see the next section.
- **Local checks:** format, lint, type check and build pass; 330 unit, 463 API, 26 script and 88 browser tests pass, none skipped;
  `verify-lockdown.sql` and `verify-runtime-negative.sql` (78 probes) pass. Hosted CI has not run (GitHub billing).

## 23 December 2026 — migration 0017 renamed to 0027

The owner approved the rename. `0017_shared_exit_bids.sql` is now `0027_shared_exit_bids.sql`, byte for byte the same; 0028 is unchanged. Only references
changed: comments in `sharedBook.ts` and the two security scripts, and the documents. No application code or SQL statement changed.

Checked: new installation, upgrade of a database written by PR #11's application at 0016, and both merge orders with PR #10, on empty and on
filled databases. Results, and what remains for PR #10 (0029, 0030): [next-build-plan](next-build-plan.md) section 7.

## 23 December 2026: paper execution integrity and release integration (local)

Rules: [ADR-007](adr/007-paper-fill-model.md), last amendment. Migrations: [next-build-plan](next-build-plan.md) section 7 and
[database](database.md), "Migration numbers". PR #10: [review](ops/pr10-migration-review.md), section 7.

**Changed**
- **Repeated requests.** Entries and exits return their first result in every case, also when both arrive at once. Before, simultaneous exits
  got a 409, and a repetition could fail because the book was stale or the venue down by then.
- **Database limits.** Exits are held to their limit price like entries. New on both sides: never more than the order's quantity, one snapshot
  per order, and a simulator version on every order that its fills must match (0031).
- **Results by simulator version** in the portfolio, history, exports, reports and performance page, with a notice wherever versions mix.
- **Permissions.** 0030 here and 0029 on `fix/pr10-migrations` are the same complete list. A test compares every relation with its intended access.
- **PR #10** is repaired on the local branch `fix/pr10-migrations`. PR #10 itself was not touched.
- **Screens.** Net P&L comes first and a market names its venue; text that came from a signal says so; no page scrolls sideways at 390 or 320 px.
  The last one was the dashboard at 320 px, found by opening every kind of page (180 views).

**Old results.** 21 reports and 22 fills written by PR #11's application, and four databases written at migration 0028, are unchanged in every
merge order, with the same hashes. Totals still contain old trades; the notice says why they are not comparable.

**Defects in tests, corrected**
- The test with dying workers never killed one: it looked for a job status that does not exist.
- The generated entry books needed more than three expiring rounds, and how many there were depended on who won a race. One run got exactly three
  and failed. Expiry is now drawn before the race. The requirement is unchanged.
- A browser test expected a refusal for size, but the browser tests share one order book: when others had bought from it, the refusal came from
  depth. It now asks for more than any book holds. Another one matched the new explanation in the timeline as well as the event.
- No test showed what happens without any lock, because the market row orders the requests as well. A race on a stored book was added.

- The two release scripts for access find append-only tables on their own since this batch. That first made both report false failures
  (a column of `portfolios` that is meant to be updatable, and identity columns), noticed only in the final check. The API suite now runs both.

**Deliberate faults**
- This branch: 31, of which 30 caught. The other removes the first of three checks for a repeated request. This page said that nothing changes
  for the user then. **That was wrong**: see the next section.
- `fix/pr10-migrations`: 6, all caught. One survived at first (no lock when an event is written); its test was made stricter.

**Measured** in process, synthetic, median of 9, two fills per report. Not a supported capacity. The time still grows in proportion to the reports:

| Reports | Portfolio, before → after | History page | Export |
| ---: | ---: | ---: | ---: |
| 1,000 | 101 → 108 ms | 26 → 38 ms | 173 → 190 ms |
| 2,500 | 205 → 232 ms | 49 → 68 ms | 539 → 627 ms |

**Local checks:** format, lint, type check and build; 340 unit, 495 API, 26 script and 90 browser tests, none skipped; lockdown and runtime-role
scripts (189 probes here, 242 on the merged schema). **Hosted CI has not run** (GitHub billing), so none of this is a CI result.

**Open**
- PR #11 is not on `main`. PR #10 stays broken until `fix/pr10-migrations` is applied to it.
- Merging leaves two trivial text conflicts (test database list, benchmark file).
- A refused request is not bound to its key (ADR-007).
- Cosmetic: long actor names in a report's timeline break inside a word (corrected in the next section). The mock venue's capability profile still names
  `paper-book-walk-v1` as its source reference; it is a frozen version.

## 23 December 2026: release candidate, hardening and certification (local)

No change to prices, fees, risk rules, stops, limits or recorded data. The one change to the product is how a name wraps. How to release:
[release candidate](ops/release-candidate.md). The commit of each result is in the evidence manifest delivered with the patches.

**The deliberate fault that survived was a gap in the tests, not a redundant check.** A repeated request is looked up three times: first of all,
again under the lock, and after a failure. The tests compared only the answers. Without the first check the answer is the same, but every
repetition asks the venue again, waits for it and takes locks. The test now counts venue requests, new rows and locks.

Trying each check alone, and older faults again on today's code, found four more gaps. The code was right in each case; no test would have noticed
a mistake:

| Fault | Without the check | New test |
| --- | --- | --- |
| Entry not looked up under the lock | the repetition runs into the unique key and writes a false alarm (`trade.report_persistence_failed`) | answered without a failure on the way |
| Exit not looked up under the lock | same answer, but only if one more look at the database works | the same, with that look made to fail |
| Database: exit allocation for a finished order, or of another outcome | accepted. The new rule on quantity refused the old test's case first and hid it | side, status, market and outcome, one by one, on both sides |
| Decision page: the net-edge check stays readable without the right to show the venue's prices | one figure that follows from the price is shown | exactly the seven checks that quote a price are withheld |

**Faults now: 254 on this branch and 6 on `fix/pr10-migrations`, all caught.** Besides those of the last change they are the lists of all earlier
ones, moved to the code that is live today:

| List | Faults |
| --- | ---: |
| Build 6 (`scripts/mutation/build6.py`). Its lock-order fault no longer matched the code, which stopped the whole list; corrected | 52 |
| Portfolio, history, reports and decisions | 80 |
| Shared bids and offers | 39 |
| Stops, Scalp | 29 |
| Execution integrity (the section above says 31; the list has 30) | 30 |
| Repeated requests and allocation guards, one check at a time (new) | 22 |
| Page layout (new) | 2 |

Where an old list had the same fault twice, or a later list has it, it counts once. No fault is accepted as equivalent.

**Hosted CI would have failed.** It also runs the API suite as a database owner without superuser rights, as Neon and Supabase give it, and on a
server without TLS. The local runs since the portfolio work always used a superuser and TLS, which hid mistakes in the tests, not in the product:

- Fixtures that write a record of an older version switched the guards off with a setting only a superuser has (10 tests in 4 files). They now switch
  off the triggers of one table, in one transaction, as its owner may; foreign keys stay on.
- The test of the access script counted its warning "no TLS" as a failure, here and on `fix/pr10-migrations`.
- With both branches together the API suite uses 17 databases at once. The pooler test kept idle connections to all of them, 97 in all, and the server
  allows 100: two tests got none. The pooler now closes idle ones after 5 seconds (21 at most).

Both provider emulations and the pooler run now belong to the checks below.

**Four unreliable browser tests.** Each failed once here, and the product was right each time:

- The alert tests waited 300 ms for the page's first look at the alerts. On a busy machine the new alert then counts as an old one and is, correctly,
  not announced. They now wait for the look itself, and also pass when it is delayed by a second.
- Two trade journeys used the best offer as limit. The synthetic price changes every minute; if it rose before the preview, the entry was, correctly,
  refused. They now set a limit above it.
- The access page test found two alerts when Next.js had already added its own empty one. It now looks for the text.
- Tests that need an open probability signal waited 45 seconds. All these signals end together at 00:00, 06:00, 12:00 and 18:00 UTC, so around those
  times they now wait for the next ones.

PR #11 still has the old versions; CI repeats a failed browser test once.

**Old data.** The five databases behind the "579 fills and 429 reports" of the section above were deleted during clean-up, so those rows cannot be
examined again. They were made again by running the complete test suites of the old commits (`4d73491`, `e766969`) and, with 23 databases that already
existed, extended to 35 with 11,594 fills and 11,521 reports:
- 11,507 report hashes verify. The other 14 were altered by a test on purpose, two in each main test database (a rewritten summary, an added field).
  Each verifies again once exactly that change is undone. None is unexplained.
- Every row of every earlier table is unchanged in every path: orders, fills, settlements, cash, fees, reports. Accounts add up, except for one
  position whose fees a test raised by 1 on purpose. The application refuses to show that portfolio, as it should.
- Counter-tests: an altered report, a fee changed by 0.0000000001 and a migration that touches one fill each make the check fail.

**Simulator versions.** For every user of these databases who can sign in, the version shown in reports, history, export, breakdowns and performance
page equals that of the raw fills, before and after a new trade. Wherever versions mix, or only an older one is present, the notice appears.

**Versions of the processes.** Older API and worker processes left running during the migration answer 503 and record nothing
([database](database.md), "Migration numbers").

**Time of the history page.** 46 → 68 ms at 2,500 reports is real and repeatable, and grows with the number of reports. It is the lookup of the
simulator version in the fills. Kept: [performance notes](perf/README.md).

**Local checks:** format, lint, type check and build on each branch and on the merged code. Both merge orders give the same files.

| Tests | This branch | `fix/pr10-migrations` | Merged code |
| --- | ---: | ---: | ---: |
| Unit | 340 | 195 | 340 |
| API | 502 | 331 | 565 |
| Scripts | 26 | 26 | 26 |
| API, Neon- and Supabase-like owner | 502 each | 331 each | 565 each |
| API, through a transaction pooler | | | 565 |
| Browser | 91 | 79 (with PR #11's tests) | 91 |

None is skipped. The browser tests of the merged code also ran with the API inside the web server (78, and 1 that does not apply there) and in the
staging configuration (9). `fix/pr10-migrations` still has older browser tests that depend on the time of day:
[review](ops/pr10-migration-review.md) section 7. **Hosted CI has not run** (GitHub billing), so none of this is a CI result.

## 23 December 2026: final audit of the release candidate (local, documentation only)

No code changed; the commits stay `29523c7`, `07ee3ab` and `1acb029`. Results: [release candidate](ops/release-candidate.md) sections 6 to 8 and
[evidence manifest](ops/release-evidence.md).

- The first archive could not be used without GitHub. A complete one exists, and exports of the 35 test databases.
- The rows of the five deleted databases cannot be recovered. The two different sets of counts are explained report by report.
- Gitleaks 8.24.2 ran on the full history and found nothing. The section above was written before that.
- Correction to "254 and 6, all caught": 259 are caught by a test. The other, 0025 as pushed, stops the migration before a test can start.
- New gap, in PR #10: no test notices if the job for fundamental events is no longer wired in. It is wired in, and works.

## 24 December 2026: tests for PR #10 completed (local)

Three commits on `fix/pr10-migrations`, now `8ff1445`; new merged candidate `f7c733e`, the same files in both orders, the same 31 migrations. PR #11 and
the portfolio branch are unchanged. Details: [evidence manifest](ops/release-evidence.md) section 4.

- 24 API tests and 11 browser tests for the job `INGEST_FUNDAMENTAL_EVENTS`, `POST /fundamental/event-studies` and `/fundamentals`. The two wiring faults
  that nothing noticed are caught on the branch and on the candidate, with 56 further faults on each.
- The tests found six defects in PR #10; they are corrected there. The most important: an unreadable answer of an official source counted as "no news".
- API tests: 355 on the branch, 589 on the candidate. Browser tests: 90 and 102. Hosted CI has still not run.

## 24 December 2026: official sources, event studies and `/discover` (local)

Eight commits on `fix/pr10-migrations`, now `3a630d3`; new merged candidate `409a286`, the same files in both orders, the same 31 migrations. PR #11 and the
portfolio branch are unchanged. Details: [evidence manifest](ops/release-evidence.md) section 5.

- A source that is down for longer than about 75 seconds is scanned again by itself, with pauses that grow to an hour. It stays one job, and it is visible.
- An entry of a feed that cannot be read is named in a warning and no longer stops or silently leaves the scan.
- Event studies calculate with decimals (`event-study-v3`); the API answer has the exact values in addition.
- `/discover` no longer shows a failed request as an empty result.
- API tests: 408 on the branch, 642 on the candidate. Browser tests: 103 and 115. 122 deliberate faults on each are caught. Hosted CI has still not run.
- Old data was not migrated again; that result is from 23 December.

## 24 December 2026: states of all lists, forecast scores, refused entries (local)

Four commits on `fix/pr10-migrations`, now `0adf246`; new merged candidate `ec7758d`, the same files in both orders, the same 31 migrations. PR #11 and the
portfolio branch are unchanged. Details: [evidence manifest](ops/release-evidence.md) section 8.

- `/signals`, `/watchlist` and alerts no longer call a failed request empty. All paged lists follow one written rule for old, partial and late answers.
- Forecast research is scored with decimals. A model without any skill no longer passes the review gate through a rounding error. The method and stored runs are unchanged.
- An entry of an official source that the database refuses costs only itself; a database in trouble still fails the scan.
- API tests: 448 on the branch, 682 on the candidate. Browser tests: 132 and 144. 173 deliberate faults on each are caught, the 122 earlier ones among them. Hosted CI has still not run.
- Old data was not migrated again; that result is from 23 December.

## 24 December 2026: final review of the release candidate (local, documentation only)

No product code changed; the commits stay `4d73491`, `29523c7`, `0adf246`, `ec7758d` and `8156b02`. [Findings](ops/owner-review.md), [evidence](ops/release-evidence.md),
[hosted gates](ops/hosted-release-gates.md).

- Two defects in market resolution and a missing closing time in PR #11; an open question about corrected official events in PR #10. None changes money or stored results.
- The first CI job probably exceeds its limit of 20 minutes on the merged code. Not corrected: needs approval.
- Vercel still builds every push; the Ignored Build Step is not in effect. Hosted CI has still not run (billing).
- A second session has pushed a redesign on top of PR #11, `claude/keen-cerf-d2a1lv`. It is not in the candidate and conflicts with it.
- First runs on the portfolio branch: pooler, API inside the web server, staging configuration.

## 24 December 2026: correction of the review's findings (local)

New commits: `3bc9ea8` on top of PR #11, `e9217ca` on the portfolio branch, `15c2eca` on `fix/pr10-migrations`; new merged candidate `c677e27`, the same files in both
orders, the same 31 migrations. Nothing was pushed. Details: [evidence manifest](ops/release-evidence.md) sections 9 and 10.

- Trades settled by a market resolution have a closing time in the report, the API and the CSV.
- A market without a usable answer no longer stops the resolution of the others, and older unresolved markets no longer hold back newer ones.
- A correction by an official source is a new version of the same event. Studies, attributions and everything else keep the version they were made with. Corrected
  outcomes still need a policy.
- The first CI job may take 40 minutes, not 20. Hosted CI has still not run (billing).
- API tests: 300 on PR #11, 502 on the portfolio branch, 469 on `fix/pr10-migrations`, 716 on the candidate. Old data was not migrated again.
- Three tests fail now and then because of the test itself, not the product (manifest section 11). Not corrected: needs approval.

## 27 December 2026: three tests and the rule for outages (local)

New commits: `2e71f04` and `490b73a` on top of PR #11, `8e0cbe3` on the portfolio branch; `fix/pr10-migrations` is unchanged. New merged candidate `bc8a01e`, the same files in both orders, the
same 31 migrations. Nothing was pushed. Details: [evidence manifest](ops/release-evidence.md) sections 10 to 12.

- Three tests no longer depend on chance. Nothing they check was removed.
- The resolver of markets no longer counts silent markets to recognise an outage. It asks the source for a market that does not exist; only a source that does not answer that either is down.
- API tests: 309 on PR #11, 502 on the portfolio branch, 725 on the candidate. Hosted CI has still not run (billing). Old data was not migrated again.

## 30 December 2026: readiness audit (local)

New commit `f729663` on `fix/pr11-resolution`; the portfolio branch and `fix/pr10-migrations` are unchanged. New merged candidate `ae4df35`, the same files in both orders, the same 31 migrations. Nothing was
pushed. [Release readiness](ops/release-readiness.md), [evidence](ops/release-evidence.md) section 13.

- The rule of 27 December for outages of the market source did not work with the application's own source: an outage ended as a successful run. The entry above about it is wrong. Now a market that the
  same venue has already resolved must be answered again. Never seen with a real source; there is none.
- API tests: 326 on PR #11, 502 on the portfolio branch, 469 on `fix/pr10-migrations`, 742 on the candidate. Hosted CI has still not run (billing); Vercel still builds every push. Old data was not migrated again.

## Kill switch correction (30 Dec 2026)

**Defect found in review:** the switch refused only signal entries, not manual ones. It closed a signal position only if
its signal was still live and so became CANCELLED; the position of a signal that had already expired stayed open.

**Changed:**
- Every paper entry checks the switch inside the authorization transaction, and again inside the fill transaction, under a
  lock that an activation takes exclusively (`apps/api/src/intel/controls.ts`).
- The exit monitor closes every signal position open at an activation, also after a release.
- Reason, time, affected positions and outcomes are recorded as audit events ([runbooks.md](runbooks.md) §9a).
- Manual positions stay open, by decision. No migration.

**Not solved by this:** a position cannot close without a bid. Detecting a real source's outage, stops and exits during one,
and a listing that changes back to an earlier version remain open release risks.

**Verification.** At the time of the commit `335afcf` its PostgreSQL tests had not been run. They ran later the same day on a
separate, empty server: 357 of 359 API tests passed; the two failures were a wrong expectation in the new test (a queued
signal entry answers 201, not 202), corrected in `a9b25e7`. `b5ee0b0` adds tests with transactions that really overlap:
367 of 367 pass directly, through a transaction pooler and on the emulated Neon and Supabase setups; 12 of 12 deliberately
removed safeguards were noticed. Local results, not hosted CI.

## Older settlement path, display rights, explicit test databases (31 Dec 2026, local)

Three defects known from the review of 30 December, corrected without a migration:

- **Settlement by proposition** (`apps/api/src/intel/settlement.ts`) read the position before it had the report lock, so a
  partial exit in that moment would have been paid again. It is now read after the lock.
- **A missing payout** was taken as 1, in both settlement paths. It is now refused (`apps/api/src/trading/payout.ts`).
- **One proposition that failed** stopped all later ones. Now the others are settled, the failed one stays unchanged, and the
  job fails, so it is retried and, if it never succeeds, visible as a dead job.
- **The observed value** on the proposition page ignored the current display rights of its source. Without them it is
  withheld; the outcome stays.
- **Tests, load scripts and the mutation campaign** used `localhost:5432` when no database was named and drop databases there.
  They now stop unless one is named ([environment.md](environment.md)).

Tests: `apps/api/test/settlement-path.test.ts`, `apps/api/test/rights-current.test.ts`; all three new tests fail on the code before.

## Owner handover (31 Dec 2026, local)

- The kill switch and the corrections above are merged into the portfolio branch and into the candidate
  `b328fe427f634c643a7e2672e2f51eac8b36a950`. Both merge orders give the same files. This was the first complete test run of kill switch and portfolio together:
  11 tests failed because of their set-ups (one shared order book for all buyers; missing fields in scripted answers). The set-ups are corrected, the
  expected outcomes are unchanged.
- The watchlist button says when a change was not saved.
- **Hosted CI runs again**, since the repository is public. The first real run, on the old commit of PR #11, failed while installing PgBouncer: outdated
  package index. Corrected, together with a new advisory in `js-yaml` that would have failed the next step.
- Rate-limit tests used random addresses and kept the counters of earlier tests. Once, an attempt was refused too early (4 of 5): two addresses shared a
  counter, as designed. The tests now start from empty counters. No assertion changed.
- Documents: [HANDOVER.md](../HANDOVER.md), [NEXT-CLAUDE-SESSION.md](../NEXT-CLAUDE-SESSION.md), [docs/handover](handover/project-audit.md).

## UI/UX redesign (23 Dec 2026)

Every screen rebuilt on one token set with light and dark themes, a new information architecture and a new **Analyse**
flow. No API, database or business-rule change. Research, decisions, status and QA evidence:
[design/redesign/](design/redesign/). Built on the PR #11 branch, which is not merged. Not deployed.

**Audit and refinement (24 Dec 2026).** All screens re-audited with a populated account. Eleven problems fixed, mainly
failed lists that read as empty, phone tables that hid columns, dead-end "not found" pages and internal codes used as copy.
Frontend, tests and docs only. Findings: [design/redesign/02](design/redesign/02-experience-architecture.md#second-audit-24-december-2026);
results: [design/redesign/04](design/redesign/04-implementation-handoff.md#qa-evidence).

**Final review and closeout (24 Dec 2026).** A review from a clean clone found two Model & signals tables that still hid
columns on phones; both are fixed and tested. The strict current-page assertion is back, and the handoff now lists every
changed test, all three browser modes and the failing Vercel previews. The redesign is closed and awaits owner review.

## Redesign brought onto the release candidate (1 Jan 2027)

The UI/UX redesign (`claude/keen-cerf-d2a1lv`, 8 commits, until now only on GitHub) is merged with the validated candidate
(`candidate/2026-12-31e`, then `candidate/2027-01-01`) on the local branch `integration/redesign-2027-01-01`. Both histories are kept. Not pushed, not merged
elsewhere, not deployed. 21 files conflicted.

- **Rule used:** behaviour, data, calculations and safety from the candidate; look, navigation, wording and shared components
  from the redesign. No API, domain calculation, migration or worker changed; the only code outside `apps/web` is the redesign's own
  `packages/domain/src/analysis`.
- **Where candidate pages went:** Fundamentals is a tab of Discover. Risk decisions open from the decision log and belong to
  Portfolio in the menu. Portfolio breakdowns, trade filters and the decision page use the redesign's tables, which read as
  labelled blocks on phones.
- **Two components had one name.** The record page keeps `LoadFailure`; the paged list's is now `ListFailure`.
- **One message added:** an answer that cannot be read says so. The redesign's text blamed the connection, which was wrong there.
- **Browser tests** follow the new words and menu. What they require is unchanged; no test was removed or skipped. In the list
  tests, the faked answer now applies only to the list itself, because the new Home asks the same addresses for its own summary.
- **Added tests:** Fundamentals in all route scans; missing risk decision; portfolio, trades, decision log, report and decision at
  390 px dark, 320 px light and 1280 px dark.
- **Fixture dates:** three tests of PR #10 failed from 1 January 2027 on, because the rights of their test sources ended that day. The product refused them
  correctly. Corrected on the branch of PR #10; the candidate was built again. With the clock moved forward, the unit and API tests were tried up to 11 April 2027.
