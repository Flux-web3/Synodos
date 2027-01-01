# Project audit

**31 December 2026, with the redesign brought up to date on 1 January 2027.** Repository, GitHub, Vercel, Supabase, Neon, Notion and the working container were read again for this audit; earlier reports were not relied on.

## 1. Result

| Question | Answer |
| --- | --- |
| Does the product work? | Yes, locally, with synthetic data. All local tests pass on the newest commit ([verification](verification.md)) |
| Is it released? | No. `main` has the foundation of November; there is no successful deployment |
| Is GitHub complete? | **No.** The corrected PR #11, the portfolio, the corrected PR #10, the joined redesign and these documents exist only locally and in the archive ([reconciliation](github-reconciliation.md)) |
| Does anything run? | No worker, no database, no website ([workers](worker-inventory.md)) |
| What blocks the release? | Your approval of the push, a green hosted CI, the Vercel setting ([approvals](release-approvals.md)) |

## 2. Earlier statements, checked again

| Statement | Today |
| --- | --- |
| PR #11 is open and not merged | **true**, head `4d734915…`, not a draft, base `fix/browser-alert-retry-safety` |
| 94 commits after the change of base | **now 103**: 90 on GitHub and 13 local corrections. 94 was the count with four corrections, 95 with the kill switch |
| Kill switch `335afcf…` is the fifth commit | **true**, unchanged; eight later commits are on top of it |
| Billing blocks hosted CI | **no longer.** CI ran on 31 December, after the repository became public |
| Vercel's Ignored Build Step does not work | **true.** The project was not changed since its creation; ten of ten deployments failed |
| Detection of an outage is not proven with a real provider | **true**, and only a real provider can prove it |
| 44 databases are preserved | **true**, files unchanged. A copy outside the container is **not confirmed** |
| Both merge orders agree | **true**, also with the kill switch, which earlier candidates did not contain |

## 3. New findings

1. **The kill switch was missing from the portfolio branch and the candidate.** Releasing the candidate of 29 December would have dropped it. Now merged and tested.
2. **The older settlement path could pay twice** for a partial exit at the same moment. Fixed.
3. **CI had two failures of its own**, hidden by the billing problem: PgBouncer could not be installed, and the audit fails on a new advisory. Fixed locally.
4. **Tests could empty a local database** that nobody had named. Fixed.
5. **A hosted version without a separate worker would not settle or close anything** while nobody visits. Open.
6. **The repository is public.** No secret was found, but documents about another project of the owner are visible ([register](security-register.md)).
7. The finished **redesign** was easy to overlook: only on `claude/keen-cerf-d2a1lv`, without a pull request. Since 1 January it is joined with the candidate
   on `integration/redesign-2027-01-01`.

## 4. Local automation and files

- No cron entry, service or process of SYNODOS was running. The databases for this audit were new, on ports of their own, and are stopped.
- Only helper scripts of the audits exist outside the repository; they are in the archives.
- Not visible to us: the names of Actions variables and secrets, the settings of CodeRabbit, the billing pages, and the Ignored Build Step itself. The daily check is always skipped, so
  its variable is not set.

## 5. What was not checked

- The old migrations with existing data (last done on 23 December; those files are unchanged).
- Load, screen readers, Safari, Firefox, real devices.
- Any real provider, by instruction.
