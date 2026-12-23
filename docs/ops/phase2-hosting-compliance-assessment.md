# Phase 2: hosting compliance, $0 infrastructure, security and closed-beta readiness

**Date:** 23 November 2026. **Baseline:** `main` at `ffc99cf` (PR #3 merge). Post-merge CI run
45219185508 passed on that SHA.

**Status:** this is an assessment and a recommendation, **not an approved decision**. DEC-011 stays open.

> **Revision 3, 23 Nov 2026 (second follow-up review of PR #4).** Five more findings, all fixed in
> place (§12, S14–S17 and the S12 note):
>
> - **S14:** staging-only operator CLI.
> - **S15:** transactional reset and audit.
> - **S16:** local first-layer global drain.
> - **S17:** truthful audit attribution.
> - The Supabase restore window is reconciled to the 90-day planning value repository-wide.
>
> **Revision 2, 23 Nov 2026 (independent review of PR #4).** Corrected in place:
>
> - §7: the Node CPU benchmarks are now separated from the direct workerd results and qualified.
> - §12: embedded-mode gate E2E added; two rate-limit findings fixed (S11, S12); global-lockout
>   assessment added.
> - §13: the GitHub plan inference has been **withdrawn**.
> - §15: the database capacity arithmetic is corrected. The High scenario reaches 500 MB in about
>   **1.7 months**, not "about 5 months".
> - §12 (S13): the staging access page now describes invited testers.

**Nothing was deployed, created, paused, upgraded, submitted or sent.** No account-level change was made
at any provider.

Companion files:

- [provider-enquiries.md](provider-enquiries.md): drafts for Vercel, Supabase and Cloudflare;
- [staging-architecture-decision.md](staging-architecture-decision.md): the earlier decision record, kept
  unchanged except for dated notes.

## Evidence labels

| Label | Meaning |
| --- | --- |
| **Verified (repo/CI)** | Checked in the repository, GitHub API or CI in this session |
| **Verified (account, read-only)** | Read from the connected Vercel / Supabase / GitHub account |
| **Official (doc)** | Provider's own documentation, read via the provider's documentation tool or search excerpt |
| **Official (excerpt)** | A short excerpt of an official page returned by web search. The full page was not readable here |
| **Tested (local)** | Reproduced by an experiment in this session (scratch copies, local workerd, local PostgreSQL) |
| **Community** | Provider forum or third-party page. Never treated as permission |
| **Estimate / Assumption** | Labelled as such, with the basis |
| **Unresolved** | No authoritative answer. It needs a written confirmation |

**Research limitation:** in this session, direct fetches of vercel.com, supabase.com, cloudflare.com,
render.com, netlify.com, railway.com, fly.io, neon.com and docs.github.com failed at DNS (the
environment's network policy). Evidence for those providers therefore comes from:

- the Vercel and Supabase documentation tools;
- web-search excerpts of the official pages;
- github.com (the vinext README);
- local experiments.

Where only an excerpt was available, the claim is labelled **Official (excerpt)**. It must be re-read on
the live page before any contractual reliance.

## 1. Executive summary

1. **No compliant, sustainable $0 arrangement for external testers is verified today.**
   - Vercel Hobby is limited to personal or non-commercial use.
   - Supabase's terms limit use to the customer's "internal business purposes" and "Authorized Users".
   - Both Supabase free-project slots are used by FortaFlow.
   - No permanently free host that runs this architecture has been **verified** to permit commercial use.
2. **The current SYNODOS implementation cannot run on Cloudflare Workers. This was reproduced in local
   workerd.**
   - Fastify's router compiles code with `new Function()`, which workerd rejects.
   - The real API bundle fails at startup.
   - The native Argon2 addon cannot load.
   - Runtime WASM compilation is blocked.
   - Running there needs an architectural migration. Whether a migrated build would fit the Free
     plan's 10 ms CPU limit is **unproven**. Node benchmarks on this host suggest a material risk
     (WASM Argon2id about 77 ms; a paper entry about 20 ms), but they are **not** Workers CPU
     measurements (§7.3).
3. **The existing Vercel + Supabase build is the lowest-risk target.** It is already implemented and
   tested (PR #3). It becomes legitimate when **written** confirmations are received:
   - Vercel: Hobby is acceptable for a private, pre-revenue closed beta of a company-owned product, or
     the founder approves Pro;
   - Supabase: the Free plan is acceptable for this use, and a free slot is freed by pausing a FortaFlow
     project of the founder's choosing.
4. **Recommendation (for approval):**
   - Continue in **local-only staging (Path C)** now.
   - Send the Vercel and Supabase enquiries.
   - Adopt **Path A** if both answers are positive.
   - If not, evaluate **Netlify Free** (Path B candidate): it publicly states commercial projects are
     allowed on Free and runs Next.js server code on Node, but it is not yet tested here.
   - If no compliant $0 option survives, the smallest paid change is Vercel Pro. That is a spending
     decision for the founder, not taken here.
5. **Security:** fixed in this branch:
   - **Medium:** the staging-gate attempt limiter was per instance; it is now a shared PostgreSQL
     counter.
   - **Medium:** one client could drain the global gate budget; it now counts toward the global cap
     only while within its own limit.
   - **Low:** internal API paths were forwardable; they are now blocked at the proxy.
   - **Low:** rate-limit slot collisions could shorten a long window; a colliding bucket can now only
     extend it.
   - No Critical or High findings. `pnpm audit`: 0 known vulnerabilities.
6. **Embedded mode is now verified for the gate's success path.**
   - Two `next start` instances with the API in-process run the real staging configuration (TLS
     `verify-full` to PostgreSQL, proxy secret, PostgreSQL rate-limit store, https origin, Secure
     cookies).
   - Gate journey, fail-closed, cross-instance counter, lockout and reset: 8/8 Playwright tests (§12.1).

## 2. Verified current repository state (23 Nov 2026, GitHub API)

| Fact | Value | Label |
| --- | --- | --- |
| `main` SHA | `ffc99cf0f444cf1930bb2470ceeb27bf3f165241` (merge of PR #3, head `17c9f42`) | Verified (repo) |
| Post-merge CI | Run 45219185508: completed, **success**, on `ffc99cf` | Verified (CI) |
| PRs | #1, #2, #3 merged. **No open PRs** before this branch | Verified |
| Branches | `main`, `ccr-96db0a47-351uhr` (restarted from `main` for this work) | Verified |
| Visibility | **private** | Verified |
| `main` protection | `GET …/branches/main/protection` → **404 "Branch not protected"**; `GET …/rulesets` → `[]` | Verified |
| Working tree before changes | clean at `ffc99cf` | Verified |

## 3. Current architecture (implemented, not deployed)

```
Browser
  │ HTTPS (hosted) / HTTP (local)
  ▼
Next.js 16.4 App Router (apps/web)
  ├─ proxy.ts (Node middleware): [APP_ENV=staging] access gate → nonce CSP → login redirect
  ├─ /staging-access + /staging-access/session: signed __Host- cookie; limiter: in-memory + SHARED (new)
  ├─ (app) layout: server-side session check ──┐
  └─ /api/[...path] route: gate re-check, header allowlist, proxy secret, blocks /api/internal/* (new)
                                               │ apiFetch()
                         ┌─────────────────────┴───────────────────┐
              embedded (one Vercel project)            HTTP mode (local / CI)
              dist/serverless.js in-process            Fastify server.ts :4000
                         └─────────────────────┬───────────────────┘
                                               ▼
Fastify 5 API (apps/api): proxy-secret hook → CSRF hook → session (argon2id, DB sessions)
  → route-level rate limits (@fastify/rate-limit, PostgreSQL store) → domain services
  (decimal-only EV/fees/sizing; report-before-submission; paper ExecutionPort only)
                                               │ pg, role synodos_app (least privilege)
                                               ▼
PostgreSQL (local 16 / Supabase target): append-only audit, reports, rate_limit_slots (0011)
  ▲ owner role used only from the workstation (migrations, verification, encrypted backups)
Background work: request-triggered reconcile sweep (30 s, per instance)
                 + bearer CRON_SECRET /internal/reconcile (Vercel Cron daily, target)
                 + setInterval only in the long-running server.ts
```

| Component | State |
| --- | --- |
| Web, API, auth/sessions, CSRF, CSP, proxy secret, rate limits, gate, reconcile, reports, paper engine, synthetic mock venue | **Implemented, tested locally and in CI** |
| Embedded single-project mode | **Implemented, E2E in CI**. Unverified on Vercel |
| Supabase / Supavisor | **Emulated** (role shape + PgBouncer). Unverified on a real project |
| Email | **Not available.** Reset returns 503; operator-assisted reset link |
| Live trading, venue connections | **Not present** (ADR-010; DB `CHECK (mode = 'PAPER')`) |

## 4. Vercel commercial-use findings

| Finding | Source and date | Label |
| --- | --- | --- |
| "You shall only use the Services under a Hobby plan for your personal or non-commercial use." | Vercel Terms of Service ([vercel.com/terms](https://vercel.com/terms)), excerpt, 23 Nov 2026 | Official (excerpt) |
| "Hobby teams are restricted to non-commercial personal use only. All commercial usage of the platform requires either a Pro or Enterprise plan." If unsure, contact Vercel Support | [Fair use guidelines](https://vercel.com/docs/limits/fair-use-guidelines), excerpt, 23 Nov 2026 | Official (excerpt) |
| Commercial usage is defined around a deployment "used for the purpose of financial gain of anyone involved in any part of the production of the project" | Same page, as quoted in the previous session and in forum posts. Wording not re-read live today | Official (excerpt), re-verify |
| A staff reply (older thread) said a prototype is fine on Hobby until you charge or plan to charge users | [community.vercel.com/t/7205](https://community.vercel.com/t/is-hobby-plan-suitable-for-a-saas-prototype/7205) | **Community**: not permission |
| Recent threads ask exactly our question (private pre-launch SaaS, internal testing of a commercial app); no authoritative answer was retrieved | [/t/51006](https://community.vercel.com/t/can-i-use-vercel-hobby-for-private-saas-development-before-launch/51006), [/t/50822](https://community.vercel.com/t/hobby-plan-eligibility-for-internal-testing-of-a-commercial-application/50822) | Community |
| Hobby cannot deploy from repositories owned by a private GitHub **organization**. SYNODOS is under a personal account, so this is not a blocker | Community staff answer (search excerpt) | Community |

**Assessment:**

- SYNODOS is owned by Oikodomos and built to become a subscription product.
- On the plain text ("financial gain of anyone involved"), a pre-revenue, gated closed beta is still
  **likely commercial**.
- Pre-revenue status, gating and synthetic data are **not** stated exceptions. **No exception was found.**
- **Status: Unresolved. Treat it as not permitted until Vercel confirms in writing.**
- Channel: Vercel Support (the fair-use page directs uncertain cases there). Draft in
  [provider-enquiries.md](provider-enquiries.md) §1.
- **Same exposure for FortaFlow:** `fortaflow-ai-trader` runs on the same Hobby team. Informational for
  the founder; nothing was changed.

## 5. Supabase commercial-use findings

| Finding | Source | Label |
| --- | --- | --- |
| Access is "non-exclusive, non-transferable, non-sublicensable … solely for use by Authorized Users", for the "Customer's internal business purposes" and the features in the Order | [supabase.com/terms](https://supabase.com/terms), excerpts; clause trackers (conductatlas) | Official (excerpt) |
| Reselling or sublicensing the Services is prohibited | Terms (tracker excerpt) | Official (excerpt) |
| Customer data about "end users of applications built and managed through the Service" is handled by Supabase as a processor | [Privacy policy](https://supabase.com/privacy) and DPA, excerpts | Official (excerpt) |
| Free projects are paused after low activity over 7 days, with warning emails | [Project pausing](https://supabase.com/docs/guides/platform/free-project-pausing), docs tool, 23 Nov 2026 | Official (doc) |
| A paused project can be restored for **90 days** (since 2024-06-24); after that a backup can be downloaded | Same page and [Upgrading → time limits](https://supabase.com/docs/guides/platform/upgrading) | Official (doc) |
| **Conflict:** [staging-architecture-decision.md](staging-architecture-decision.md) records "up to 1 year" (founder correction, Nov 2026); now marked superseded/conflicting there and in the cost model and checklist (revision 3) | Repository doc | **Conflicting sources**: plan on **90 days** (conservative) everywhere until Supabase confirms in writing (enquiry Q6). The 90-day figure is from Supabase's docs, not a written confirmation |
| Free-plan backups are not downloadable; Pro is required for support access ("Upgrading … gives you access to our support team") | [Production checklist](https://supabase.com/docs/guides/deployment/going-into-prod), docs tool | Official (doc) |
| Free plan over quota → notification and grace period, no charges | Usage pages ("Exceeding quotas"), docs tool | Official (doc) |
| Community and third-party posts claim commercial use on Free is allowed | GitHub discussion #21044, blogs | **Community**: not permission |

**Assessment:**

- Technically, the architecture uses Supabase only as hidden PostgreSQL:
  - Data API disabled;
  - Supabase Auth unused;
  - users never receive Supabase credentials.
- Contractually, "solely for use by Authorized Users" plus "internal business purposes" is ambiguous for a
  multi-tenant SaaS whose end users are not Supabase users. The DPA's "end users of applications"
  language implies the model is contemplated, but it is not an explicit grant.
- **Status: Unresolved.** It needs written confirmation. Draft in
  [provider-enquiries.md](provider-enquiries.md) §2.
- **Channel constraint:** the docs tie support access to paid plans. Free-plan users may only have the
  general support form or community. Whether a Free account can file a ticket must be checked in the
  dashboard (Help → Support) without submitting.

## 6. Supabase account and quota (read-only, 23 Nov 2026)

One organisation: **FortaFlow Org** (Free). Two active projects:

| | `fortaflow-staging` (`zmcu…dhk`) | "Flux-web3's Project" (`mvii…zkr`) |
| --- | --- | --- |
| Status / region / PG | ACTIVE_HEALTHY, eu-west-1, 17.12 | ACTIVE_HEALTHY, eu-west-1, 17.6 |
| Created | 18 Nov 2026 | 16 Aug 2026 |
| DB size | 14 MB | 14 MB |
| Schema | FortaFlow (profiles, strategies, backtests, broker/provider tables), **19** migrations (to `0019_fk_indexes`) | Same FortaFlow schema, **15** migrations (to `0015`) |
| Public table rows | 0 | 0 |
| Auth users | 0 | 5 (last sign-in 25 Aug 2026; last created 12 Sep 2026) |
| Storage | 1 bucket, 0 objects | 1 bucket, 0 objects |
| Edge Functions | none | 6 active (`coach`, `market-data`, `broker`, `connector`, `integrations`, `chart-vision`) |
| Activity (24 h logs) | pooler and Postgres log lines present | pooler and Postgres log lines present |
| Likely consumer (inference) | FortaFlow **Preview** deployments (Vercel env comment "Staging-only Supabase URL for Vercel Preview", updated 19 Nov) | FortaFlow **Production** (Vercel Supabase-integration variables created around 20 Aug 2026, matching this project's age) |

How this was read: aggregate SQL counts only. No row content was read and no secret was decrypted.
Vercel environment variables were listed with `decrypt=false`.

**Conclusions:**

- **Both projects are FortaFlow dependencies.** Pausing either would interrupt FortaFlow, Production or
  Preview respectively. The exact mapping is **inferred**; the founder should confirm it in the
  FortaFlow Vercel project settings.
- Restore implications if one is paused:
  - one-click restore for 90 days, per the docs (see the conflict above);
  - no downloadable backups on Free, so take a `pg_dump` first;
  - Edge Functions and secrets must be checked after restore.
- **No recommendation to pause is made.** If the founder decides to free a slot, the lower-impact
  candidate appears to be `fortaflow-staging`: no users, no functions, created five days ago, and
  re-creatable from FortaFlow migrations. This is the founder's decision.
- **Ways to keep the architecture without a slot:**
  1. A separate schema inside a FortaFlow project: **rejected**. It shares the owner role, blast radius,
     quotas and pause status, and violates project separation.
  2. Local Supabase via the CLI: possible for local only. It does not serve external testers.
  3. Another Owner/Admin account, created only to obtain more free projects: **rejected**. Supabase's
     quota is defined per Owner/Admin, so this would be quota circumvention.
  4. A different PostgreSQL provider (Neon Free: 100 projects, 1 GB per project, no card; commercial terms
     not verified). The code already supports it (`provider-emulation-test.sh` Neon shape).

## 7. Cloudflare assessment

### 7.1 Limits and terms

| Item | Value | Source | Label |
| --- | --- | --- | --- |
| Workers Free CPU | **10 ms per HTTP request** (Paid: 30 s default, up to 5 min). Waiting on I/O does not count | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) | Official (excerpt) |
| Requests | 100,000 per day on Free; no cap on Paid | Same | Official (excerpt) |
| Memory | 128 MB per isolate | Same | Official (excerpt) |
| Subrequests | 50 per request on Free | Same | Official (excerpt) |
| Worker size | 3 MiB gzip on Free; 10 MiB on Paid. A 2025 blog said 15 MiB | [OpenNext docs](https://opennext.js.org/cloudflare) | Official (excerpt), conflict |
| Hyperdrive on Free | Included. **100,000 queries per day**; failures past the limit; 60 s max query | [Hyperdrive pricing](https://developers.cloudflare.com/hyperdrive/platform/pricing/), changelog 2025-04-08 | Official (excerpt) |
| `crypto.subtle` PBKDF2 | Production cap of 100,000 iterations (OWASP: 600,000 for SHA-256) | workerd issue #1346; 2024 blog | Community (no official confirmation it changed) |
| Terms | Self-Serve Subscription Agreement binds "you, or the Entity you represent". It prohibits circumventing plan limits. No non-commercial restriction found in excerpts | [cloudflare.com/terms](https://www.cloudflare.com/terms/) | Official (excerpt). **Commercial permission: not confirmed** |
| Next.js guidance | vinext is the default for new apps; OpenNext for existing apps that cannot migrate yet | [Next.js guide](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/) | Official (excerpt) |

### 7.2 Experiments

**A. Direct workerd results** (wrangler 4.167.0, local workerd, `nodejs_compat`, no deployment). These are
facts about the runtime:

| # | Experiment | Result | Label |
| --- | --- | --- | --- |
| E1 | Bundle the **real** API (`apps/api/dist/serverless.js`) as a Worker | Builds (619 KiB gzip) only after adding deps. **Fails at startup:** `TypeError: Invalid URL string` from `import.meta.url` (migrations directory, `createRequire`). `@node-rs/argon2` falls back to its WASI build, which needs `new Worker()` and runtime-fetched WASM | Tested (local) |
| E2 | Minimal Fastify 5.12 + cookie + helmet + rate-limit in a Worker | **Fails:** `EvalError: Code generation from strings disallowed` in find-my-way `_compileCreateParamsObject` (`new Function`) when the not-found route is registered. **Fastify cannot start on Workers** | Tested (local) |
| E3 | `pg` 8.23 over Workers TCP sockets to local PostgreSQL | **Works.** Connect, parameterised numeric query, BEGIN/COMMIT. Role-level `statement_timeout` (10 s) visible | Tested (local) |
| E4 | `hash-wasm` Argon2id in a Worker | **Fails:** `WebAssembly.compile(): Wasm code generation disallowed by embedder`. It would need a static `.wasm` module import | Tested (local) |
| E5 | PBKDF2 100k / 600k in local workerd | Works locally. Production reportedly caps at 100k; not testable without deploying | Tested (local), production unknown |
| E8 | OpenNext build of `apps/web` run in workerd (§8) | Builds; gate redirect, CSP and key check work; **500** after access (experimental Node-middleware path) | Tested (local) |
| E9 | vinext build of `apps/web` in `vite preview` (§8) | Builds; gate **not activated** (environment not exposed as `process.env`) | Tested (local), inconclusive |

**B. Node.js benchmarks on this host** (Node 22, Xeon 2.1 GHz, `process.cpuUsage`). These are **not**
measurements of Workers CPU time:

| # | Measurement | Result |
| --- | --- | --- |
| E6 | Password hashing (median of 5) | Argon2id (m=19 MiB, t=2): native 13.1 ms, WASM (hash-wasm) 77.2 ms; PBKDF2-SHA256 100k 15.6 ms, 600k 97.7 ms |
| E7 | Process CPU per request (warm, real app, median of 4) | register 19.0 ms, login 22.8 ms, paper entry + report 20.5 ms, markets 8.6 ms, portfolio 6.1 ms, report detail 5.9 ms, session 1.4 ms |

Limits of extrapolating B to Workers:

- Workers count CPU per invocation in their own way: I/O wait is excluded, and the platform has its own
  accounting and enforcement.
- Node's process CPU includes work a Workers build would do differently or not at all: Fastify, pino
  logging, the `pg` protocol and garbage collection.
- The native addon in E6 cannot run on Workers at all.
- PBKDF2 runs natively in both runtimes, but different libraries back it (OpenSSL in Node, BoringSSL in
  Workers).
- WASM runs on the same V8 engine, so the WASM figure is the most comparable, but it is still unmeasured
  on Workers.

### 7.3 Conclusion

| Question | Answer | Basis |
| --- | --- | --- |
| Can the **current implementation** run on Workers (Free or Paid)? | **No** | Directly tested: E1, E2, E4, E8 |
| Could a **migrated** implementation run on Workers **Free**? | **Unproven; high risk.** OWASP-grade hashing (WASM Argon2id ~77 ms in Node V8; PBKDF2 capped at 100k in production per reports) and a ~20 ms paper-entry path suggest the 10 ms limit would be exceeded. Not measured on Workers | Node benchmarks (B), community report on PBKDF2 |
| Could a migrated implementation run on Workers **Paid** ($5/month, not $0)? | Plausibly. The 30 s default CPU limit would not bind | Official limits (excerpt); untested |

- **Verdict for this phase:** not viable at $0. The current code is incompatible, and the migrated
  alternative is unproven against the Free CPU limit.
- Weakening password hashing to fit a CPU limit is not acceptable.
- To settle the question, deploy a minimal Worker on a Free account and read Workers' own CPU metrics.
  That needs founder approval to create an account and project.
- A Workers Paid migration would still need:
  - a new HTTP layer (Hono or Next route handlers), replacing Fastify and its plugins;
  - a Workers-compatible Argon2id (static WASM module);
  - migrations bundled as data;
  - Hyperdrive or direct TCP for PostgreSQL;
  - re-proving every security control.
- Migration complexity is **high**.

## 8. vinext versus OpenNext (tested on the actual app)

| | OpenNext (`@opennextjs/cloudflare` 1.20.18) | vinext 1.4.6 |
| --- | --- | --- |
| Maturity | More mature; "the safer, more proven option" (vinext README) | "Under active development … not yet a drop-in replacement"; production "with caution" (README) |
| Next.js | 15.5.29+ / 16.4.5+ (peer range) | Next.js 16.x only; Vite 8 |
| Build of SYNODOS web | **Succeeds**: 1.26 MiB gzip, under the 3 MiB Free limit. Warns: "Node.js middleware support is experimental … not officially maintained" | **Succeeds** after `vinext init --platform=cloudflare --cdn-cache=none --data-cache=none --image-optimization=none` (adds `vite.config.ts`, scripts). Route classification partly "unknown" |
| Gate + CSP in workerd | Redirect to `/staging-access`: OK. Nonce CSP: OK. API closed without access: OK. Wrong key denied; limiter works. **Correct key issues the cookie** | Gate did **not activate**: `.dev.vars` were not exposed as `process.env` under `vite preview`, so `/login` was served without the gate. Inconclusive, but it shows environment plumbing differs |
| After access | **500** (`TypeError … reading 'parse'` in OpenNext's Node-middleware handler) on `/login` and `/api/*`. The experimental path breaks the real proxy | Not reached |
| API (Fastify) | Cannot run inside either (E2). Embedded mode depends on a runtime `import()` of a file path, which has no meaning on Workers | Same |

**Verdict:** neither can host SYNODOS unchanged. OpenNext is closer for the web tier, but our Next 16
`proxy.ts` hits its experimental Node-middleware path, which failed in test. vinext is not production-grade
by its own statement. Do not migrate.

## 9. Fastify compatibility

- **Node.js servers (Vercel Functions, Netlify Functions, Render, containers):** compatible. The current
  serverless handler uses `inject()` with no `listen()` and is tested.
- **Cloudflare Workers:** incompatible. The router uses `new Function`, which workerd forbids (E2), and
  that is independent of the Node compatibility flags.
- **Smallest secure alternative if Workers were ever required:**
  1. Replace the HTTP layer only, keeping domain, services and SQL.
  2. Port the hooks one by one: proxy secret, CSRF, session, rate limit, security headers.
  3. Re-run the full integration suite through the new adapter.
  4. Estimated effort: several days. It is not justified while Workers Free is CPU-blocked anyway.

## 10. Hyperdrive and PostgreSQL

| Topic | Assessment | Label |
| --- | --- | --- |
| Value | Pools and caches connections at Cloudflare's edge in front of an existing PostgreSQL. It **does not replace** PostgreSQL | Official (excerpt) |
| Free allowance | 100,000 queries per day. A paper trade issues ~20–40 queries, so this is fine for a small beta | Official (excerpt) + Estimate |
| Semantics | Transaction-mode pooling. Our code already supports `DATABASE_POOL_MODE=transaction` (no session state; role-level `statement_timeout`) | Verified (repo), Official (excerpt) |
| Prepared statements | `pg` uses unnamed statements by default; we do not use named prepared statements. Compatible with transaction pooling (PgBouncer test 122/122) | Verified (CI) |
| Supabase or Neon behind Hyperdrive | Supported as ordinary PostgreSQL; TLS to origin | Official (excerpt); untested |
| Migrations | Must not run through Hyperdrive or a transaction pooler (advisory lock). Our CLI forces session mode from the workstation | Verified (repo) |
| Does it solve SYNODOS's problem? | No. Connection management is already solved by Supavisor or PgBouncer; Workers' CPU and Fastify blockers remain | Assessment |

## 11. Alternative hosting comparison

| Provider | Permanent $0? | Card / billing | Commercial on free? | Runs Node + Fastify + Next 16? | Sleep / limits | Label |
| --- | --- | --- | --- | --- | --- | --- |
| **Vercel Hobby** | Yes | No card | **No** (personal, non-commercial) unless Vercel confirms | Yes (implemented) | Cron 1×/day | Official (excerpt) |
| **Netlify Free** | Yes (300 credits per month) | No card (re-verify) | "Deploy commercial projects … on the Free plan" (official launch post); current ToS not re-read | Next.js via Netlify's adapter on Node functions; Fastify should work (Node). **Not tested** | Team **paused** when credits run out (no charge); deploys and compute consume credits | Official (excerpt), community reports of stuck pauses |
| **Cloudflare Workers Free** | Yes | No card | No restriction found (not confirmed) | **No** (E1, E2, E4, E6, E7) | 10 ms CPU | Tested |
| **Render Free** | Web service yes; Postgres **expires after 30 days** | No card for free | Not re-verified (the earlier decision record noted a restriction) | Yes | Spins down after 15 min idle; ~1 min cold start; free DB has no backups | Official (excerpt) |
| **Railway** | $5 one-time trial (30 days), then $1 per month credit | Verification at signup | — | Yes | Credit-bound | Official (excerpt): not a permanent host |
| **Fly.io** | No (legacy free plans retired Oct 2024; short trial) | **Card required** | — | Yes | — | Third-party consistent; official page not read |
| **Google Cloud Run** | 2M requests per month free | **Billing account required** (GCP), so a card | — | Yes (container) | Scale to zero | Official (excerpt): fails the no-card rule |
| **Koyeb** | 1 free instance (0.1 vCPU, 512 MB), scales to zero after 1 h | Contested ($29 hold reported Feb 2026) | Not found | Yes | — | Conflicting third-party: excluded |

Nigeria and West Africa:

- No provider above restricts Nigerian users in what was read.
- The latency path is Lagos → eu-west-1 (Supabase) and the host's function region. Keep both in Europe.
- Vercel functions should be pinned to an EU region; Netlify defaults to a US region unless configured.
- This is an **assessment, not measured.**

## 12. Security audit

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| S1 | **Medium** (confirmed) | The staging-gate attempt limiter was **per instance**. With N warm instances (Fluid compute, Workers isolates) the effective cap was N×5 per client and N×20 overall, and it reset on cold start. The key is ≥ 256-bit random, so guessing stayed infeasible; the gap was defence-in-depth and abuse control | **Fixed in this branch:** shared PostgreSQL counter (`POST /internal/staging-gate/attempt`, reuses the 0011 slots). Fails closed. Mutation-checked tests |
| S2 | **Low** (confirmed) | The browser-facing `/api/[...path]` proxy would forward any future `/internal/*` API route (protected by the proxy secret, which the proxy itself adds) | **Fixed:** `/api/internal/*` is refused except the bearer-authenticated trigger (unit + E2E) |
| S3 | Low (potential) | The gate activates only on `APP_ENV=staging`. A hosted deploy mis-set to `APP_ENV=production` would run without the gate. The API then still demands production settings (TLS `verify-full`, secure cookies), so this is a misconfiguration path, not a bypass | Open. Recommend that the first deploy checklist asserts `APP_ENV=staging`; the readiness workflow already checks `ACCESS_REQUIRED` daily |
| S4 | Low (potential) | A new runtime might not expose environment variables as `process.env` (vinext preview did not), leaving the gate **off**. Relevant only to any migration | Documented; any migration must include gate E2E |
| S5 | Info | Session cookie: `__Host-`, HttpOnly, Secure (enforced when deployed), SameSite=Lax. CSRF: custom header + Origin match; the API grants no CORS | Verified (code + tests) |
| S6 | Info | SQL: no string-interpolated queries found (`grep`); all parameterised | Verified (static check) |
| S7 | Info | Tenant isolation, IDOR, report-before-submission and paper-only invariants are covered by existing integration tests (cross-tenant tests) | Verified (suite 128/128) |
| S8 | Info | Proxy secret compared with `timingSafeEqual` after a length check (leaks length only); the cron bearer is compared via SHA-256 digests | Verified (code) |
| S9 | Info | Dependencies: `pnpm audit`: **no known vulnerabilities** | Verified (23 Nov) |
| S10 | Info | Password hashing argon2id (m=19 MiB, t=2, p=1); bounded concurrency and queue | Verified (tests) |
| S11 | **Low** (confirmed, revision 2) | **Slot collisions could shorten a long window.** Buckets use different windows: auth 1 min, gate 15 min. A gate bucket landing in a live slot opened by a 1-minute bucket lost its count when that minute ended, so the "collision is stricter, never weaker" property did not hold. With a trusted client-IP header, an attacker holding an IPv6 range can pick source addresses offline (~65k hashes) so that an auth bucket lands in the gate's global slot. That would give ~15× the global attempts. No practical effect on a ≥ 256-bit key | **Fixed:** a hit from a different bucket can only **extend** a live window (`GREATEST`). No migration. Deterministic collision test; mutation-checked |
| S12 | **Medium** (confirmed, availability) | **One client could drain the global gate budget (shared PostgreSQL layer).** Both counters were incremented on every attempt, so a single source sending 20 requests per 15 min blocked every new tester | **Fixed in the shared layer:** the global bucket counts an attempt only while the client is within its own limit, so draining it takes ≥ 4 distinct clients. API test; mutation-checked. The local first layer had the same flaw: see S16. The residual risk is in §12.3 |
| S14 | **Medium** (confirmed, revision 3) | **Operator reset CLI was not environment-scoped.** It would reset gate buckets in any database given through `DATABASE_URL`, including production | **Fixed:** exact `APP_ENV === 'staging'` check **before** configuration is loaded and before any pool exists. Production, local, test, unset and unrecognised values exit 3 with a safe message ("Nothing was changed"; no URL or secret). A second check runs after validation. Tests spawn the real CLI: 6 refusals with **zero** connections to a counting listener; the real DB is unchanged (no counter update, no audit); staging passes the guard, is validated, then connects. Mutation-checked (6 tests fail) |
| S15 | **Medium** (confirmed, revision 3) | **Reset and audit were not atomic.** The counter updates and the audit insert ran as separate statements on a pool. If the audit failed, the reset stood unaudited | **Fixed:** `withTransaction` (one `PoolClient`) for every update, the `current_user` read and the audit insert. Real-PostgreSQL failure injection with owner-installed triggers: a failing 2nd counter update rolls back the 1st, with no audit; a failing audit insert rolls back all 3 updates and the call rejects. Colliding bucket untouched. Mutation-checked (2 tests fail without the transaction) |
| S16 | **Medium** (confirmed, availability, revision 3) | **The local first-layer limiter could still be drained by one client.** `createAttemptLimiter` added to the instance's global count before checking the client's own limit, so one source sending 20 requests to one warm instance refused new testers routed there | **Fixed:** the same rule as the shared layer (an over-limit client does not count globally). The overflow bucket keeps the per-key limit, its over-limit attempts do not count globally, and memory stays bounded (≤ maxKeys + 1). Deterministic tests (drain, cross-client cap, window reset, overflow); mutation-checked (3 tests fail). The earlier test asserted the old behaviour and was changed deliberately |
| S17 | Low (confirmed, revision 3) | **Audit attribution overstated.** The reset was described as audited "by operator", but the schema (`actor_type` USER/SYSTEM, `actor_id` uuid) cannot represent a non-user operator, and the CLI has no individual authentication | **Fixed (truthful attribution, no migration):** actor SYSTEM, `actor_id` null. Metadata `initiatedVia: cli:admin:staging-gate-reset`, `databaseRole` (server-reported `current_user`: the shared runtime role, not a person) and `attribution: "operator-initiated; not individually authenticated"`. `entity_type` `staging_gate`, `correlation_id` printed to the operator, who records it with their name in the ops log. No IPs, keys, secrets or tokens. Docs no longer claim individual attribution |
| S13 | Info | Staging-access copy said "restricted to the SYNODOS founder", which did not match the invited-tester design | **Fixed** (page copy + E2E assertion) |

The gate answer to each question in the brief:

- **Global limiting:** now yes, via the shared counter.
- **Resets across instances:** no.
- **Key randomness:** ≥ 43 base64 characters and 10 distinct characters enforced.
- **Timing:** SHA-256 then constant-time XOR.
- **Logs:** the key is never logged or forwarded.
- **Brute force:** infeasible.
- **Replay:** the token is an HMAC with expiry; replay within its TTL is equivalent to holding the cookie,
  and rotating the secret revokes all tokens.
- **Coverage:** pages via `proxy.ts`, API via the route handler. Static assets (`/_next/static`) are
  public by design and contain no data.
- **Errors:** generic.

No hosting candidate requires weakening a control. Cloudflare would require re-implementing them.

### 12.1 Embedded-mode gate verification (revision 2)

**Why it had not been tested:**

- In embedded mode the web tier and the API share **one** environment. `APP_ENV=staging`, which the gate
  needs, therefore also switches on the API's deployed-mode validation.
- The earlier manual run was refused by that validation, correctly:
  `Invalid configuration: DATABASE_SSL: TLS is required outside local/test; COOKIE_SECURE: Secure
  cookies are required outside local/test; WEB_ORIGIN: WEB_ORIGIN must be https outside local/test`.
- It was not a module-resolution or import failure: the module loaded and its initialisation refused
  the configuration.
- The HTTP-mode gate stack works only because its separate API process runs with `APP_ENV=test`.
- `playwright.config.ts` therefore excluded the gate spec from the embedded run.

**What was built:** nothing in the validation was relaxed. A test fixture supplies what staging requires:

- a per-run throwaway CA (`scripts/e2e/embedded-staging-tls.sh`);
- PostgreSQL TLS turned on with that CA (CI: inside the service container), with the app connecting
  `verify-full`;
- a local HTTPS edge that plays the platform's role (terminates TLS, overwrites `X-Forwarded-For`);
- two `next start` instances, each with the API in-process, in the exact staging environment of the
  matrix: no owner credential, no API URL, no `COOKIE_SECURE` override.

The suite is `playwright.embedded-staging.config.ts` (`pnpm --filter @synodos/web
test:e2e:embedded-staging`), run as a new step of the existing CI E2E job.

**Result: 8/8 passed locally.**

| # | Test | Proves (brief items) |
| --- | --- | --- |
| 1 | Instances in staging config; readiness green; **every runtime-role DB session is TLS** (`pg_stat_ssl`) | Real configuration, embedded API |
| 2 | Pages without access → 303 to `/staging-access` (same https origin, no detail); API → 401 `ACCESS_REQUIRED`; page copy | 1, 2 |
| 3 | Wrong key denied, no cookie. Right key → `/login`. Cookie `__Host-`, HttpOnly, Secure, SameSite=Strict, Path=/, host-only, ~12 h, value ≠ key. Registration, `/markets`, `/api/auth/session` and `/api/markets` work; session cookie `__Host-`, Secure. Key absent from URLs, response headers and bodies, storage and DOM | 3–8, 11 |
| 4 | `/api/internal/staging-gate/attempt` (any case) → 404 even with access | 9 |
| 5 | Alternating A/B for one client: 5 denied, then limited on **both** instances. The correct key is refused once limited; another client gets in on the other instance | 12 |
| 6 | Counter table privileges revoked (a real DB error) → correct key refused on both instances (`e=unavailable`), no cookie. Grants restored → entry works | 10 |
| 7 | Global cap reached → a new client with the correct key is refused. The operator CLI (staging config, runtime role) resets it; audited; entry works; the alert is logged **exactly once** | §12.3 |
| 8 | Neither instance's server output contains the access key, proxy secret or cron secret. The logs do contain the counter route | 11 |

**Mutation check:** making the session route ignore the shared verdict fails tests 5 and 6.

**Test strategy, three distinct layers:**

| Layer | What it covers | Where |
| --- | --- | --- |
| HTTP-mode gate E2E | Gate on a web tier talking to a separate API over HTTP | `e2e/staging-gate.spec.ts`, 9 gate tests |
| Embedded-staging gate E2E | The target deployment shape: one build, API in-process, full staging configuration, two instances | `e2e-embedded-staging/`, 8 tests |
| Cross-instance counter integration | Route-level properties without a browser: concurrency, global cap, single-source drain, CSRF/proxy-secret requirements, DB failure, operator reset, collision semantics | `apps/api/test/stagingGateAttempt.test.ts` (9), `rateLimitStore.test.ts` (8), `stagingGateReset.test.ts` (12: transaction, attribution, collision, CLI boundary) |
| Local first layer | In-memory per-instance limiter: drain, cross-client cap, window reset, overflow | `apps/web/test/stagingGate.test.mjs` |

**What remains untested:**

- real Vercel packaging and platform headers;
- Supabase's real certificate chain and Supavisor;
- Vercel's real `x-forwarded-for` behaviour (the local edge only emulates it).

These are first-deploy checks: runbook §5 and checklist P1–P16.

### 12.1a Revision 3 re-assessment of the complete gate

| Property | Status | Evidence |
| --- | --- | --- |
| One over-limit client cannot drain the **local** global allowance | Holds | Unit tests (S16), mutation-checked |
| One over-limit client cannot drain the **shared** global allowance | Holds | API test (S12), mutation-checked |
| Switching instances does not bypass the limit | Holds | Embedded-staging E2E (A/B alternation); API cross-instance tests |
| A database failure denies access | Holds | Embedded E2E (privileges revoked → `unavailable`); API test (5xx) |
| The operator reset has no HTTP route | Holds | No route registered; `/api/internal/*` → 404 (unit + E2E) |
| The operator reset is staging-only | Holds | CLI spawn tests (S14), embedded E2E refusal |
| The reset and its audit event commit together | Holds | Failure-injection tests (S15) |
| The global alert is logged once per window | Holds | Embedded E2E (exactly one per window) |
| An ordinary tester cannot reset counters | Holds | The reset needs the runtime DB credential; no endpoint exists |
| Existing access cookies survive a new-entry lockout | Holds by design | Cookie verification never consults the counters (HMAC + expiry only) |

**Residual denial of service (not eliminated):**

- an attacker with ≥ 4 distinct client IPs per 15 minutes can still block **new** entries, globally and
  per instance;
- if the platform does not overwrite the client-IP header, rotation is cheaper;
- mitigations: alert, operator reset, platform rules (unverified on Hobby), invitation pacing.

### 12.2 Shared rate-limit store review (revision 2)

| Question | Finding |
| --- | --- |
| Live buckets, 30-tester beta | Auth routes (5 routes, 1-min windows, per IP), reconcile (2, 1 min) and gate (client buckets, 15 min, plus global and shared). Upper bound if 30 testers on ~2 IPs each all act within a window: ~300 auth + ~62 gate + 2 ≈ **364**. Realistic: tens (**estimate**) |
| Collisions | The chance that a given bucket shares a slot with another live one is k/65,536: ≤ 0.56 % at the upper bound. Expected colliding pairs ≈ k²/131,072: ≈ 1 at the upper bound, ≈ 0.05 at 80 |
| Effect of a collision | Shared count, so a premature limit for both buckets (availability, never a bypass). The window can only be extended (S11 fix) |
| Hot spot | The global gate bucket is one fixed slot. The fixed bucket set was checked by reasoning: a fixed collision would only make the gate stricter |
| Growth | Bounded at 65,536 rows (≈ 6 MB). Expired slots are reused; nothing is deleted |
| Atomicity | One `INSERT … ON CONFLICT DO UPDATE` per counter (row lock on conflict). Proven by 25 concurrent increments → exactly 1..25, and 12 parallel gate attempts across two instances → exactly 5 allowed |
| Client-IP trust | `trustedClientIp` is set only after the proxy-secret check (instance-level `onRequest`, before route limits). A browser cannot set `x-synodos-client-ip` (not forwarded). With `TRUSTED_CLIENT_IP_HEADER` on a platform that does **not** overwrite it, clients could rotate fake IPs: the per-client limit weakens, and the global cap still holds. That is the reason the global cap exists |
| Migration needed? | **No.** Both fixes (S11, S12) are query and route logic |

### 12.3 Global lockout (denial of service) assessment (revision 2)

**Threat:** anyone who can reach `/staging-access` can send wrong keys and fill the global budget (20 per
15 min). New testers are then refused, even with the correct key.

**Bounds after the S12 fix:**

- It takes at least 4 distinct client IPs per 15 min. That is easy with an IPv6 range or a botnet;
  without a trusted IP header there is only one shared client key.
- Testers who already hold an access cookie (12 h) are **not affected**.
- SYNODOS accounts and data are unaffected.

**Why the global cap stays:**

- Against a ≥ 256-bit key, brute force is infeasible either way.
- The cap is the only limit that holds when client IPs can be rotated or spoofed. It bounds database work
  and log volume.

**Trade-off:** availability of *new* entries during an attack, in exchange for a hard cap on attempts.
This is acceptable for a small closed beta where testers enter at most about twice a day.

**Mitigations:**

| Mitigation | Status |
| --- | --- |
| One-source drain prevented, shared layer (S12) and local layer (S16) | **Implemented, tested** (API, unit, mutation) |
| Clear retry message ("Too many attempts. Wait and try again later.") and a `Retry-After` header | Implemented (existing) |
| Alert: one `staging_gate.global_limit_reached` warn log per window (no IPs, no key) | **Implemented, tested** (E2E test 7) |
| Operator reset `pnpm --filter @synodos/api admin:staging-gate-reset [ip …]`: staging-only (S14), runtime DB credential from the workstation, no HTTP route, reset and audit in one transaction (S15), system-recorded and operator-initiated (S17; correlation id for the ops log) | **Implemented, tested** (API with real PostgreSQL, CLI spawn tests, embedded-staging E2E) |
| Platform rate limit or challenge in front of `/staging-access/session` (e.g. Vercel Firewall rules or Attack Challenge Mode) | **Not verified** for Hobby; check before the first deploy |
| Successful entries also count (all attempts are counted before the comparison) | Accepted. A cohort kickoff of more than 20 new entries in 15 minutes would hit the cap: stagger invitations or reset |

## 13. GitHub governance

| Item | Finding | Label |
| --- | --- | --- |
| `docs/ops/github-main-ruleset.json` | Matches the workflow job names exactly. It requires a PR (0 approvals), thread resolution, the three checks (strict), no force-push and no deletion. No bypass actors | Verified (repo) |
| Plan rule | Rulesets work on private repos with **GitHub Pro**, Team or Enterprise; on Free only for public repos | Official (excerpt, GitHub docs) |
| Current plan | **Not visible** to this integration (`GET /user` returns no `plan` field). App token has `administration=read` | Verified |
| Protection state | `GET /branches/main/protection` → 404 "Branch not protected"; `GET /rulesets` → `[]`. This shows only that protection is **not enabled**. It says nothing about plan eligibility | Verified |
| ~~Plan inference~~ | **Withdrawn (revision 2).** The earlier draft read the 404 as a sign that Pro might be active. That was not valid evidence | — |
| Student Developer Pack | Includes GitHub Pro at no charge while a verified student (school email or documents; re-verification reported). It **may** be available to the founder, but whether it has been applied for or is active is unknown | Official (excerpt); unverified for this account |
| Status | Repository **private**; `main` **unprotected**; account plan **not independently verified**; **no ruleset applied** | Verified |

Founder verification:

1. github.com → profile menu → **Settings → Billing and licensing** (shown as "Billing and plans" on
   some accounts). Note the current plan: Free or Pro.
2. If you are eligible as a student, check **education.github.com** → *Benefits*. It shows whether the
   Student Developer Pack is approved or pending; if not applied, apply with proof of current
   enrolment.
3. Only if the plan shows **Pro** (or higher): Repository → **Settings → Rules → Rulesets → New ruleset
   → Import a ruleset** → `docs/ops/github-main-ruleset.json` → review → **Active**. Then verify:
   `gh api repos/Flux-web3/Synodos/rulesets --jq '.[] | [.name, .enforcement] | @tsv'`.
4. Otherwise, keep the procedural control ([branch-protection.md](branch-protection.md) §5). Do not
   change visibility.

## 14. Email and domain

| Capability | In code | Needed for a closed beta? |
| --- | --- | --- |
| Password reset | Fails closed (503) when no transport; operator-assisted link (`admin:reset-link`, audited, single-use, 30 min) | Required; operator path is acceptable for ≤ ~30 known testers (**Assessment**) |
| Email verification on registration | Not implemented | Not required behind the access gate (testers are invited) |
| Login and security alerts, trade reports, notifications | Not implemented | Deferrable to commercial launch |

Providers:

- Resend Free (3,000 per month, 100 per day) needs a verified domain; we have none.
- Mailjet (200 per day) and Brevo historically allow a **single verified sender address**. But a third
  party sending "from" a `gmail.com` address cannot sign as gmail.com, so DMARC alignment fails and
  delivery is unreliable. The gmail.com DMARC record was not checked here because `dig` is unavailable.
- MailerSend Free requires your own domain beyond its trial domain.

Findings:

- **No verified $0 option sends reliable transactional email to arbitrary recipients without owning a
  domain.** The label is Official (excerpt) plus Assessment.
- **Domain:** `*.vercel.app` (or `*.netlify.app`) is sufficient for hosting. A domain becomes necessary
  only for email, which is a spending decision.
- Do not reuse FortaFlow's Resend key (unchanged).

## 15. Workload and free-tier capacity (estimates)

**Measurement (corrected in revision 2):**

- The whole test database was about **14 MB**. Most of that is schema, catalogs and empty or near-empty
  objects; both empty-ish FortaFlow projects also report 14 MB.
- The table space of the trade-path tables was about **1.34 MB**. Those tables are decisions, report
  versions, orders, report events, reports, order events, fills and ledger entries; the database held
  **28 paper trades (reports)**.
- 1.34 MB ÷ 28 ≈ **48 KB per trade** (decimal units). The 28 trades did **not** use 14 MB.

**Scenarios** (starting size 14 MB; Supabase Free allowance 500 MB, so ~486 MB of headroom):

| Scenario | Testers × sessions/day | Requests/day | Paper trades/day | Growth/day | Growth/30 days | Time to 500 MB |
| --- | --- | --- | --- | --- | --- | --- |
| Low | 5 × 1 | ~300 | 10 | ≈ 0.48 MB | ≈ 14 MB | ≈ 1,000 days (~33 months) |
| Medium | 15 × 2 | ~2,400 | 60 | ≈ 2.9 MB | ≈ 86 MB | ≈ 170 days (~5.6 months) |
| High | 30 × 3 | ~11,000 | 200 | ≈ 9.6 MB | ≈ 288 MB | **≈ 51 days (~1.7 months)** |

(The earlier "~5 months for High" was wrong; ~5–6 months is the Medium scenario.)

**Measurement limitations.** The estimate extrapolates linearly from 28 trades. Real usage can differ
because of:

- per-table page and index overhead, which is large for small tables and may overstate per-trade cost;
- test rows that are not trades (more decisions and orders than reports);
- growth outside trades: sessions, audit events, settings, and the rate-limit table (bounded at ≈ 6 MB);
- retention: nothing is deleted, and append-only tables only grow;
- vacuum bloat and future features (forecasts, research artefacts).

**This is an initial estimate, not a guaranteed capacity.** Measure `pg_database_size` weekly during a
beta.

Assumptions:

- about 60 requests per session (page loads trigger the layout session check plus 2–4 API calls);
- each user's peak hour holds about half the daily traffic.

What runs out first:

- **Supabase database size:**
  - the High scenario reaches 500 MB in **~1.7 months**, the Medium in ~5.6 months;
  - mitigation: periodic synthetic data reset (staging data may be reset), and a size alarm in the
    runbook;
  - the Free plan goes read-only above 500 MB, which fails closed: writes refused, no charges.
- **Supabase pausing:** low risk during an active beta, but a risk between cohorts. The runbook already
  covers warning emails.
- **Vercel Hobby:** request volumes are far below typical Hobby allowances. Exact Hobby function quotas
  were not re-read this session (fetch blocked).
- **Netlify:** credits are the binding limit; deploys also consume credits. Must be measured before use.
- **Cloudflare Free:** not applicable to the current code (§7.3). For a migrated build, the 10 ms CPU
  limit per request is the expected binding constraint rather than requests per day. That is unmeasured.
- **GitHub Actions:** CI takes about 18–20 min per run on private Free (2,000 min per month), so about
  100 runs per month.

Background work:

- Reconciliation is request-triggered plus a daily cron. It is idempotent (`FOR UPDATE SKIP LOCKED`).
- No permanent worker is needed for paper trading.
- Report generation is synchronous inside the entry transaction (report-before-submission), so it cannot
  be deferred.
- Research or LLM jobs (future) would need a queue or worker. That is a post-beta decision.

## 16. Support enquiry drafts

See [provider-enquiries.md](provider-enquiries.md):

- §1 Vercel;
- §2 Supabase;
- §3 Cloudflare (only if Path B ever considers Workers Paid).

**None has been submitted.**

## 17. Ranked hosting decision matrix

| Rank | Option | Commercial permission | Free sustainability | Card | Next.js | Fastify | PostgreSQL / pooling | Security architecture | Background | Email | Domain | Reliability | Migration | Overall |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Local-only staging (Path C)** | Not applicable (no third-party host) | Permanent | None | Tested | Tested | Tested | Preserved | Timer | Console only | None | Founder's machine | None | **Recommended now** |
| 2 | **Vercel Hobby + Supabase Free (Path A)** | **Unresolved** (both) | Permanent / conditional (pausing) | No | Implemented and tested (embedded) | Tested | Supported (Supavisor, emulated) | Preserved | Request + daily cron | Blocked | Optional | Good (managed) | **Low** (done) | **Adopt if written confirmations are positive and a slot is freed** |
| 3 | **Netlify Free + Supabase or Neon Free (Path B candidate)** | Documented permitted (older official post); **re-verify current ToS** | Conditional (credits; pause when exhausted) | No (re-verify) | Documented, untested | Documented (Node), untested | Supported (TCP) | Expected preserved; untested | Scheduled functions (verify) | Blocked | Optional | Unknown | **Medium** (packaging, cron, config) | **Fallback; verify before ranking higher** |
| 4 | Cloudflare Workers Free | Not found restricted; unconfirmed | Permanent | No | OpenNext: builds, but runtime 500 with our proxy | **Unsupported (tested)** | `pg` works; Hyperdrive | Would need re-implementation | Cron triggers | Blocked | Optional | — | **High** | **Not viable at $0** |
| 5 | Render Free + external DB | Not re-verified | Web permanent; DB 30 days | No | Yes | Yes | Yes | Preserved (launcher) | Timer while awake | Blocked | Optional | Poor (15 min spin-down) | Low | Excluded by founder; poor for testers |
| 6 | Railway / Fly.io / Cloud Run / Koyeb | — | Trial or credits | Card or billing (most) | Yes | Yes | Yes | Preserved | Yes | Blocked | Optional | Good | Medium | **Fails the $0 / no-card rule** |

## 18. Recommended architecture (for approval)

| Element | Recommendation |
| --- | --- |
| Hosting provider | **Now:** none for external testers (local-only). **Target:** Vercel (one project, embedded API), conditional on written Hobby confirmation. Otherwise Netlify after verification. Otherwise a founder spending decision |
| Database | Supabase PostgreSQL in a separate SYNODOS organisation, conditional on written Free-plan confirmation and a freed slot. Alternative: Neon Free (code-compatible; terms to verify) |
| Application architecture | Unchanged: Next.js 16 + in-process Fastify API (embedded mode) |
| API execution model | Node.js serverless functions (no `listen()`), memoised init, fail-closed startup |
| Rate limiting | PostgreSQL shared store (0011) for API routes **and** the staging gate (this branch) |
| Background processing | Request-triggered reconcile + daily platform cron (+ optional `pg_cron`). No permanent worker during the beta |
| Email | None. Operator-assisted reset links; honest UI. Email is a later spending decision (domain + provider + DPA) |
| Domain | None (`*.vercel.app`) |
| GitHub governance | Confirm the plan. If Pro is active, import the ruleset; otherwise the procedural control |
| Sustainable free capacity | Roughly 15 active testers (Medium) for ~5.6 months, or 30 heavy testers (High) for ~1.7 months before a data reset (estimate, §15), subject to platform confirmations |
| Remaining risks | Provider terms (unresolved), Supabase pausing between cohorts, no managed backups, no self-service recovery, unverified first deploy (packaging, TLS, pooler) |
| Conditions before deployment | (1) written Vercel answer or approved Pro; (2) written Supabase answer; (3) founder pauses a project of their choosing; (4) separate SYNODOS org; (5) checklist P1–P16 passes on the real project; (6) smoke test incl. gate; (7) encrypted backup and restore drill; (8) testers informed |

## 19. Migration plan (only if Path B is chosen)

1. **Verify before building** ($0, no account):
   - re-read Netlify's current Terms and credit pricing;
   - confirm no card;
   - confirm Next.js 16 support and Node 22 functions;
   - confirm scheduled functions on Free;
   - confirm the EU function region.
2. **Local build spike:**
   - Netlify Next.js adapter build of `apps/web` with the API bundle included (equivalent of
     `outputFileTracingIncludes`);
   - run the full E2E suite against `netlify serve` (or equivalent).
3. **Config:** add `netlify.toml` (build order, included files, scheduled reconcile, function region).
   Keep `vercel.json`; both can coexist.
4. **Security:**
   - re-run the gate E2E (S4);
   - confirm the client-IP header semantics on Netlify (`x-nf-client-connection-ip`);
   - set `TRUSTED_CLIENT_IP_HEADER` accordingly.
5. **Risk:** credits pause the whole team when exhausted. Measure deploy and compute credit use in week 1.
6. **Rollback:** none needed (nothing deployed); the Vercel configuration remains.

## 20. Risks and unresolved questions

1. Vercel Hobby eligibility for a company-owned, pre-revenue closed beta: **unresolved**.
2. Supabase Free eligibility for a hidden-backend SaaS with non-Supabase end users: **unresolved**.
3. The Supabase paused-project restore window: 90 days (docs) versus 1 year (earlier founder note):
   **conflict**.
4. Which FortaFlow project serves Production and which Preview: **inferred**.
5. GitHub plan / Pro entitlement: **not verified** (the earlier inference was withdrawn).
6. Netlify current terms, credit consumption and Next 16 support: **unverified**.
7. Cloudflare Free commercial terms: **unconfirmed**. Irrelevant while the current code is incompatible.
8. GitHub plan / Student Developer Pack status: **unverified** (§13). No ruleset was applied.
9. Global gate lockout during an attack (§12.3): mitigated, not eliminated. A platform-level rule is
   unverified for Hobby.

## 21. Changes in this branch

**Code (commit `9805c04`):**

- shared gate attempt counter: API route, web session route, `hitBucket()` helper;
- `/api/internal/*` blocking;
- "temporarily unavailable" notice.

**Rollback:** revert the commit. There is no migration, and the gate falls back to the in-memory limiter.

**Code, revision 2 (commits `3fc27aa` and the follow-up):**

- embedded-staging gate E2E (fixture, CI step);
- staging-access copy;
- global-limit alert log;
- audited operator reset CLI;
- S11 collision-window fix;
- S12 global-drain fix.

**Rollback:** revert the commits. There is no migration.

**Docs:**

- this file;
- [provider-enquiries.md](provider-enquiries.md);
- dated notes in [staging-architecture-decision.md](staging-architecture-decision.md),
  [../staging-readiness.md](../staging-readiness.md), [../security.md](../security.md),
  [branch-protection.md](branch-protection.md), [ADR-014](../adr/014-zero-cost-staging-topology.md) and
  [../implementation-log.md](../implementation-log.md).
