# ADR-014 — Staging topology: one Vercel project (web + in-process API) + Supabase + GitHub

**Status:** Proposed — **technically implemented and locally tested; hosted use blocked** (see Blockers).
The founder decides under DEC-011.
**Date:** 23 Nov 2026 (revised the same day; supersedes the Render Free + Neon Free version of this ADR)
**Constraints (founder):**

- infrastructure spend is exactly **$0**;
- preferred stack: **Vercel + Supabase + GitHub**, the FortaFlow pattern;
- Render is not a dependency;
- external testers are the goal;
- Observe + Paper only.

**Full analysis:** [docs/ops/staging-architecture-decision.md](../ops/staging-architecture-decision.md)

## Context

SYNODOS has three parts:

- **Web:** a Next.js 16 server app with nonce CSP middleware, server-rendered session checks, and a
  same-origin `/api/*` proxy that adds the internal proxy secret.
- **API:** a Fastify 5 application that was written as a long-running process. It calls `listen()`, does
  startup verification, and runs a `setInterval` reconciler.
- **Database:** PostgreSQL. It separates the owner role from the runtime role, has lockdown migrations
  (0007–0011) and append-only integrity triggers.

Serverless hosting breaks three assumptions of a long-running process:

- there is no `listen()`;
- there is no timer;
- in-memory state, such as rate-limit counters, is per instance.

## Decision (target architecture)

1. **One Vercel project** (root `apps/web`) serves the web app. The **Fastify API runs in-process** in the
   same function (`API_EMBEDDED_MODULE` → `apps/api/dist/serverless.js`, loaded by
   `apps/web/src/lib/apiTransport.ts`).
   - There is **no API URL** that could bypass the proxy.
   - The proxy secret, CSRF, session, security-header and rate-limit hooks still run on every request.
     Dispatch goes through `app.inject()`, which runs the full Fastify lifecycle.
   - Each request is one invocation, with one cold start, not two.
2. **`apps/api/src/serverless.ts`** is the request handler.
   - It never calls `listen()`.
   - It initialises once per instance (memoised, safe under concurrent first requests).
   - It verifies migrations and runtime-role privileges, and never migrates.
   - It fails closed with a 503 on any problem. After a back-off it retries, without crash-looping.
3. **Reconciliation without a timer.** Each instance sweeps on incoming requests, at most once per
   `RECONCILE_INTERVAL_MS`, which is the same cadence as the server timer. A bearer-authenticated
   `/internal/reconcile` covers idle periods:
   - Vercel Cron calls it daily, the most Hobby allows;
   - Supabase `pg_cron` + `pg_net` can call it every minute if wanted.

   **TTLs are unchanged.**
4. **Shared rate limiting** (`RATE_LIMIT_STORE=postgres`, migration 0011):
   - 65,536 bounded slots, so the table cannot grow without limit;
   - SHA-256 bucket keys, so no raw IPs are stored;
   - an atomic upsert on the database clock;
   - **required for serverless** (startup refuses without it).
5. **Supabase PostgreSQL:**
   - The runtime uses **Supavisor transaction mode (:6543)** with `DATABASE_POOL_MODE=transaction`.
     There are no startup parameters; the role carries `statement_timeout`, and startup refuses without it.
   - Migrations, backups and verification run from the owner's workstation over a direct or
     **session-mode** connection.
   - The Data API is **disabled** in the dashboard, and the 0007–0011 lockdown also neutralises it.
6. **Client IP:** Vercel overwrites `x-forwarded-for` at its edge, per Vercel's request-header docs. So
   `TRUSTED_CLIENT_IP_HEADER=x-forwarded-for`, and the proxy-secret / rate-limit ordering keeps forged
   values out.
7. **Access control for testers:** the staging access gate (`APP_ENV=staging`) sits in front of the
   SYNODOS login:
   - a shared access key, an HMAC-signed `__Host-` cookie with a 12-hour expiry, rate limiting;
   - the readiness probe and the bearer-authenticated trigger are exempt.
8. **No hosted email at $0.** Reset requests return 503 and the UI says email is unavailable. Recovery is
   **operator-assisted** through `admin:reset-link`: identity is verified out of band, and the link is
   single-use, expiring and audited.

## Blockers (why this is not deployable at $0 today)

