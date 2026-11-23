# Phase 2: hosting compliance, $0 infrastructure, security and closed-beta readiness

**Date:** 23 November 2026. **Baseline:** `main` at `ffc99cf` (PR #3 merge). Post-merge CI run
45219185508 passed on that SHA.

**Status:** this is an assessment and a recommendation, **not an approved decision**. DEC-011 stays open.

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
2. **Cloudflare Workers Free cannot run SYNODOS. This is tested, not assumed.**
   - Fastify's router compiles code with `new Function()`, and Workers forbid that.
   - The native Argon2 addon cannot load.
   - Every OWASP-grade password hash takes 13–98 ms of CPU against a 10 ms limit.
   - A paper-trade request uses about 20 ms of CPU even without hashing.
   - Workers Paid would fix the CPU limit, but it is not $0 and it still needs an API rewrite.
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
5. **Security:** one Medium finding fixed in this branch. The staging-gate attempt limiter was per
   instance; it is now a shared PostgreSQL counter and internal API paths are blocked at the proxy. No
   Critical or High findings. `pnpm audit`: 0 known vulnerabilities.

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
| **Conflict:** [staging-architecture-decision.md](staging-architecture-decision.md) records "up to 1 year" (founder correction, Nov 2026) | Repository doc | **Conflicting official sources**: plan on 90 days until confirmed |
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

### 7.2 Experiments (local, wrangler 4.167.0 / workerd, `nodejs_compat`, no deployment)

| # | Experiment | Result | Label |
| --- | --- | --- | --- |
| E1 | Bundle the **real** API (`apps/api/dist/serverless.js`) as a Worker | Builds (619 KiB gzip) only after adding deps. **Fails at startup:** `TypeError: Invalid URL string` from `import.meta.url` (migrations directory, `createRequire`). `@node-rs/argon2` falls back to its WASI build, which needs `new Worker()` and runtime-fetched WASM | Tested (local) |
| E2 | Minimal Fastify 5.12 + cookie + helmet + rate-limit in a Worker | **Fails:** `EvalError: Code generation from strings disallowed` in find-my-way `_compileCreateParamsObject` (`new Function`) when the not-found route is registered. **Fastify cannot start on Workers** | Tested (local) |
| E3 | `pg` 8.23 over Workers TCP sockets to local PostgreSQL | **Works.** Connect, parameterised numeric query, BEGIN/COMMIT. Role-level `statement_timeout` (10 s) visible | Tested (local) |
| E4 | `hash-wasm` Argon2id in a Worker | **Fails:** `WebAssembly.compile(): Wasm code generation disallowed by embedder`. It would need a static `.wasm` module import | Tested (local) |
| E5 | PBKDF2 100k / 600k in local workerd | Works locally. Production reportedly caps at 100k; not testable without deploying | Tested (local), production unknown |
| E6 | CPU cost on this host (Xeon 2.1 GHz, median of 5) | Argon2id (m=19 MiB, t=2): **native 13.1 ms**, **WASM 77.2 ms**; PBKDF2-SHA256 **100k 15.6 ms**, **600k 97.7 ms** | Tested (local) |
| E7 | CPU per API request (warm Node, real app, median of 4) | register 19.0 ms, login 22.8 ms, **paper entry + report 20.5 ms**, markets 8.6 ms, portfolio 6.1 ms, report detail 5.9 ms, session 1.4 ms | Tested (local) |

### 7.3 Conclusion

- On **Workers Free**:
  - the HTTP framework cannot run (E2);
  - password hashing at OWASP parameters cannot fit in 10 ms with any available primitive (E6);
  - the core paper-trade write exceeds 10 ms on its own (E7);
  - weakening password hashing to fit is not acceptable.
- **Not viable at $0.**
- On Workers Paid ($5/month, not $0), the limits fit. It would still need:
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

## 13. GitHub governance

| Item | Finding | Label |
| --- | --- | --- |
| `docs/ops/github-main-ruleset.json` | Matches the workflow job names exactly. It requires a PR (0 approvals), thread resolution, the three checks (strict), no force-push and no deletion. No bypass actors | Verified (repo) |
| Plan rule | Rulesets work on private repos with **GitHub Pro**, Team or Enterprise; on Free only for public repos | Official (excerpt, GitHub docs) |
| Current plan | **Not visible** to this integration (`GET /user` returns no `plan` field). App token has `administration=read` | Verified |
| Indirect signal | `GET /branches/main/protection` returns **404 "Branch not protected"**. Accounts without the entitlement are widely reported to get a 403 "Upgrade to GitHub Pro…" instead. This **suggests** Pro-level features are available (possibly through the Student Developer Pack) | **Inference, medium confidence**: not verified |
| Student Developer Pack | Includes GitHub Pro at no charge while a verified student. It needs a verified enrolment (school email or documents); reported annual re-verification | Official (excerpt) |
| Action taken | **None.** Eligibility is inferred, not confirmed, and the app cannot write administration settings | — |

Founder steps:

1. Check Settings → Billing and plans (Pro, or "GitHub Education").
2. If Pro is active, import `docs/ops/github-main-ruleset.json` (Settings → Rules → Rulesets → Import)
   and verify with `gh api repos/Flux-web3/Synodos/rulesets`.
3. Otherwise the procedural control ([branch-protection.md](branch-protection.md) §5) remains.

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

Basis:

- measured per-request CPU (E7);
- measured storage, about 48 KB per paper trade including audit trail and indexes (28 trades used
  1.34 MB of table space in the test DB);
- assumed usage patterns.

| Scenario | Testers / sessions per day | Requests per day (est.) | Paper trades per day | DB growth per month |
| --- | --- | --- | --- | --- |
| Low | 5 × 1 | ~300 | 10 | ~15 MB |
| Medium | 15 × 2 | ~2,400 | 60 | ~90 MB |
| High | 30 × 3 | ~11,000 | 200 | ~290 MB |

Assumptions:

- about 60 requests per session (page loads trigger the layout session check plus 2–4 API calls);
- each user's peak hour holds about half the daily traffic.

What runs out first:

- **Supabase:** 500 MB is reached after ~5 months in the High scenario. Mitigation: periodic synthetic
  data reset (staging data may be reset).
- **Supabase pausing:** low risk during an active beta, but a risk between cohorts. The runbook already
  covers warning emails.
- **Vercel Hobby:** request volumes are far below typical Hobby allowances. Exact Hobby function quotas
  were not re-read this session (fetch blocked).
- **Netlify:** credits are the binding limit; deploys also consume credits. Must be measured before use.
- **Cloudflare Free:** the binding limit is the **10 ms CPU per request** at any volume (E7). Requests
  per day would not bind.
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
| Sustainable free capacity | ~15–30 invited testers for several months (estimate, §15), subject to platform confirmations |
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
5. GitHub plan / Pro entitlement: **inferred**, not verified.
6. Netlify current terms, credit consumption and Next 16 support: **unverified**.
7. Cloudflare Free commercial terms: **unconfirmed**. Irrelevant while it is technically blocked.

## 21. Changes in this branch

**Code (commit `9805c04`):**

- shared gate attempt counter: API route, web session route, `hitBucket()` helper;
- `/api/internal/*` blocking;
- "temporarily unavailable" notice.

**Rollback:** revert the commit. There is no migration, and the gate falls back to the in-memory limiter.

**Docs:**

- this file;
- [provider-enquiries.md](provider-enquiries.md);
- dated notes in [staging-architecture-decision.md](staging-architecture-decision.md),
  [../staging-readiness.md](../staging-readiness.md), [../security.md](../security.md),
  [branch-protection.md](branch-protection.md), [ADR-014](../adr/014-zero-cost-staging-topology.md) and
  [../implementation-log.md](../implementation-log.md).
