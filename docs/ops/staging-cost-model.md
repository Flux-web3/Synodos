# Staging cost model — exactly $0 (binding)

**Constraint (founder, 23 Nov 2026):** the initial staging environment and the current development
phase cost **$0**.

- The paid scenarios in the previous version of this file (S1/S2/S3, about $33–$247 a month) are
  **withdrawn**. They are not needed, not recommended and not awaiting approval.
- **No account, trial, subscription or payment method was created.**

Figures come from search-indexed vendor pages (22–23 Nov 2026). **Re-check them on the vendor's page
before creating each free account.**

## 1. Bill of materials

| Item | Plan | Monthly cost | Card required | What happens at the limit |
| --- | --- | --- | --- | --- |
| Web + API host | Render **Free** web service (one) | **$0** | No | Service suspended until the next month (no charge) |
| Database | Neon **Free** project | **$0** | No | Compute suspended until the next month; no overage billing |
| Source and CI | GitHub Free, private repository | **$0** | No | Actions stops at the 2,000-minute quota while no payment method/budget exists |
| Email | **None** (hosted email disabled) | **$0** | — | Password reset by email unavailable; the UI says so |
| Domain | **None.** Use `*.onrender.com` | **$0** | — | — |
| Monitoring | Render and Neon dashboards, `/api/health/ready`, a daily GitHub Actions health check | **$0** | — | — |
| Backups | `pg_dump` + `age` on the owner's machine | **$0** | — | — |
| **Total** | | **$0.00** | **No card anywhere** | |

## 2. Free allowances that matter, and the budget against them

| Allowance | Figure (re-verify) | SYNODOS usage | Headroom |
| --- | --- | --- | --- |
| Render instance-hours | 750 per workspace per month, counted only while running | One service. Maximum 24 h × 31 days = **744 h** even if never idle; typical internal use is far less because of the 15-minute spin-down | Fits. **No other free service may run in this workspace** |
| Render memory / CPU | 512 MB / 0.1 CPU | Measured peak about 300 MB (web + API + launcher, 20 concurrent logins) | About 200 MB. CPU makes cold start and argon2id slow, which is acceptable |
| Render bandwidth / build minutes | Per the free page (third-party figures of 5 GB / 500 min are **unverified**) | Small: one tester, about 1–3 MB per page view; about 5–8 min per build | Watch the Render usage page |
| Neon compute | 100 CU-hours per project per month; free compute runs at ≥ 0.25 CU, so about **400 awake hours** | Awake only while the Render service is awake (the reconciler queries every 30 s). Sleeps 5 min after the service stops | Fits unless Render stays awake more than about 13 h/day. **Never run a keep-alive pinger** |
| Neon storage / transfer | Per plan page (recorded: about 1 GB/project storage, 5 GB public transfer) | Synthetic data: tens of MB | Ample |
| GitHub Actions | 2,000 min/month (private repo, Free) | About 15–17 min per CI run (3 jobs + Neon emulation), about 1 min/day health check | About 100 CI runs/month |

## 3. Card and overage policy

- **Do not add a payment method** to Render, Neon or GitHub during this phase. A card turns a hard stop into
  a possible charge, and some providers then offer one-click upgrades.
- **Do not start trials,** and do not use a trial as though it were a free tier.
- **No domain, no paid email.** The Resend account's only key belongs to FortaFlow and **must not be
  reused**. No SYNODOS Resend key or account is created in this phase.
- If any provider page shows that a feature used here now requires payment, **stop and fall back to
  local-only staging**. That fallback is option 5 in [staging-architecture-decision.md](staging-architecture-decision.md).
  Do not pay.

## 4. Features knowingly sacrificed at $0

| Sacrificed | Effect | Mitigation |
| --- | --- | --- |
| Always-on instance | First request after 15 min idle waits up to about a minute | Accept (internal use). No keep-alive pinging |
| Managed backups / PITR | Restore only to the last manual backup | Weekly and pre-migration encrypted `pg_dump` with tested restore ([runbook](staging-operations-runbook.md) §3) |
| Hosted email | No password reset, no verification emails | Clear UI notice. Testers re-register synthetic accounts |
| Private API service | — | **Improved instead:** the API binds loopback inside the same service |
| Pre-deploy migrations | Migrations are a manual owner step | Release procedure ([runbook](staging-operations-runbook.md) §4). The server refuses to start on drift |
| Enforced branch protection (private repo on Free) | Protection may not be enforced | Procedural release control ([branch-protection.md](branch-protection.md) §5) |
| Per-client auth rate limit | All users share one bucket until the client-IP header is verified on Render | Fails safe (lock-out, not bypass). Verify per the runbook |
| Custom domain | URL is `*.onrender.com` | Acceptable for internal staging |

## 5. When cost might become necessary (future decisions, not requests)

Each of these is a separate founder decision, made later, with its own estimate at that time:

- external users;
- uptime requirements;
- email verification;
- PITR;
- concurrent testers beyond one rate-limit bucket.

None is needed for internal staging.
