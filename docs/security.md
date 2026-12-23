# Security notes (Sprint 0)

Scope: the web/API foundation built in Sprint 0. This is **not** the SYN-4 signer trust-boundary review,
which is blocked on venue authorization research, and not a substitute for SYN-36 (independent security
assessment before private beta).

## Trust boundaries

| Boundary | Control |
| --- | --- |
| Browser → web | Strict per-request nonce CSP (`script-src 'nonce-…' 'strict-dynamic'`, no `unsafe-inline`), `frame-ancestors 'none'`, HSTS, no-referrer, nosniff. No secrets or API origin in client code |
| Web → API | Runtime same-origin proxy forwarding an allowlist of headers; path segments validated; adds `INTERNAL_PROXY_SECRET`, without which the deployed API refuses every request (timing-safe check) except health probes |
| API boundary | zod validation on every body/query/param; 256 KB body limit; decimal strings only for money (max 64 chars); generic 500s; request ids |
| Identity | **SYNODOS application account only**: argon2id (OWASP params); 256-bit session tokens stored as SHA-256; HttpOnly, SameSite=Lax, Secure (`__Host-` prefix) cookies; idle + absolute expiry; rotation on login; revocation on logout/reset/change. This is not a prediction-market venue login |
| CSRF | Custom header required on all non-GET requests + Origin check; no CORS |
| Account enumeration | Generic login error with timing equalisation; reset request always 202. **Gap:** registration returns 409 for an existing email (rate limited) |
| Brute force | Per-IP rate limit on auth routes; on serverless the counters are **shared in PostgreSQL** (`RATE_LIMIT_STORE=postgres`, migration 0011: bounded slots, hashed keys, atomic upsert, fails closed on DB error). The limiter runs **after** the proxy-secret hook (proved against the installed Fastify sources and tests). Argon2id concurrency is bounded (2 per process; queue ≤ 16 → 503), with an atomic permit handoff. **Gap:** no per-account lockout |
| Proxy trust | `TRUST_PROXY_HOPS=0` (default; never trusts arbitrary `X-Forwarded-For`, tested). The end-user IP comes from `x-synodos-client-ip`, set by the web proxy from a platform header that platform overwrites (`TRUSTED_CLIENT_IP_HEADER`) and accepted **only** with a valid proxy secret. Auth rate limits are therefore per end user and cannot be dodged by forging headers (WP3; API and E2E tests) |
| Database | Runtime role `synodos_app` cannot DELETE/TRUNCATE/ALTER or disable triggers, and may UPDATE only application-maintained columns (order terms, ownership and portfolios are immutable — 0008); deployed startup aborts if over-privileged; TLS `verify-full` mandatory in production with optional pinned CA |
| Tenancy | Every user-owned query scoped by `user_id`; cross-tenant tests for reports, exports, exits, portfolio, idempotency keys. **Gap:** no RLS yet (ADR-004) |
| Financial integrity | DB-level PAPER-only constraints, append-only triggers, report hash verification, idempotency, risk reservations |
| Exports | Data-rights check for EXPORT purpose; internal user id redacted; CSV formula-injection neutralised; exports audited |
| Logging | Cookies, auth headers, passwords and tokens redacted; bodies never logged; dev mail printed only in local/test |
| Staging access gate | `APP_ENV=staging`: every page, prefetch and `/api/*` route requires a signed (HMAC-SHA256), expiring (12 h), `__Host-` HttpOnly Secure SameSite=Strict cookie, obtained with a high-entropy access key. Constant-time comparison; rate limited; same-origin form posts only (Origin or `Sec-Fetch-Site`); fails closed if misconfigured. The key never reaches the client bundle, URLs, logs or the API. Exempt: the access page, `/api/health/ready` (up/down only) and `/api/internal/reconcile` (bearer `CRON_SECRET`) |
| Serverless runtime | In-process API (no API URL to bypass the proxy); verify-only startup that fails closed with 503 (migration drift, over-privileged role, memory rate-limit store, missing CRON_SECRET or role timeout); pool `'error'` listener; transaction-pooler mode with a role-level statement timeout |
| Live execution | Structurally absent (ADR-010) |
| Venue authorization | Disabled, fail-closed model only (`evaluateVenueGrant`, `authorizeLiveOrder` always REJECT; no route, table or connector). Logs and audit metadata redact credential-shaped fields at any depth. See [identity-venue-authorization-audit.md](identity-venue-authorization-audit.md) |
| Credentials | Current MVP collects no venue-account credentials or authorization and no venue passwords, seed phrases or private keys. Future venue-issued API tokens/keys, if explicitly approved, are not venue passwords and require least privilege, encryption, isolation, revocation and a verified no-withdrawal scope |

## Future venue-account connection boundary (not implemented in Sprint 0)

