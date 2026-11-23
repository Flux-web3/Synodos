# Staging architecture decision record (input to DEC-011)

**Status:** recommendation only. **DEC-011 is Open and awaiting the founder's decision.** Nothing was
provisioned.

**Sources:** vendor documentation and pricing pages, reached through web search on 22 Nov 2026. Direct
page fetches of supabase.com, render.com and vercel.com were blocked by this environment's network
policy, so figures come from search-indexed excerpts of the official pages linked below. **Re-verify
every figure at approval time.**

## 1. Fixed parts (identical in every option)

| Component | Choice | Why |
| --- | --- | --- |
| Web | Vercel | Next.js host. The runtime `/api/*` proxy adds the proxy secret and the trusted client IP |
| API | Render web service, single instance | Fastify. The pre-deploy command runs migrations; the health check is `/health/ready` |
| DB access | `synodos_app` runtime role and a separate owner credential for migrations | Enforced at startup (WP1) |
| TLS | `verify-full` with the provider CA file | Production enforces it; recommended for staging |
| Network | `INTERNAL_PROXY_SECRET` on every API request; trusted client-IP header | WP1 and WP3 |
| Data | Synthetic only | DEC-015/017 open; data rights fail closed |
| Product scope | Observe + Paper | No venue connection or live path (identity audit) |

**Vercel plan:** **Pro, not Hobby.** Vercel's Terms of Service restrict Hobby to personal or
non-commercial use, and SYNODOS staging serves a commercial product. The Hobby terms also allow Vercel to
use content to train AI models.
([Terms](https://vercel.com/legal/terms), [Fair use](https://vercel.com/docs/limits/fair-use-guidelines), [Pricing](https://vercel.com/pricing))

## 2. Database options compared

| Criterion | A. Supabase PostgreSQL (Pro) | B. Render PostgreSQL (paid instance) | C. Free tiers (Supabase Free / Render Free PG) |
| --- | --- | --- | --- |
| Monthly cost | $25 Pro. It includes $10 compute credit, which covers a Micro instance ([pricing](https://supabase.com/pricing)) | basic-256mb ≈ $6 plus storage at $0.30/GB-month ([pricing](https://render.com/pricing), [compute plans](https://render.com/docs/compute-plans)) | $0 |
| Free-tier limits | Free: 2 projects, 500 MB, **paused after 1 week of inactivity**, **no backups or PITR** | Free PG **expires 30 days after creation** (14-day grace), then is deleted. One per workspace ([changelog](https://render.com/changelog/free-postgresql-instances-now-expire-after-30-days-previously-90), [free](https://render.com/docs/free)) | Unsuitable: data loss or pausing breaks the backup, restore and drift drills |
| Connections | Micro: 60 direct / 200 pooler clients. Supavisor **session mode on 5432 is IPv4**. Direct connections are IPv6 unless the IPv4 add-on is bought ([connecting](https://supabase.com/docs/guides/database/connecting-to-postgres), [compute](https://supabase.com/docs/guides/platform/compute-and-disk)) | basic-256mb: 100 connections. Private network to Render services | — |
| PostgreSQL compatibility | Standard PostgreSQL. SYNODOS uses no Supabase extensions (ADR-004) | Standard PostgreSQL | — |
| Migrations | Owner `postgres` via the session pooler, from the Render pre-deploy command | Default user from the pre-deploy command, over the private network | — |
| Backup / PITR | Daily backups on Pro. PITR is an add-on at **$100/month per 7 days** of retention ([PITR](https://supabase.com/docs/guides/platform/manage-your-usage/point-in-time-recovery), [backups](https://supabase.com/docs/guides/platform/backups)) | **PITR included on paid instances**: a 3-day window on the Hobby workspace, 7 days on Pro or higher ([PITR changelog](https://render.com/changelog/added-point-in-time-recovery-to-all-paid-database-instances), [backup article](https://render.com/articles/how-to-backup-and-restore-postgresql-databases)) | None |
| Restore | Dashboard restore; PITR restore with the add-on | Restore to a point in time. Cannot target the last 10 minutes | — |
| TLS | SSL enforcement setting. `verify-full` with the CA from the dashboard ([SSL](https://supabase.com/docs/guides/platform/ssl-enforcement)) | TLS on external URLs; private network for internal traffic. Certificate-verification details unverified | — |
| Data API exposure | **Yes, a product surface** (PostgREST/GraphQL). New tables in `public` are no longer auto-exposed: opt-in exposure has been enforced on all projects since 2026-10-30 ([changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)). SYNODOS also revokes all grants (0007–0009). **Verification on a real project is outstanding** | **None.** No HTTP data API exists, so the whole exposure class disappears | — |
| RLS / default privileges | `supabase_admin` default privileges **cannot be changed** by `postgres` ([KB](https://supabase.com/kb/troubleshooting/cant-change-the-default-privileges-of-supabase_admin-in-the-public-schema)). They are harmless only while SYNODOS never creates objects as `supabase_admin` (check L4/L5) | Plain PostgreSQL default privileges, which SYNODOS fully controls | — |
| Operational complexity | Higher: two vendors on the data path, pooler modes, an IPv4/IPv6 nuance, Data API lockdown | Lower: one vendor for the API and DB, private networking | — |
| Lock-in | Low for SYNODOS (no Supabase Auth, RLS or extensions in use) | Low | — |
| Security / compliance | An extra public attack surface (Data API, anon key) to keep locked. Strong platform tooling | Smaller surface. Fewer database-level platform features | Not acceptable |

## 3. Recommendation

**For internal technical staging, Option B (Render PostgreSQL, basic-256mb, paid) is recommended,**
with Option A as the benchmark alternative if the founder wants the Notion default exercised first.

Rationale:

1. **Security:** B has no Data API, so the one unverified high-severity class (R3/L2) does not exist on
   B at all.
2. **Cost:** B is about $6–7/month including 3-day PITR on the Hobby workspace. A costs $25, and PITR
   adds $100.
3. **Operational simplicity:** B keeps a single vendor and private networking for API ↔ DB. That also
   removes the Render ↔ Supabase latency question the Notion review asked to benchmark.
4. **Portability:** the schema is portable (ADR-004), so moving to Supabase later is a connection-string
   change plus running [supabase-security-verification.md](supabase-security-verification.md).

**This differs from the Notion default (Supabase).** The difference is deliberate and stated for the
founder's decision. The benefits that justified Supabase are Auth, RLS and managed tooling. Supabase Auth
was rejected under the owner's identity direction, and SYNODOS relies on grants rather than RLS. If the
founder prefers Option A, staging is still feasible on Supabase Pro once the verification package passes
on the real project.

## 4. Decision needed (founder)

| Option | Monthly estimate (staging) | What changes |
| --- | --- | --- |
| A: Vercel Pro + Render API + Supabase Pro | ≈ $52 (no PITR) | Run the Supabase verification package before any traffic |
| **B: Vercel Pro + Render API + Render PostgreSQL** (recommended) | **≈ $33** | Run the generic lockdown checks; no Data API checks needed |

Details and assumptions: [staging-cost-model.md](staging-cost-model.md).
