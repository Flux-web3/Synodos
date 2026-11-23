# Staging architecture decision record — zero-cost (input to DEC-011)

**Binding constraint (founder, 23 Nov 2026):** the initial staging environment and the current development
phase must cost **exactly $0**. The earlier paid scenarios (about $33, $40, $59, $138 and $247 a month)
are **withdrawn and out of scope**. None of them is required, and none is being requested.

**Status:**

- The recommendation is final from engineering. **DEC-011 remains the founder's decision.**
- Nothing was provisioned, no account or project was created, and no card was added anywhere.

**Engineering record:** [ADR-014](../adr/014-zero-cost-staging-topology.md).

**Sources:**

- Vendor pages were reached through web search on 22–23 Nov 2026. Direct fetches of vendor domains are
  blocked in this environment, so figures come from search-indexed excerpts of the official pages linked in
  §8.
- Confidence is marked per row. **Re-verify every limit on the vendor's own page at setup time.** Free
  tiers change without notice.

## 1. What the application needs (fixed by the code, not negotiable for hosting)

| Need | Where | Consequence for a host |
| --- | --- | --- |
| A **Node server** for Next.js 16 | `apps/web/src/proxy.ts` (per-request nonce CSP), `(app)/layout.tsx` (server-side session check), `app/api/[...path]/route.ts` (runtime proxy adding `INTERNAL_PROXY_SECRET`) | Static hosting cannot run any of the three. Disabling them would weaken CSP and auth, which is forbidden |
| A long-running **Node process** for the API | Fastify 5 with an in-process reconciler (`RECONCILE_INTERVAL_MS`) and an in-memory rate limiter | Serverless per-request runtimes don't fit without a rewrite |
| **PostgreSQL 15+** with a non-superuser owner and a separate runtime role | Migrations 0001–0010; startup privilege checks | Any provider that allows SQL-created roles with an owner holding CREATEROLE |
| **TLS** to the database | `DATABASE_SSL=verify-full` | Provider certificate must chain to a public CA or a downloadable CA |
| **No secrets in the browser** | `server-only` env; no `NEXT_PUBLIC_*` | Unchanged on any host |

## 2. Options compared (all at $0)

| Criterion | **1. Render Free single service + Neon Free** (recommended) | 2. Cloudflare Pages/Workers Free + Render Free API + Neon or Supabase Free | 3. Render Free (2 services: web + API) + Neon Free | 4. Render Free single service + Supabase Free | 5. **Local-only** staging (fallback) |
| --- | --- | --- | --- | --- | --- |
| Monthly cost | **$0** | $0 | $0 | $0 | $0 |
| Setup cost | $0. Two free accounts (Render, Neon) | $0. Three accounts | $0. Two accounts | $0. Two accounts | $0 |
| Card required | **No** for either (Render free services, Neon Free: no card; *high*) | No (Cloudflare Free) | No | No | No |
| Overage billing possible | **No.** Neon suspends compute at quota. Render suspends free services when hours run out. *Keep both accounts card-free* | Workers Free rejects requests over quota | No | Supabase Free: "you will not be charged on the Free Plan"; restricts on overage | None |
| Works with current code | **Yes**, verified locally (§4). New files only: launcher + scripts | **No.** Static export removes the proxy, nonce CSP and server session checks. OpenNext on Workers Free hits 10 ms CPU/request and a 3 MB gzipped bundle; Cloudflare itself says SSR/auth commonly uses 10–20 ms | Yes, but the **API must be public**: free services cannot receive private-network traffic | Yes | Yes |
| Code changes | None to app logic. Added: launcher, email capability, argon2 concurrency bound | A frontend rewrite. Rejected under "no core rewrite" | None | None | None |
| Limits | Render: 512 MB, 0.1 CPU, 750 instance-h/workspace/month, spin-down after 15 min idle. Neon: 100 CU-h/project/month, storage cap per plan page, 5 GB public transfer, scale-to-zero after 5 min | Plus Workers CPU and bundle limits | Two services share 750 h | Supabase: 500 MB DB, 5 + 5 GB egress (org), **paused after 7 days without activity** | Laptop only |
| Cold start | One. Render resumes in up to about a minute (*indicative*). Neon resumes in well under a second (*indicative*) | Several | **Two chained** (web, then API) | One. Supabase is not scale-to-zero, but pauses weekly if unused | None |
| Persistence | Neon storage is persistent. Render has no disk; none is needed | — | Same as 1 | Persistent; pause/restore within 90 days | Local |
| Backups | **Our own encrypted `pg_dump`** (§5). Neon's short instant-restore window is a bonus, **not relied on** | — | Same as 1 | **None on Free.** Our own `pg_dump` | Our own `pg_dump` |
| Security | **API unreachable from the internet** (loopback). Owner credential never on the host. No Data API by default | Larger surface | API public; protected only by the proxy secret | Extra **Data API** surface. Lockdown verified in emulation only; real-project verification outstanding | Not reachable by anyone else |
| Terms for internal pre-release testing | **Owner review needed** (§6): Render calls the tier for personal projects and prototypes and its AUP bars "unauthorized commercial purposes"; Neon Free terms do not explicitly address commercial use | Cloudflare Free permits this use (*medium*) | Same as 1 | Supabase Free: no explicit restriction found (*low confidence*) | No provider terms |
| Upgrade pressure | Low. Cold starts and the 7-day absence of email are the felt costs. Each upgrade is a config change behind a new spending decision | — | — | Weekly pause | No shared URL |