Users authenticate to SYNODOS with a SYNODOS account. They do **not** give SYNODOS their prediction-market venue username/password or ask SYNODOS to log into a venue website. A future connection must use the venue's sanctioned API/OAuth/delegated-authorization flow, scoped venue-issued API credential or external wallet/signing method, depending on the platform. A wallet connection or signed identity message is not automatically permission to submit orders or an unattended delegated signer.

The intended future authority is necessary venue-account/trading reads plus permitted trade/order actions only. Withdrawal, deposit, arbitrary transfer, asset movement, seed phrases and unrestricted root/private-key permissions are prohibited. The no-withdrawal limit must be enforced by the venue's actual API scopes or a proven constrained signer—not merely by hiding a UI control. If a venue cannot enforce it, hosted execution must fail closed for that venue. API keys, wallet signatures, application API credentials, customer signers and venue data licences are distinct items; none substitutes for another. Per-order user confirmation versus a bounded autonomous strategy grant is a separate decision. See [venue account authorization model](venue-account-authorization.md).

## Verification performed

- API integration tests (current count in [test-report.md](test-report.md)) including auth, CSRF, rate limiting,
  proxy trust and proxy secret, session expiry/revocation, password reset, tenant isolation, DB immutability
  **as the least-privilege runtime role**, committed-tamper detection.
- E2E: CSP header asserted; console errors (incl. CSP violations) fail the tests.
- `pnpm audit --audit-level high` (all dependencies) in hosted CI: passing.
- Secret scan: **gitleaks v8.24.2 on full git history in hosted CI** (run 45062966663, success). The first hosted
  run flagged 3 `generic-api-key` findings, all a fixed UUID used as a test idempotency key — not a secret.
  Fixed by generating keys with `randomUUID()` and fingerprint-scoped entries in `.gitleaksignore` (historic
  commits only, justified inline). A local pattern grep is **not** equivalent and is not relied on.

## Signal-to-Paper MVP (stacked on PR #4)

- **No live path:** no live route, signer, venue credential, wallet or key, dormant or otherwise.
  - The identity-separation route guard still forbids `sign`. The single exact exemption is the product
    noun `signals`; `signer`, `signature` and `signing` are asserted to still fail.
  - Entries from signals go through the same risk and Transaction A as manual entries.
- **Fail closed:**
  - Unknown source rights mean no ingestion, no computation, withheld API content and no alerts.
  - **Current** rights are re-evaluated at every use (R1). Display, alert delivery and paper entry
    never trust the generation-time decision. Policy writes and actions serialise through advisory
    locks. See `docs/signal-to-paper-mvp.md` §5.1.
  - A missing kill-switch row reads as engaged.
  - Unresolvable outcomes are never guessed.
- **Tenancy:**
  - Signals and forecasts are shared research.
  - Paper links, watchlists, alert preferences, alerts and performance P&L are user-scoped.
  - Another user's alert or report returns 404.
  - Integration tests cover cross-tenant reads.
- **Attribution:**
  - Automated exits are SYSTEM (`system:exit-monitor`), never the user.
  - Kill-switch changes are SYSTEM and operator-initiated, explicitly not individually authenticated.
  - The change and its audit event are one transaction.
- **Abuse limits:**
  - paper entry from a signal: 30/min per client;
  - alerts: 20/hour per user;
  - `/internal/pipeline` requires the CRON_SECRET bearer, is rate-limited and returns counts only.

## Build 3 — multi-market platform (PR #7, stacked on #5)

Full table: [multi-market-platform.md §7](multi-market-platform.md).

**Frozen reports:**
- A Trade Decision Report made from a signal shows and exports its signal-derived fields only under
  CURRENT rights:
  - view: DISPLAY;
  - export: DISPLAY + EXPORT;
  - evaluation fails closed.
- The stored snapshot is immutable and its hash still verifies.
- Export redaction is audited.

**Jobs:**
- Runtime DELETE on `jobs` is limited by trigger to SUCCEEDED rows past retention.
- TRUNCATE is refused.
- Lockdown R4 accepts only this guarded grant.
- Runtime-negative proves the guard with four real-row probes.

**Operator surface:**
- `admin:jobs` CLI only: validated input, idempotent, audited, no payloads printed.
- No HTTP retry endpoint.
- `/internal/ops/status` requires `CRON_SECRET`; user routes carry no job, lease or worker data.

**Cursors:** opaque, bound to the filter hash; forged or replayed cursors return 400. Every user-owned
list is scoped by `user_id`, with cross-tenant tests.

**PWA ([ADR-017](adr/017-pwa-and-offline-policy.md); inactive unless `PWA_ENABLED=true`, default off since Build 4):**
- The service worker caches static build assets only and never intercepts `/api`, pages, non-GET or
  cross-origin requests.
