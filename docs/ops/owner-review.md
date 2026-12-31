# Final review of the release candidate

**24 December 2026.** Read and tested: PR #11 `4d73491`, `feat/portfolio-breakdown` `29523c7`, `fix/pr10-migrations` `0adf246`, both merged candidates
(`ec7758d`, `8156b02`, same files). **No product code was changed.** This review is not the owner's review and approves nothing.

**Result:** four defects or gaps in the product (R1–R4) and one in the CI workflow (R5). None corrupts money, a fill, a result or a stored report. R1–R4 do not
prevent hosted CI. **R5 does, for the portfolio branch and the merged code, but not for PR #11.**

> **Corrected on 24 December, on the owner's instruction (local, not pushed).** The text below is the review as it was written, on the old commits.
>
> | | Outcome | Commit |
> | --- | --- | --- |
> | **R1** | corrected: report, API and CSV have the closing time, the same as the position | `3bc9ea8`, on top of PR #11 |
> | **R2** | corrected: a market without a usable answer is skipped and named, the others are resolved | the same |
> | **R3** | corrected: each run continues behind the last market asked and goes round | the same |
> | **R4** | decided: a correction is a new version of the same event. Implemented | `15c2eca`, on `fix/pr10-migrations` |
> | **R5** | approved: 40 minutes | `e9217ca`, on `feat/portfolio-breakdown` |
>
> **27 December:** the rule of R2 for an outage was replaced and three tests were corrected ([evidence](release-evidence.md) section 12). Heads now: `490b73a`, `8e0cbe3`, `15c2eca`.
>
> **29 December:** that rule did not recognise an outage and was replaced ([evidence](release-evidence.md) section 13). Head of `fix/pr11-resolution` now: `f729663`.
>
> Behaviour, tests and limits: [evidence](release-evidence.md) section 9. The time estimate for the new commits: section 10 there. The new commits need the owner's review.

## 1. Findings

| | Stream | Finding | Severity |
| --- | --- | --- | --- |
| **R1** | PR #11 | A report settled by a market resolution has no closing time | minor |
| **R2** | PR #11 | One market the provider no longer knows blocks the resolution of all markets that close later | moderate |
| **R3** | PR #11 | 200 old markets without a result block all newer ones | moderate, only at that number |
| **R4** | PR #10 | A correction by the official source appears as a second event | needs a decision |
| **R5** | CI workflow, portfolio branch and merged code | The first CI job probably needs more than its limit of 20 minutes | **blocks green CI from the portfolio branch on** |

**R1.** `loop/marketSettlement.ts`, `settleOne`, sets the report to `SETTLED` without `closed_at`; settlement by proposition (`intel/settlement.ts`) and exits
set it. Shown on `4d73491` and `ec7758d`: report `SETTLED`, `closedAt` empty, position closed with a time. Effect: `closedAt` in the API and the column
`closed_at` of the CSV export are empty for these trades. No page shows the field; amounts, results and scores do not use it.

**R2.** `resolveFromSyntheticProvider` in `loop/resolution.ts` has no error handling for a single market. After `INTEL_UNIVERSE` is reduced, old markets stay in the database,
the provider answers "not found", and the run ends there, every time. Shown on both commits: with such a market 0 results recorded, without it 1. It fails closed:
nothing is paid wrongly, but later trades stay open. **Until it is corrected:** do not reduce `INTEL_UNIVERSE`; otherwise resolve the blocking market with the operator's command.

**R3.** The same function always takes the 200 oldest closed markets without a result. If all 200 stay without one, newer ones are never asked. Shown on both commits with
a limit of 2 in place of 200: nothing recorded after five runs, 1 with room.

**R4.** An event is recognised by category, title, day and coins, not by the source's own number. Shown on the candidate: an earthquake corrected from M 6.1 to 6.3 under the
same official number becomes two confirmed events; a publication moved from 13 to 20 January leaves both dates as scheduled. The specification calls the key "a deterministic
grouping key, not a claim that semantic duplicate detection is solved. Ambiguous cases must be reviewed rather than automatically merged". The same official number is not
ambiguous, but the specification does not say what should happen. **Decision needed:** a new version of the same event, or two events that are linked.

