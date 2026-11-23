# ADR-014 — Zero-cost internal staging topology

**Status:** Proposed (input to DEC-011; the founder decides) · **Date:** 23 Nov 2026
**Constraint (binding, founder, 23 Nov 2026):** the initial staging environment and the current development
phase cost exactly **$0**. No payment card, trial, paid plan, domain or paid email.
**Full analysis:** [docs/ops/staging-architecture-decision.md](../ops/staging-architecture-decision.md)

## Context

The application is a Next.js server (nonce CSP middleware, server-rendered session checks, a runtime
`/api/*` proxy that adds the proxy secret) in front of a Fastify API and PostgreSQL. Static hosting cannot
run any of those server parts.

On Render's Free plan, a web service can send private-network traffic but cannot receive it. A separate free
API service would therefore need a public URL. The free instance-hour allowance (750 per workspace per month)
also covers only one service running all month.

## Decision

1. **One Render Free web service runs both processes** through `scripts/staging/start-single-service.mjs`:
   - Next.js listens on the public `$PORT`. The API listens on **127.0.0.1** only. The proxy-secret check
     stays on as a second layer.
   - The launcher refuses to start if the schema-owner credential (`DATABASE_MIGRATION_URL`) is present in
     the runtime environment.
   - The web process receives an allowlisted environment, so it gets no database URL.
   - If either process exits, the whole unit stops and the platform restarts it.
2. **Neon Free PostgreSQL 16** (no card, no overage billing; it suspends instead) is the database:
   - TLS is `verify-full`, using Neon's publicly trusted certificate chain.
   - The runtime role `synodos_app` is created **with SQL** by the owner, never through the Neon console.
     Console-created roles join `neon_superuser`, which can read and write every table. The startup check
     and `verify-lockdown.sql` reject such a role; this is tested in emulation.
3. **Migrations are an owner step from a workstation**, before a manual deploy. The free plan has no
   pre-deploy command, and the owner credential is never stored on the host. The deployed server still
   refuses to start on migration drift.
4. **Hosted email is disabled.** The API reports `passwordResetEmail: false`. Reset requests return
   `503 EMAIL_DELIVERY_UNAVAILABLE` before any lookup or token creation. The UI says so.
5. **Backups are logical and encrypted:** `pg_dump` is piped to `age` using a public-key recipient. The file
   is stored locally, and the restore is verified by script. No managed backup or PITR is relied on.
6. **Local-only staging is the fallback** if the founder rejects the providers' terms for this use.

## Consequences

- Each workspace month allows about 24×31 = 744 awake hours for one service, under 750. Keep-alive pingers
  are prohibited: they would also exhaust Neon's compute allowance. Cold starts after 15 minutes idle are
  accepted.
- Memory: the measured peak was about 300 MB of the 512 MB instance, with web and API together under a
  20-request concurrent login burst. That burst motivated a fix: argon2id concurrency is now bounded to 2 per
  process.
- Deploys restart both tiers together. That is acceptable for single-user internal staging.
- The Vercel trusted-IP assumption no longer applies. `TRUSTED_CLIENT_IP_HEADER` stays **unset** until
  Render's header behaviour is verified on the real service. Until then, all users share one auth
  rate-limit bucket, which fails safe.
- **Upgrade path:** each paid step is a configuration change that needs a new founder spending decision, not
  a code change:
  - split the API into a paid private service;
  - move to a paid database with PITR;
  - add a mail provider.

## Rejected

- **Cloudflare Pages static export:** breaks the server proxy, CSP nonces and server-side session checks.
- **OpenNext on Workers Free:** the 10 ms CPU and 3 MB limits are too tight for SSR plus auth.
- **Two free Render services:** the API would be public, cold starts chain, and both share 750 hours.
- **Render Free PostgreSQL:** expires after 30 days.
- **Supabase Free:** viable fallback, but it adds a Data API surface that still needs real-project
  verification, pauses after 7 days of inactivity, and has no backups.
- **Vercel Hobby:** excluded by its terms.
