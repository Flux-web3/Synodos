# Staging cost model — exactly $0 (binding)

**Constraint (founder):** infrastructure spend is exactly **$0**. That rules out:

- payment cards;
- upgrades and trials;
- domains;
- paid email.

**Target:** one Vercel project, Supabase PostgreSQL and GitHub
([decision](staging-architecture-decision.md), [ADR-014](../adr/014-zero-cost-staging-topology.md)).

**Status:** nothing has been created, provisioned or deployed, and no card has been added.

## 1. Bill of materials at $0

| Item | Plan that would make it $0 | $0 today? | Blocker |
| --- | --- | --- | --- |
| Web + API (one Vercel project) | Vercel **Hobby** | **No, on terms.** Hobby is "non-commercial personal use only"; commercial use needs Pro | **B1**: founder decision |
| Database | Supabase **Free** | **No, on quota.** 2 active free projects across all orgs where you are Owner/Admin, and both are used by FortaFlow Org | **B2**: founder must select one existing project to pause (preferred; no deletion); separate SYNODOS org is for isolation only and does not add a slot |
| Source, CI | GitHub Free (private) | Yes: 2,000 Actions min/month; CI ≈ 18–20 min per run | — |
| Scheduled reconciliation | Vercel Cron (1/day on Hobby) or Supabase `pg_cron` | Yes (within B1/B2) | — |
| Email | None | Yes (disabled honestly) | Hosted recovery is operator-assisted |
| Domain | None (`*.vercel.app`) | Yes | — |
| Backups | `pg_dump` + `age` on the owner's machine | Yes | — |
| Monitoring | Vercel and Supabase dashboards, `/api/health/ready`, daily GitHub Actions check (inert until configured) | Yes | — |
| **Local-only staging** (working mode) | Your machine | **Yes, $0, no terms** | No external testers |

## 2. Free allowances that matter (once unblocked)

| Allowance | Figure (re-verify on the vendor page) | Effect |
| --- | --- | --- |
| Supabase database size | 500 MB; read-only above it | About 48 KB per paper trade (initial estimate): ~1.7 months to 500 MB at 200 trades/day, ~5.6 months at 60/day (phase2 assessment §15). Reset synthetic data as needed. The rate-limit table is bounded (≈ 6 MB maximum) |
| Supabase egress | 5 GB + 5 GB cached per org (shared with FortaFlow if the same org: **use a separate org**) | Small for a gated cohort |
| Supabase pausing | Free projects with low database activity for 7 days may be paused | Testers' traffic may keep it active. If paused, restore from the dashboard. Plan on a **90-day** restore window (conservative). ~~1-year restoration window~~ is *superseded/conflicting*: Supabase's docs (read 23 Nov 2026) say 90 days; an earlier note said up to 1 year. That conflict is unresolved and the question is in the Supabase enquiry (Q6). It is not confirmed in writing. Take an encrypted `pg_dump` before any pause |
| Supabase backups | None downloadable; no PITR on Free | Own encrypted dumps |
| Vercel function duration | Hobby maximum 300 s (an older page says 60 s); configured at 30 s | Fine |
| Vercel Cron | Once a day on Hobby | Request-triggered sweeps provide the 30 s cadence under traffic |
| GitHub Actions | 2,000 min/month | About 100 CI runs/month |

## 3. Card and overage policy

- **No payment method** on Vercel, Supabase or GitHub during this phase.
  - On Supabase Free the plan has no paid overage.
  - Adding a card would enable paid upgrades.
- **No trials**, and no trial treated as a free tier.
- **No domain, no paid email.** The Resend key named "FortaFlow" belongs to another project and **is not
  reused**.
- If any provider page shows that a needed feature requires payment: **stop**, stay on local-only, and
  report.

## 4. Features knowingly unavailable at $0

| Unavailable | Effect | Mitigation |
| --- | --- | --- |
| Hosted email (verification, reset) | No self-service recovery | Operator-assisted reset links (`admin:reset-link`); UI says email is unavailable |
| Managed backups / PITR | Restore only to the last manual dump | Weekly and pre-migration encrypted dumps; tested fail-closed restore |
| Sub-daily platform cron (Hobby) | Idle-period staleness up to 24 h | Request-triggered sweeps; optional `pg_cron` |
| Vercel Password Protection (paid) | — | App-level staging access gate (implemented) |
| Enforced branch protection (private repo, Free) | — | Procedural release control |

## 5. Future spending decisions (not requests)

These are separate founder decisions, each with its own estimate at the time:

- Vercel Pro, if the terms require it for testers;
- Supabase Pro (PITR, no pausing);
- a mail provider and domain;
- production.
