# Hosting — owner decision brief

**22 Dec 2026. Production deployment stays blocked.** Details and sources: [ops/hosting-configuration.md](ops/hosting-configuration.md).

## A. Now: stop accidental deployments (about a minute, free)

Every push to `main` starts a production deployment, and every push to any other branch starts a preview.

**Recommended:** Vercel → project `synodos` → Settings → Build and Deployment → Ignored Build Step → **"Don't build anything"**.
It covers production and previews, and you undo it the same way. Do not change the root directory before this.

| Decision | Options |
| --- | --- |
| A1. Stop deployments | **"Don't build anything"** (recommended), or disconnect Git |

## B. Later: production hosting (nothing to change yet)

| Decision | Recommendation | Why |
| --- | --- | --- |
| B1. Vercel plan | Pro ($20 a month), or Vercel's written permission for Hobby | the Terms limit Hobby to personal or non-commercial use |
| B2. Database | a dedicated project; free one of the two Supabase slots, or pay ($25 a month) | none exists; Supabase Free pauses after a week without activity |
| B3. Worker host | Vercel Daemons on Pro for staging; a generally available host for launch | the website cannot fill or settle by itself. Daemons are in beta |
| B4. The $0 rule | lift it, or stay local | no free option found keeps a worker running all month |
| B5. Region | the same for functions, worker and database | with 5 ms of delay, order throughput fell to about a tenth |

**Likely minimum:** $20 a month (Vercel Pro, with the worker inside its credit) if a free database slot is used; about $45
with Supabase Pro. List prices, before tax and extra usage. *Assumption:* the credit covers Daemons.

## C. Release decisions still open

Decided on 22 Dec 2026: ADR-005, `paper:exec`, `paper:settlement`. Still open: the proposition ceiling and approval to merge
([release handover](ops/build6-release-handover.md)). Merge and CI: [ops/build6-merge-runbook.md](ops/build6-merge-runbook.md).