- Caches are cleared on sign-in and sign-out.
- Offline paper actions are refused before any request exists, and nothing is queued.
- CSP adds `worker-src 'self'` and `manifest-src 'self'`.

**Alerts:**
- Deep links accept only `/signals/<uuid>?v=<n>`.
- Browser notifications only, with permission. No email, SMS or push.

## Build 4 — hardening (stacked on PR #7)

Full matrix and mutation log: [build4-hardening.md](build4-hardening.md) §F–G.

**New guarantees:**
- **No hidden or dormant live path** is now a structural test (`no-live-path.test.ts`). It checks:
  - the 17 state-changing routes are pinned;
  - no route names live trading, brokers, wallets, signing, custody, transfers or credentials;
  - the paper simulator is the only `ExecutionPort`;
  - no signing or exchange library is a dependency;
  - there is no live configuration key.
- **Fail closed:** every entry and exit risk gate now has a test that detects it being disabled (28/28
  mutants killed; 8 gates, plus unknown fees, were undetected before).
- **Append-only history:** the owner-binding trigger layer is tested on its own for listing and signal
  versions, not only the runtime-role privilege layer.
- **Database loss:** a terminated connection or PostgreSQL restart no longer crashes the API or worker
  process (`db-resilience.test.ts`).
- **Browser alerts:** a server-granted, forward-only attempt per alert. The rights, expiry, opt-out,
  quiet-hours and superseded checks re-run at display; `API_INVOKED` never means "seen".
- **PWA:** inactive unless `PWA_ENABLED=true`. When off, a kill switch retires old workers. When on, the
  PWA security suite covers sign-in clearing, multiple tabs, Back after sign-out, upgrade, interrupted
  update and offline manipulation.

## Build 6 — closed paper loop (PR #11, stacked on PR #9)

Design and evidence: [paper-loop.md](paper-loop.md).

**Boundary preserved:**
- No live adapter, configuration or route.
- The only caller of the execution port is the paper job handler (structural test in `no-live-path.test.ts`).
- New job kinds contain no live/venue vocabulary.
- One new mutating route, `POST /forecasts`, records an immutable forecast: no order, no money.

**SYNTHETIC-only outcomes:**
- `market_resolution_events.data_class` has `CHECK (= 'SYNTHETIC')`; the sources are fixtures or the
  synthetic adapter.
- The resolver refuses a non-SYNTHETIC provider. There is no external resolution provider and no
  data-rights approval is implied.

**Tenant isolation:**
- forecasts, analytics and forecast-authorized entries are scoped by `user_id`;
- another user's forecast is a 404;
- cross-tenant tests in `paper-loop.test.ts` A and D.

**Least privilege:**
- the runtime role gets SELECT/INSERT on the three new append-only tables and no UPDATE (lockdown R6);
- `trade_reports.forecast_id` is immutable;
- 14 new runtime-negative probes (72 in total).

**Append-only:** corrections are new events, new settlement records and compensating ledger entries. Closed
positions and settled reports stay final (database guards). Mutation-checked: see `implementation-log.md`
(Build 6) and `scripts/mutation/build6-results.json`.

**Exact arithmetic:**
- payouts, corrections and refunds are decimal domain code with seeded property tests;
- probabilities are decimal strings;
- NaN and Infinity are rejected by the API and the database.

**Fairness:** the expedited execution path claims through the same advisory-lock and capacity check. It is
tested to return 202 rather than exceed a queue's limit.

## Known gaps / follow-ups

1. Email verification (readiness A-5) and MFA.
2. ~~Distributed rate-limit store~~ done (migration 0011). ~~The staging-gate attempt limiter is still per instance~~ shared since 23 Nov 2026 (Phase 2, S1); `/api/internal/*` is refused by the web proxy (S2). Revision 2: one client can no longer drain the global gate budget (S12); slot collisions can only extend a window (S11); operator reset (`admin:staging-gate-reset`) and a once-per-window alert log; embedded-mode gate E2E. Revision 3: the reset is staging-only (S14) and atomic with its audit event (S15); the in-memory first layer no longer lets one client drain the instance's global allowance (S16). The audit event is system-recorded and operator-initiated, **not individually authenticated** (S17): record the printed correlation id in the ops log. See [ops/phase2-hosting-compliance-assessment.md](ops/phase2-hosting-compliance-assessment.md) §12.
3. RLS defence in depth once DEC-011 is decided; verify the Supabase `anon`/`authenticated` revocation on a real project.
4. Production mail transport with DPA review (deferred by the $0 constraint; operator-assisted recovery meanwhile).
5. Dependency pinning of GitHub Actions to commit SHAs.
6. Independent security assessment (SYN-36) before private beta.
7. Branch protection on `main` (not configured); dual-key rotation for `INTERNAL_PROXY_SECRET`.