**Also considered and rejected:**

- **Render Free PostgreSQL:** expires 30 days after creation, which means deletion and data loss.
- **Vercel Hobby:** its terms restrict use to personal or non-commercial projects. It is excluded by
  instruction.
- **Netlify, Koyeb and Fly.io free offers:** not evaluated to the same depth. Fly.io requires a card.
  Option 1 meets every rule, so there is no reason to add a third vendor.

## 3. Decision rules applied

| Rule | Option 1 |
| --- | --- |
| Lowest complexity that works | One service and one database; one deploy unit |
| Exactly $0, no card-backed overage | Yes. Both providers suspend rather than bill; no card on either account |
| Works with the current code | Yes (§4) |
| Preserves security | Yes. Stronger in one respect: the API is no longer internet-facing. No control was weakened |
| No core rewrite | Yes |
| Fallback if no safe option exists | Option 5 (local-only) stays fully supported |

**Recommendation: Option 1.**

- **Option 4 (Supabase Free)** is the documented database fallback if Neon is unavailable in the chosen
  region. Before any traffic it requires
  [supabase-security-verification.md](supabase-security-verification.md) on a real project.
- **Option 5 (local-only)** applies if the founder concludes that the providers' terms do not cover
  internal pre-release testing.

## 4. Verified locally (evidence, 23 Nov 2026)