| # | Blocker | Evidence | Status |
| --- | --- | --- | --- |
| B1 | **Vercel Hobby is non-commercial, personal use only.** Commercial usage is "any Deployment used for the purpose of financial gain of anyone involved in any part of the production of the project". Commercial use requires Pro or Enterprise | Vercel Fair Use Guidelines and Hobby plan page (via Vercel's documentation index and search excerpts; vercel.com fetches are blocked here) | **Blocked: requires founder approval** (pay for Pro outside $0, obtain written permission from Vercel, or stay local) |
| B2 | **Supabase Free allows 2 active projects per member across all organisations where they are Owner/Admin.** The two current slots are already occupied by projects in "FortaFlow Org" (Free). Creating another organisation does not add a slot; paused projects do not count | Supabase billing docs; read-only org/project listing on 23 Nov | **Requires founder approval:** explicitly select one existing project to pause (preferred; do not delete to free quota). Then create a separate SYNODOS org for isolation only |
| B3 | **No SYNODOS-approved sender/domain is configured for this $0 phase.** The available Resend credential belongs to FortaFlow and must not be reused; Supabase's built-in SMTP is not intended for production delivery to customers | Supabase Auth SMTP docs; read-only Resend account inspection | Accepted: operator-assisted recovery; revisit a sender/domain separately |

## Consequences

- The code is host-ready for this topology and is still fully runnable locally (`pnpm dev`, the HTTP-mode
  E2E stack). Local-only staging remains the working environment until B1 is resolved.
- CI proves the topology on every PR:
  - E2E in embedded mode;
  - the integration suite through a transaction-mode pooler (PgBouncer as a stand-in for Supavisor);
  - Supabase-shaped and Neon-shaped role emulations;
  - Vercel config validation.
- **Not verified against a real provider:**
  - Vercel packaging of the embedded API (the local file-trace manifest is verified);
  - Supavisor itself;
  - Supabase TLS;
  - the real project's roles, default privileges and Data API switch.

## Rejected

| Option | Why |
| --- | --- |
| B. A separate Vercel project for the Fastify API | A second public URL that only the proxy secret protects, two cold starts and double invocations. The same Hobby terms block (B1) applies |
| C. Supabase Edge Functions | A Deno runtime: the Fastify app, `pg` and native argon2 would need a rewrite, with edge CPU limits on argon2id |
| Render Free + Neon Free (previous version of this ADR) | Render is not in the founder's preferred stack. The internal-testing terms question is similar. Its engineering (lockdown, launcher, backups, gate) is retained and reused |
| Cloudflare Pages/Workers Free | Cannot run the server proxy, CSP nonces and session checks without weakening them; 10 ms CPU |
| Vercel Hobby "because it is free" | Terms (B1). Free is not the same as commercially permitted |

## History

- **23 Nov 2026 (earlier):** one Render Free service (web + loopback API) + Neon Free. Superseded by the
  founder's Vercel + Supabase + GitHub direction. The launcher (`scripts/staging/start-single-service.mjs`)
  remains for local-only and single-container use.

## Addendum — 23 Nov 2026 (Phase 2 assessment)

The decision stands unchanged as the target. Evidence:
[phase2-hosting-compliance-assessment.md](../ops/phase2-hosting-compliance-assessment.md).

- **Cloudflare Workers was evaluated and rejected at $0.**
  - The current implementation is incompatible (direct workerd tests): Fastify cannot start because
    `new Function` in its router is forbidden; the real API bundle fails at startup; the native argon2
    addon cannot load.
  - A migrated build's fit within the Free plan's 10 ms CPU limit is unproven. Node benchmarks (WASM
    Argon2id ~77 ms, paper entry ~20 ms) indicate risk, but they are not Workers CPU measurements.
  - OpenNext builds the web tier, but its experimental Node-middleware path returned 500 with our
    `proxy.ts`.
  - vinext is pre-production by its own README.
- **Hobby eligibility (Vercel) and Free-plan eligibility (Supabase) remain unresolved.** Written enquiries
  are drafted in [provider-enquiries.md](../ops/provider-enquiries.md).
- **Per-instance state, revisited:** the staging-gate attempt counter is now shared through PostgreSQL,
  like the API rate limits.
- **Embedded mode verified with the gate (revision 2):** two instances, API in-process, full staging
  configuration (TLS `verify-full` to PostgreSQL), 8 Playwright tests in CI. Root cause of the earlier
  gap: one environment means `APP_ENV=staging` also enforces the API's deployed validation, which the
  old HTTP-only fixture could not satisfy. No validation was relaxed.
- **Revision 3:** the operator reset is staging-only and transactional with its audit event, recorded as
  system/operator-initiated (not individually authenticated). Both limiter layers stop a single client
  draining the global cap. Supabase restore window: plan on 90 days.

## Proposed amendment — 22 Dec 2026 (not accepted)

One Vercel project is no longer enough. Since Build 6, paper execution and settlement are durable jobs. Tested with the packaged
function: with `INTEL_PIPELINE_MODE=worker` and no worker, an accepted order expires unfilled; `inline` mode works only while
visitors send requests. **Proposal:** add one always-on worker process beside the Vercel project. No free host for it was found, so
this also touches the $0 constraint. Evidence and options:
[hosting-configuration.md](../ops/hosting-configuration.md) §3 and §6.
