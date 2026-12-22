# Hosting configuration — Vercel, database and worker

**Production deployment is BLOCKED** until every item of §7 is done. Checked on 22 Dec 2026. No Vercel setting was changed.

Labels: **[live]** read from the Vercel or GitHub account · **[docs]** official documentation · **[tested]** run locally ·
**[assumed]** not confirmed.

## 1. What Vercel does today

| Fact | Value | |
| --- | --- | --- |
| Project | `synodos`, team "My Personals", **Hobby** plan, connected to `Flux-web3/Synodos` | [live] |
| Build settings | no framework, Node 26.x, region `iad1`, built from the repository root | [live] |
| Variables | none | [live] |
| Deployments | 3, all failed with the same error: `main` (production), and two previews of `af6dc85` caused by a documentation push | [live] |
| Protection | Vercel login on everything **except the production domain** `synodos-eight.vercel.app` | [live] + [docs] |

**Which pushes deploy** ([docs](https://vercel.com/docs/git), [environments](https://vercel.com/docs/deployments/environments)):

| Event | Deployment |
| --- | --- |
| Push or merge to `main` | **production** |
| Push to **any other branch**, with or without a pull request | preview |
| Merging a PR into a branch other than `main` | preview of that branch |

- The two previews confirm the second row [live]. `main` as production branch is Vercel's documented default and matches the
  `main` deployment. The setting itself is not visible through the API used here, and a project's first deployment is always
  production, so check it once: **Settings → Environments → Production → Branch Tracking**.
- No official page mentions `[skip ci]` or a similar commit message. Do not rely on one.

## 2. Stopping deployments: Ignored Build Step

**Where:** Settings → **Build and Deployment** → Ignored Build Step ([docs](https://vercel.com/docs/project-configuration/project-settings)).

| Question | Answer |
| --- | --- |
| Exit code 0 | cancels the build; the deployment is marked `CANCELED` [docs] |
| Exit code 1 | builds [docs]. Other codes are not documented |
| Production and preview? | **both**, unless the command itself checks `VERCEL_ENV` [docs] |
| Is `exit 0` reliable? | for deployments started by Git: yes, by documented behaviour. Not tested on this project |
| What it does **not** stop | a manual **Redeploy** with "Use project's Ignore Build Step" unticked [docs]. For the CLI, deploy hooks and promotion the documentation does not say |
| Side effects | a cancelled deployment is still recorded and counts towards the quota (Hobby: 100 a day) [docs] |

The preset **"Don't build anything"** does the same without a command. A file in the repository can override the setting
(`ignoreCommand` in `vercel.json`); ours does not.

**Alternatives:** disconnecting Git (Settings → Git) stops all Git deployments and leaves no cancelled entries.
`git.deploymentEnabled: false` in `vercel.json` also turns them off, but it has to be on every branch.

**Order matters.** If the root directory is corrected first, the next push to `main` can publish the sign-in pages on a public
address, without the access gate and without a working API.

## 3. What must run, and where

| Part | Runs as | Can Vercel functions do it? |
| --- | --- | --- |
| Web pages and API | one Next.js project; the API runs inside it | yes |
| **Worker:** paper execution, settlement, evaluations, alerts, exits | its own always-on Node process: `node apps/api/dist/worker.js` | **no** |
| PostgreSQL 16+ | managed database | no |
| Migrations, backups, limits | the operator's computer; never Vercel | no |
| Stale-order sweep | web requests, plus one daily cron | yes, as a backstop |

**Proved with the packaged function [tested]** (Vercel's own builder run offline, the resulting files on local PostgreSQL):

| Setup | Paper order |
| --- | --- |
| `INTEL_PIPELINE_MODE=worker`, **no worker running** | 202 accepted, never filled, **expired** |
| `INTEL_PIPELINE_MODE=worker`, worker running | 202 accepted, filled within 2 s |
| `INTEL_PIPELINE_MODE=inline`, no worker | 201, filled at once |

**Why `inline` is not enough for hosting:** background work then runs only inside visitors' requests and makes them wait. It
starts at most once a minute per instance and stops at the 30 s limit. Without visitors nothing settles or evaluates: the daily
cron only sweeps stale orders. It is acceptable for a demonstration, not for a service.

**If the worker stops:** new orders expire unfilled; settlement waits safely and continues later. Nothing alerts anyone yet.

## 4. Vercel project settings (for later)

| Setting | Value |
| --- | --- |
| Root Directory | `apps/web`, with "Include files outside the root directory in the Build Step" on |
| Framework Preset | Next.js |
| Install, build, output | no overrides: `apps/web/vercel.json` supplies them |
| Node.js Version | 22.x |
| Function region | the database's region. Hobby allows one region [docs] |
| Deployment Protection | "All Deployments" until launch: it also covers the production domain and is on every plan [docs]. Test that the daily cron still works with it |

**Checked with Vercel CLI 69.7.0 `vercel build`, offline [tested]:** these settings build; functions use Node 22 and the 30 s
limit; the cron is registered.

**Defect found and fixed by that check:** the package contained the API's direct dependencies but not theirs, so **every API
call would have answered 502** (`Cannot find module 'pg-types'`). `apps/web/next.config.ts` now includes them, and
`e2e-embedded-staging/packaging.spec.ts` starts the API from the packaged files alone. `main` does not have the fix, so
**correcting the settings is not enough to host `main`.**

**Node version:** `package.json` can override the setting [docs]. The one in `apps/web` names no version. The root one says
`>=22.12`; the offline build still used 22 [tested]. Confirm it in the first real build log.

## 5. Variables

Full list, with sources: [staging-environment-matrix.md](staging-environment-matrix.md). Set them for **Production only**;
previews must never reach the real database. Generate every secret with `openssl rand`; never put one in the repository.

| Variable | Vercel | Worker |
| --- | --- | --- |
| `APP_ENV` | `staging` (turns on the access gate) | same |
| `DATABASE_URL` | `synodos_app`, transaction pooler, port 6543 | `synodos_app`, session pooler or direct, port 5432 |
| `DATABASE_POOL_MODE` | `transaction` | `session` |
| `DATABASE_POOL_MAX` | 2–3 | 5 |
| `DATABASE_SSL`, `DATABASE_SSL_CA_FILE` | `verify-full`, path of the CA file | same |
| `INTEL_PIPELINE_MODE` | **`worker`** | ignored: it always works |
| `INTERNAL_PROXY_SECRET` | secret | same value: it refuses to start without one |
| `WEB_ORIGIN`, `PUBLIC_WEB_URL` | `https://<production domain>` | same |
| `API_EMBEDDED_MODULE` | `../api/dist/serverless.js` [tested] | — |
| `RATE_LIMIT_STORE` | `postgres` | — |
| `TRUSTED_CLIENT_IP_HEADER` | `x-forwarded-for` | — |
| `CRON_SECRET`, `STAGING_ACCESS_SECRET` | secrets | — |
| `DATABASE_MIGRATION_URL` | **never** | **never** |

`APP_ENV=production` has no access gate, and accounts are open to anyone. Do not use it before a launch decision.

**Database** ([Supabase guide](https://supabase.com/docs/guides/database/connecting-to-postgres)): transaction pooler for
serverless; for an always-on process, a direct connection (IPv6) or the session pooler (IPv4). Supabase Free pauses after a week
without activity, allows 2 active projects, and has a default pool of 15 connections.

**Still missing in the code:** the database's CA certificate has to be a file inside both the Vercel package and the worker. It
can only be added once the database exists. The certificate is public, not a secret.

## 6. Where the worker can run

It needs one always-on process, no inbound traffic, Node 22, and 30 s to stop cleanly. Measured idle with the demo data: 73 MB of
memory (118 MB at start) and about 3 CPU-hours a month [tested].

| Option | Cost | Notes |
| --- | --- | --- |
| **Vercel Daemons** ([docs](https://vercel.com/docs/daemons)) | Hobby: free quota of 420 GB-hours, about **17 days a month** of one 1 GiB instance, then stopped. Pro: about $15–16 a month at list price, against $20 of included credit | **Public beta:** no SLA, and Vercel advises against beta products in full production. Production only. Needs a Dockerfile, not written yet |
| Render background worker ([pricing](https://render.com/pricing)) | from $7 a month | generally available; a free worker is not confirmed. The project currently excludes Render (ADR-014) |
| Fly.io machine ([pricing](https://docs.fly.io/about/pricing)) | from about $2.19 a month (256 MB) | needs a container image; memory is tight but above what was measured |
| A computer you own | $0 | everything stops when it does |

Vercel Queues and Workflows would mean rewriting the job system against their SDK. Not recommended: ours is tested.

**No free option found runs the worker for a whole month**, other than your own computer. That conflicts with the $0 rule and
is your decision.

## 7. Before any production deployment

| # | Requirement | State |
| --- | --- | --- |
| 1 | Deployments stopped (§2) | **not done** |
| 2 | Plan that permits the use ([terms](#8-commercial-use)) | open, owner |
| 3 | PR #11, including the packaging fix, merged with real CI | open |
| 4 | Dedicated database, runtime role, migrations, lockdown check ([runbook](staging-operations-runbook.md) §2) | missing |
| 5 | CA certificate added to the package | missing |
| 6 | Worker host chosen and running | missing |
| 7 | Settings of §4 and variables of §5 | missing |
| 8 | Alert when the worker stops, and a tested backup | missing |
| 9 | Smoke test on the real host: packaging, TLS, poolers, client address, cron | cannot start yet |

Then remove the Ignored Build Step and deploy one recorded, CI-green commit.

## 8. Commercial use

**Confirmed policy**

| Source | Text or fact |
| --- | --- |
| [Vercel Terms §4](https://vercel.com/legal/terms) (19 Oct 2026) | "You shall only use the Services under a Hobby plan for your personal or non-commercial use." Vercel may remove Hobby projects with or without notice |
| [Pro plan](https://vercel.com/docs/plans/pro-plan), [pricing](https://vercel.com/pricing) | $20 a month: one deploying seat and $20 of usage credit. Usage beyond that is billed; the default $200 budget only notifies unless you switch on the hard limit |
| [Pro trial](https://vercel.com/docs/plans/pro-plan/trials) | 14 days or its usage limits; without a payment method it returns to Hobby |
| [Release phases](https://vercel.com/docs/release-phases) | beta products: no SLA; not recommended for full production |
| [Supabase Terms](https://supabase.com/terms) | use for "internal business purposes", not to be made available to third parties. No ban on commercial use of the Free plan was found |

**Changed since our November assessment:** the fair-use page no longer contains a definition of "commercial usage" or its
examples. The restriction itself is still in the Terms.

**Not confirmed by any official page**
- Whether a product without revenue, or a closed beta, is "commercial". A forum reply from March 2025 says a prototype is fine
  until you "charge or intend to charge users". That is not a ruling.
- Whether Supabase counts a product built on it as "available to third parties".

**Our reading (an assumption, not legal advice):** SYNODOS is company-owned and meant to be sold, so Hobby is not a safe basis
for hosting it, even before revenue. Use Pro, or get a written answer ([draft enquiry](provider-enquiries.md)).