| What | How | Result |
| --- | --- | --- |
| **Neon-compatible privileges** | `scripts/db/neon-emulation-test.sh` builds Neon's role shape on an empty PostgreSQL 16 cluster: `neon_superuser` (CREATEDB, CREATEROLE, BYPASSRLS, REPLICATION, plus `pg_read_all_data` and `pg_write_all_data`); a **non-superuser** owner `neondb_owner` (member, with CREATEDB and CREATEROLE) owning the database. It then runs, as that owner: `create-app-role.sql`, migrations 0001–0010 twice, `verify-lockdown.sql`, `verify-runtime-negative.sql`, and the **full API integration suite** | **PASS:** 10 migrations, then 0 on re-run; lockdown OVERALL PASS; 15/15 refusals; 97/97 integration tests. Now a CI step |
| Emulation finding | CREATEROLE is a role **attribute**, and attributes are not inherited through membership. The owner must hold it directly, as Neon's owner does. The emulation now matches | Documented; no code change needed |
| **Console-created role is rejected** | A role made a member of `neon_superuser` (as Neon's console does) is used as the runtime | `verify-lockdown.sql` FAILs R4, R5 and R6. The API startup check reports four problems (DELETE fills, UPDATE report versions, order quantity, position owner), so a deployed server would refuse to start |
| **Single-service launcher** | `APP_ENV=staging` against the emulated Neon DB with TLS | `/api/health/ready` returns 200 through the public port. The API listens on 127.0.0.1:4000 only. The web process holds **0** `DATABASE_*` variables. It refuses to start with `DATABASE_MIGRATION_URL` set or with `API_ORIGIN` overridden. If the API is killed, the whole unit stops. SIGTERM shuts down cleanly |
| **Memory** within 512 MB | Pages, API calls and a burst of 20 concurrent logins | Peak RSS: API 127 MB, web 132 MB, launcher 41 MB (about 300 MB). Before bounding argon2id concurrency, eight concurrent logins alone took the API to 169 MB |
| **Email honesty** | API tests and E2E | Deployed console mailer is `deliverable=false`. `GET /auth/capabilities` returns `{passwordResetEmail:false}`. The reset request returns 503 for known and unknown addresses alike, creates no token, writes no audit row and sends no mail (mutation-checked). The UI shows "not available in this environment" and never "a reset link has been sent" |
| **Backup and restore** | `backup-encrypted.sh` → `restore-encrypted.sh` into a fresh database | Encrypted file contains no plaintext markers. Restore passes lockdown (including new R7) and 15/15 runtime refusals. Row counts match on 7 core tables. A restore over a non-empty target is refused |
| Backup finding | `pg_restore --no-privileges` left `apply_app_grants()` executable by PUBLIC. The runtime negative suite caught it; the owner-side lockdown did not | **Migration 0010** (the function re-revokes itself). **Check R7** added. Regression test mutation-checked |

**Not verifiable without real free projects (owner action):**

- Neon's actual role attributes and `pg_hba`.
- Render's build and start environment.
- Cold-start durations.
- Render's client-IP header behaviour.
- Neon TLS `verify-full` against its real certificate chain.

## 5. Zero-cost data protection (no managed backups or PITR are claimed)

- **Backup:** `scripts/db/backup-encrypted.sh` streams `pg_dump --format=custom` into `age` with a
  **public-key** recipient. Plaintext never touches disk; the backup machine never holds the decryption
  key. Run it from the owner's workstation.
- **When:** weekly, and **before every migration**.
- **Retention:** keep the last 4 weekly files plus the pre-migration files for 30 days, on the owner's
  encrypted disk, with one copy on offline storage. Nothing is uploaded to a paid service.
- **Restore:** `scripts/db/restore-encrypted.sh` takes an empty target and refuses a non-empty one. It
  verifies the `.sha256`, restores in a single transaction, re-applies grants and runs the lockdown. Then
  run `verify-runtime-negative.sql` with the runtime credential.
- **Manual export:** users can export their own reports as CSV and JSON already.
- **What is lost:** there is no point-in-time recovery. The worst case is a loss back to the last backup.
  This is acceptable for synthetic data in internal staging only.

## 6. Provider terms and card limitations (owner to confirm before creating accounts)

| Provider | What was found | Risk | Action |
| --- | --- | --- | --- |
| Render | The pricing page describes the free/Hobby tier as for **personal projects and prototypes**. The terms grant a licence for the customer's **own use**. The AUP prohibits reselling and **unauthorized commercial purposes** | **Medium:** internal, unpublished pre-release testing of one's own product reads as own-use prototyping, but it is not explicitly addressed | Founder reads the current Terms and AUP. If unsure, choose Option 5 or ask Render support in writing |
| Neon | Free plan: no card, no overage, suspension at quota. Commercial use not explicitly addressed in the excerpts found | Low–medium | Founder reads the current Neon terms |
| Both | A card added later could enable paid usage or upgrades | Spending | **Never add a payment method** to the Render workspace, the Neon org or the GitHub account during this phase. If one already exists, remove it first or use a fresh card-free workspace |
| Resend | The only key is named "FortaFlow" and belongs to another project | Project separation | **Not used.** No SYNODOS mail provider in this phase |

## 7. Internal staging is not production

| Property | Internal staging (this decision) | Production (future; separate decision and spend) |
| --- | --- | --- |
| Users | Founder and invited internal testers; synthetic data | External users |
| Availability | Cold starts; suspension at free quotas is acceptable | Always-on, monitored, paged |
| Data protection | Manual encrypted logical backups | Managed backups and PITR, tested restores |
| Email | **Disabled**; password reset unavailable | Verified sender domain, DPA, verification emails |
| Rate limiting | One shared bucket until the client-IP header is verified | Per-client and shared store |
| Release | Procedural control ([branch-protection.md](branch-protection.md) §5) | Enforced branch protection |

## 8. Sources (search-indexed; re-verify at setup)

- **Render:**
  [free instances](https://render.com/docs/free),
  [private network: free services can send but not receive](https://render.com/docs/private-network),
  [pricing](https://render.com/pricing),
  [Blueprint spec: pre-deploy is paid-only](https://render.com/docs/blueprint-spec),
  [terms](https://render.com/terms),
  [AUP](https://render.com/acceptable-use)
- **Neon:**
  [plans](https://neon.com/docs/introduction/plans),
  [roles and `neon_superuser`](https://neon.com/docs/manage/roles),
  [database access](https://neon.com/docs/manage/database-access),
  [pricing](https://neon.com/pricing)
- **Supabase:**
  [pricing](https://supabase.com/pricing),
  [backups](https://supabase.com/docs/guides/platform/backups),
  [Data API exposure change](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)
- **Cloudflare:**
  [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- **Vercel:**
  [terms](https://vercel.com/legal/terms)
- **Render client IP (community, indicative):**
  [feedback thread](https://feedback.render.com/features/p/send-the-correct-xforwardedfor),
  [community](https://community.render.com/t/c-clientip-always-returns-127-0-0-1/3086)