**R5.** The job "Lint, typecheck, unit, migrations, integration, build, audit" runs the API suite four times and is stopped after 20 minutes. PR #9 is the last commit with a real hosted
run (46308625759, 29 November): four suites in 62 to 69 s, the rest of the job in 121 s. The same suite takes 48 s in this container.

| Commit | API tests | One suite, here | Job on GitHub, estimated | Limit |
| --- | ---: | ---: | ---: | ---: |
| PR #9 `4249714` | 231 | 48 s | 6.4 min (**measured**) | 20 min |
| PR #11 `4d73491` | 287 | 59 s | about 7 min | 20 min |
| Portfolio `29523c7` | 502 | 196 s | **about 20 min** | 20 min |
| Merged code `ec7758d` | 682 | 240 s | **about 24 min** | 20 min |

One measurement each, one after the other, and one hosted run as the scale: an estimate, not a result. The browser job is estimated at 18 of its 25 minutes for the merged code.
A job that runs out of time counts as failed. **Proposed:** raise `timeout-minutes` of this job to 40 in a separate commit on the portfolio branch. No test is left out. Not done: it
changes the release commits and needs approval.

## 2. What was checked

| Area | PR #11 | Portfolio | PR #10 with corrections |
| --- | --- | --- | --- |
| Requirements and settled decisions (D1–D8, ADR-005, ADR-007, stop rules) | no contradiction | no contradiction | R4 |
| API and database contracts | R1 | in order | in order |
| Report before submission, paper only, order states | in order | in order | not touched |
| Shared offers and bids, no double use | — | in order | not touched |
| Probability and Scalp stops, 0.10 loss limit | — | in order | not touched |
| Decimal amounts, scores, eligibility | in order | in order | in order |
| Official sources, retries, data rights | — | — | in order, except R4 |
| Settlement and resolution | R2, R3 | unchanged | not touched |
| Loading, empty, partial and failed states | corrected by PR #10's stream | in order | in order |
| Sign-in, foreign data, origin check, proxy secret, access gate, rate limit | in order | in order | in order |
| Rights of the application role, migration order | in order | in order | in order |

"In order" means: code read, existing tests and faults cover it, no defect found. It is not a proof that there is none.

**Read again in this review:** execution, risk, stops, shared book, settlement, resolution, reconciliation, portfolio, configuration, security, worker, job queue, sign-in, official
sources, event ingestion, forecast research, all routes, the web server's API passage and the access gate. **Not read again**, only covered by earlier work and by tests: report
building and CSV, alerts, evaluation engine, event-study calculation, operator commands, migrations 0012–0026 and most web pages.

**Looked at and not a defect:** no code writes the order state `UNKNOWN` today, so a race between it and settlement cannot occur; results are entered by operator command, by design;
a comment in `intel/settlement.ts` says that fees stay paid when a market is void, while the code refunds them as specified. Only the comment is wrong.

## 3. A second line of development

The remote branch `claude/keen-cerf-d2a1lv` (`fe23f3d`, pushed 23 and 24 December) comes from another session. It has eight commits on top of PR #11: a redesign of all pages
and a new page "Analyse". It has no pull request. **It is not part of this candidate and was not reviewed.** A trial merge gives 13 conflicts with the portfolio branch and 19 with the merged code.
Whichever is merged second needs its pages merged by hand and all browser tests again. **Proposed:** release the candidate first, then bring the redesign onto it.

## 4. Documents that contradicted each other

| Point | Applies |
| --- | --- |
| `environment.md` named Neon as the staging database, ADR-014 names Supabase | ADR-014; corrected |
| The Supabase check list expected migrations 0001–0011 | 31 on the merged code; corrected |
| Merge runbook: migrate before merging. Operations runbook: merge, back up, migrate | [hosted release gates](hosted-release-gates.md) section 5, for the first hosted database and later ones |
| Release candidate: "Ignored Build Step to be confirmed" | it is **not in effect**: [hosted release gates](hosted-release-gates.md) section 2 |

Evidence: the scripts and output for R1–R5 are in `synodos-owner-review.tar.gz`.
