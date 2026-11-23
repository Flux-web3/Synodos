# Staging cost model (estimates, not quotes)

**Status:** estimate prepared 22 Nov 2026. **No account, trial, subscription or payment method was
created.**

**Method:** prices come from search-indexed excerpts of the official vendor pages linked below. Direct
fetches were blocked by this environment's network policy. Taxes, currency conversion and usage overages
are excluded. **Re-check every figure on the vendor page before approving spend.**

## 1. Unit prices used

| Item | Price (USD) | Source | Confidence |
| --- | --- | --- | --- |
| Vercel Pro | $20 / developer seat / month, incl. $20 usage credit; viewer seats free | [vercel.com/pricing](https://vercel.com/pricing), [plans](https://vercel.com/docs/plans) | High |
| Vercel Hobby | $0. **Personal or non-commercial use only** (ToS); content may be used for AI training | [terms](https://vercel.com/legal/terms) | High. Excluded for SYNODOS |
| Render workspace Hobby | $0 | [render.com/pricing](https://render.com/pricing) | Medium |
| Render workspace Pro | $25 / month flat (replaced Professional at $19/member) | [changelog](https://render.com/changelog/updated-plans-for-render-workspaces) | Medium |
| Render web service Starter | $7 / month (0.5 CPU, 512 MB); Free spins down after 15 min idle | [nodejs hosting](https://render.com/hosting/nodejs), [free](https://render.com/docs/free) | High |
| Render background worker (smallest paid) | assumed $7 / month, same instance pricing as web | [pricing](https://render.com/pricing) | **Assumption** |
| Render Postgres basic-256mb | $6 / month + $0.30 / GB-month storage; 100 connections | [pricing](https://render.com/pricing), [compute plans](https://render.com/docs/compute-plans) | Medium |
| Render Postgres basic-1gb | $19 / month + storage | same | Medium |
| Render PITR | Included with paid instances: 3-day window (Hobby workspace), 7-day (Pro+) | [changelog](https://render.com/changelog/added-point-in-time-recovery-to-all-paid-database-instances) | Medium |
| Supabase Pro | $25 / month incl. $10 compute credit (covers Micro) | [supabase.com/pricing](https://supabase.com/pricing) | High |
| Supabase compute Small | $15 / month (net +$5 after the credit) | same | High |
| Supabase PITR | $100 / month per 7 days of retention; not covered by the spend cap | [PITR usage](https://supabase.com/docs/guides/platform/manage-your-usage/point-in-time-recovery) | High |
| Supabase IPv4 add-on | ~$4 / month (older changelog). **Not needed** with the session pooler | [connecting](https://supabase.com/docs/guides/database/connecting-to-postgres) | Low |
| Resend Free | $0; 3,000 emails/month, **100/day** | [resend.com/pricing](https://resend.com/pricing) | High |
| Resend Pro | $20 / month for 50,000 emails | same | High |
| GitHub (private-repo rulesets / protection) | Requires a paid GitHub plan for user-owned private repos. **Price not verified here** | github.com/pricing | Unverified |

## 2. Scenarios

### S1 — Minimal internal staging (recommended architecture B)

| Item | Monthly |
| --- | --- |
| Vercel Pro, 1 seat | $20.00 |
| Render Hobby workspace | $0.00 |
| Render API, Starter | $7.00 |
| Render Postgres basic-256mb + 1 GB storage | $6.30 |
| Worker | $0 (the reconciler runs inside the API until WP4) |
| Mail: none, or Resend Free | $0 |
| **Total** | **≈ $33.30 / month · ≈ $400 / year** |

- Backup and recovery: PITR, 3-day window, included. A logical `pg_dump` drill is free.
- Assumptions: 1 developer seat, < 1 GB data, internal traffic only, single API instance.
- Upgrade triggers:
  - a second developer (+$20);
  - a 7-day PITR need (Render Pro workspace, +$25);
  - the WP4 worker (+$7).

### S2 — Recommended staging after WP4 (architecture A, the Notion default, or B with a worker)

| Item | A: Supabase | B: Render PG |
| --- | --- | --- |
| Vercel Pro, 1 seat | $20 | $20 |
| Render workspace | $0 (Hobby) | $0 (Hobby) |
| Render API, Starter | $7 | $7 |
| Render worker, Starter | $7 | $7 |
| Database | Supabase Pro $25 (Micro included) | basic-256mb $6.30 |
| Resend Free | $0 | $0 |
| **Total** | **≈ $59 / month · ≈ $708 / year** | **≈ $40.30 / month · ≈ $484 / year** |

Backup and recovery:

- **A:** Supabase daily backups only; no PITR.
- **B:** 3-day PITR.

The earlier owner estimate of about $77/month assumed a Render Pro workspace ($25 now, previously
$19/member). That is only needed for a 7-day PITR window, more members, or Pro-workspace features.

### S3 — Higher-reliability staging (rehearsal for a private beta)

| Item | Monthly |
| --- | --- |
| Vercel Pro, 2 seats | $40 |
| Render Pro workspace (7-day PITR on Render PG; team features) | $25 |
| Render API, Standard (assumed ~$25; verify) | $25 |
| Render worker, Starter | $7 |
| Database A: Supabase Pro $25 + Small compute +$5 + PITR 7 days $100 | $130 |
| — or B: Render basic-1gb $19 + 5 GB storage $1.50 (PITR 7 days included) | ($20.50) |
| Resend Pro (only if > 100 emails/day) | $20 |
| **Total** | **≈ $247 / month (A) · ≈ $137.50 / month (B)** |

Annualised: about $2,964 (A) or $1,650 (B).

- One-time costs: none required by any vendor. A custom domain and DNS are optional and not costed.
- Upgrade triggers: external users (private beta), or more than one API instance. Running more than one
  API instance also requires a shared rate-limit store, which is not costed here.

## 3. Risks of relying on free tiers

| Free tier | Failure mode for SYNODOS |
| --- | --- |
| Vercel Hobby | ToS breach for commercial use; AI-training clause; no team access |
| Render Free web | Spins down after 15 min; cold starts; 750 h/month cap; may restart anytime. This hides reconciler and readiness behaviour |
| Render Free Postgres | **Deleted** 30 days + 14 days after creation; no PITR |
| Supabase Free | Paused after 1 week idle; no backups or PITR; 500 MB. Restore drills are impossible |
| Resend Free | 100 emails/day cap; sender-domain setup and DPA review still required |

## 4. Approval required before any spend

The founder must:

- choose DEC-011 Option A or B;
- approve the S1 or S2 monthly budget;
- approve creating vendor accounts (Vercel team, Render workspace, Supabase organisation) and adding a
  payment method;
- separately, approve the GitHub plan if branch protection on the private repository needs it.
