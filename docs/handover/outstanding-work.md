# Outstanding work

**1 January 2027.** Product scope: Notion, *SYNODOS | Product & Engineering Workspace*. The backlog has 89 tasks (SYN-1 to SYN-89): **none is Done**; 14 are in
Review, 18 In Progress, 7 Blocked, 50 in the Backlog. Statuses were read, not changed; only the owner marks a task Done.

## 1. Fixed in this handover (local commits, not on GitHub)

| Defect | Commit |
| --- | --- |
| Older settlement path: a partial exit at the same moment would have been paid again; a missing payout counted as 1; one failing proposition stopped all later ones | `1fb8cc3` |
| Observed value on the proposition page ignored the present display rights | `1fb8cc3` |
| Tests, load scripts and mutation runs used, and emptied, `localhost:5432` when no database was named | `d23d114` |
| Watch button: a change that was not saved was not reported | `1563d6c` |
| Runbook: wrong place for the job counts | `1563d6c` |
| CI could not install PgBouncer (outdated package index on the runner) | `d2853c3` |
| CI dependency audit: new "high" advisory in `js-yaml` (ESLint only) | `b247296` |
| Tests of the sign-in and access limits failed by chance, rarely: counters of earlier tests were kept | `54caece` |
| Kill switch was not part of the portfolio branch and the candidate | merged in `aada482` and the candidate |
| Three tests of PR #10 failed from 1 January 2027 on: the rights of their test sources ended that day. The product was right to refuse them | `6d5eb37` |
| An unreadable answer of the server was shown as a connection problem (redesign) | `38d4087` |
| Kill-switch tests did not fit the shared order books of the portfolio branch | `0968f2c`, set-ups only |

## 2. Known defects and risks

| | Finding | Effect | Needs |
| --- | --- | --- | --- |
| D1 | **An outage of a real source may not be recognized** if it answers with old data. The kill switch does not solve this | none today: only synthetic sources exist | a decision and proof with a real provider, before the first one is connected |
| D2 | **An outage can look like a lost advantage**: the signal is withdrawn, and stops do not act while there is no price | paper positions only | product decision |
| D3 | A listing that is closed and opened again goes back to its earlier state without a version of its own | history of listings | a new migration: approval |
| D4 | A corrected result does not reach trades settled by the older path (`SETTLE_PROPOSITIONS`) | wrong simulated P&L after a correction | product decision, probably a migration |
| D5 | `/performance` reads all trades of a user without a limit | slow with many trades | a limit is a product decision |
| D6 | No worker host, no deployment definition, no alarm for a stopped worker; the cron does not run the pipeline | **no automatic exit, settlement or scoring in a hosted version without a worker** | hosting decision ([workers](worker-inventory.md) W1–W3) |
| D7 | Operator actions record a correlation id, not a verified person | audit | decision on operator identity |
| D8 | The worker's database role may add market resolutions | defence in depth | a new role: approval |
| D9 | `UNKNOWN` orders with fills need a manual correction; no tool exists | rare | build a tool |
| D10 | CI repeats a failed browser test once | can hide an unstable test | accept only runs with 0 "flaky" |
| D11 | PDF export of reports | not built (decision A-4, SYN-55) | decision |
| D12 | One browser test hung once, on a change of window size (`phone-widths.spec.ts`); cause unknown, 15 repetitions passed on 31 December and 10 runs on 1 January | perhaps an unstable browser, perhaps a page | if it returns: apply `evidence/logs/viewport/diagnostic.patch`, which names the page and says whether page or browser hangs |
| D13 | The synthetic markets close from 20 March 2027 on. Unit and API tests were tried with the clock moved to 31 January, 17 March and 11 April: they pass, except four kill-switch race tests that cannot run with the clock tool. **Browser tests were not tried with a later date** | tests may fail later, and the demo markets run out | new closing dates in `packages/venues/src/mock.ts`, before March |

## 3. By workstream

| Workstream | In the candidate | Not complete |
| --- | --- | --- |
| 1. Discovery and intelligence | catalogue, matching, features, signals, alerts, events, event studies; synthetic data | real data: SYN-1, 2, 7, 67, 87, 88 blocked by rights and law; SYN-11 to 21 |
| 2. Forecasting and evaluation | user forecasts, Brier and log loss, calibration, research evaluation | uncalibrated baseline model; **no evidence of real forecasting performance**; SYN-23 |
| 3. Paper trading and settlement | durable execution, shared books, stops, settlement, corrections, kill switch | D2, D4; strategy runners SYN-30, 31; scalp subtype SYN-61 |
| 4. User experience | all pages in the new design with a dark theme, **Analyse**, reports, portfolio breakdowns | the saved analyses of the new **Analyse** page stay in one browser; no estimate for events outside the catalogue; screen readers, Safari, Firefox and real devices untested |
| 5. Infrastructure | CI, migrations, worker, backup scripts | hosting, D6; measured capacity is local only and is not a supported number |
| 6. Security, rights, production | fail-closed rights, least privilege, paper-only checks | SYN-4 threat model, SYN-65, 70, 71, 72; jurisdiction and legal classification SYN-1, 63 |

Live trading (SYN-41 to 43, 47, 73, 75, 77) is out of scope until ADR-010 is replaced and approved.

## 4. Next tasks, in order

1. **Owner:** approve the push of `handover/2027-01-01` and the private place for the archives ([approvals](release-approvals.md) A0, A1); then A3 to A5.
2. Push the corrected PR #11, get a green hosted CI, let the owner merge it.
3. The same for the portfolio branch, then PR #10.
4. The redesign as the last merge: `integration/redesign-2027-01-01` fits on the new `main` without a conflict ([sequence](release-approvals.md) steps 9 and 10).
5. PR #13 (Husky): one conflict in `package.json`. Close PRs #4 to #9 once #11 is merged (its history contains them; #6 has seven conflicting documents to compare first).
6. Decide hosting and the worker; then D6.
7. Decisions D1 to D5, each as its own small change.
8. First real data source: only after SYN-1, 2, 67, 87, 88.
