# Next build — reports and portfolio completion (specification)

**22 Dec 2026. Specification only; nothing is implemented.** Baseline: PR #11 head `4d73491`. Backlog items: SYN-32, SYN-33,
SYN-53, SYN-54, SYN-57. Working name: Build 7, unrelated to the "Build 7" label inside draft PR #10.

**Goal:** a trader can see where simulated profit and loss comes from, and why each trade was made, without gaps.

**Audit result:** of 30 acceptance criteria, 18 are met, 9 are partly met, 2 are missing and 1 cannot be tested yet.
Coding starts after PR #11 is on `main` and the owner has answered the decisions in section 5.

## 1. Acceptance criteria and evidence

Criteria are quoted from the Notion backlog. "Met" means code and a test exist on `4d73491`; it does not mark the item Done.
Tests are in `apps/api/test/` unless a path is given.

### SYN-32 — paper portfolio and ledger (In Progress)

| # | Criterion | State | Evidence or gap |
| --- | --- | --- | --- |
| 32.1 | Ledger tracks fills/fees/settlement and adjustments | Met | `trading.test.ts:95`, `:446`; `paper-loop.test.ts:696`, `:736`, `:771` |
| 32.2 | Positions/balances derive from ledger events | Met, with a note | Cash, realized P&L and fees are sums over the ledger. Positions are built from fills and settlement, and tested equal to the ledger: `audit-regressions.test.ts:89`, `paper-loop.test.ts:1438` |
| 32.3 | Realized and unrealized P&L distinct | **Partial** | `reports.test.ts:262`. Gap: if a price is missing, the total is a partial sum, and the portfolio page does not say so |
| 32.4 | Breakdowns by venue/market/strategy | **Missing** | Only signal trades have strategy figures (`/performance`) |
| 32.5 | Accounting invariants tested | **Partial** | Per position and report: `packages/domain/test/forecast-settlement.test.ts:179`, `packages/domain/test/audit-regressions.test.ts:33`. Gap: no test for a portfolio or a group |
| 32.6 | Paper never mixes with live P&L | Met | Database check `mode = 'PAPER'`; `no-live-path.test.ts` |

### SYN-33 — trade journal and timeline (Backlog)

| # | Criterion | State | Evidence or gap |
| --- | --- | --- | --- |
| 33.1 | Timeline links snapshot, evidence, estimate, intent, risk, order, fills and exit | **Partial** | The report page holds all of them (`reports.test.ts:52`), but timeline rows do not link to evidence, estimate or risk |
| 33.2 | Show model/strategy/policy versions and times | Met | `reports.test.ts:167`; versions section of the report |
| 33.3 | Rejected/no-trade decisions inspectable | **Partial** | The decision log lists them with reason codes (`trading.test.ts:191`). The stored checks and inputs cannot be opened |
| 33.4 | Export retains source and simulation labels | **Partial** | JSON does (`reports.test.ts:124`). CSV has the simulation label but no venue, source or data class |
| 33.5 | No secret values in outputs | **Partial** | The internal user id is redacted and tested. No test scans all exports for secrets |

### SYN-53 — report rationale for Probability and Scalp (Backlog, P0)

| # | Criterion | State | Evidence or gap |
| --- | --- | --- | --- |
| 53.1 | Probability report: estimate, uncertainty, evidence, contrary evidence, executable price, gross edge, net EV, thesis invalidation | Met | All fields are in the frozen snapshot. To add: one test that names every field |
| 53.2 | Scalp report: signal type, book/depth/spread/momentum/volatility, move after costs, exit liquidity | **Partial** | Momentum and volatility are neither captured nor marked unavailable for manual scalps |
| 53.3 | Scalp report: TP, SL, max loss, max hold, pre-resolution exit buffer | **Partial** | The buffer is enforced (`packages/domain/test/risk.test.ts:132`) but appears only as text in a risk check |
| 53.4 | Controlled trade types; unknown signal type labelled unknown | Met by rejection | Unknown types are rejected (`trading.test.ts:274`). See decision D5 |
| 53.5 | No implied high resolution probability without a separate forecast | Met | Recorded separately: `trading.test.ts:232`. To add: a test without a forecast |
| 53.6 | Why the alternative side or no-trade was not selected, where data is available | **Missing** | Nothing is captured |

### SYN-54 — report page and history (Backlog)

| # | Criterion | State | Evidence or gap |
| --- | --- | --- | --- |
| 54.1 | Every trade row links to its report | Met | `ReportTable.tsx:35`; browser test `critical-journeys.spec.ts` |
| 54.2 | Report sections from summary to exit | Met | `reports.test.ts:52`; same browser test |
| 54.3 | All nine statuses | Met | The API supports all, plus `RESOLUTION_REVIEW`, which the web filter lacks |
| 54.4 | Filters: date, venue, category, strategy, trade type, mode, status, result | **Partial** | Date, trade type and status exist. Venue, category, strategy, mode and result do not |
| 54.5 | Visible PAPER / SIMULATED label | Met | API label on every report (`trading.test.ts:95`); shown in the web app |
| 54.6 | Missing fields shown as unknown or unavailable | Met, except 53.2 | `unavailable` list in the snapshot (`trading.test.ts:95`) |

### SYN-57 — persistence and reconciliation tests (In Progress, P0)

| # | Criterion | State | Evidence or gap |
| --- | --- | --- | --- |
| 57.1 | Submission blocked if the report cannot persist | Met | `trading.test.ts:283`, `:344` |
| 57.2 | First fill maps to exactly one report | Met | Foreign keys; `paper-loop.test.ts:401`, `:494`, `:587` |
| 57.3 | Partial fills/exits, cancelled and unknown orders represented | Met | `trading.test.ts:161`, `:446`; `audit-regressions.test.ts:131`, `:199` |
| 57.4 | Report totals reconcile to orders, fills, fees and ledger | Met per report | `audit-regressions.test.ts:89`; `paper-loop.test.ts:1438`. Portfolio level: see 32.5 |
| 57.5 | LLM outage does not prevent report creation | **Not testable yet** | No LLM exists, so nothing can fail. Test it with SYN-56 |
| 57.6 | Entry rationale unchanged by later information | Met | `reports.test.ts:77`, `:167`; `trading.test.ts:446` |
| 57.7 | Paper/live and gross/net/estimated/realized not conflated | Met per report | `reports.test.ts:52`, `:262`. Portfolio page: see 32.3 |

**Count:** met 3 + 1 + 3 + 5 + 6 = 18 of 30, partial 2 + 4 + 2 + 1 + 0 = 9, missing 1 + 0 + 1 + 0 + 0 = 2, not testable 1.

## 2. Scope

| # | Work | Closes |
| --- | --- | --- |
| A | **P&L breakdowns** by venue, market and strategy in the API and on the portfolio page, under the contract in section 3 | 32.3, 32.4, 32.5 |
| B | **History filters** for venue, category, strategy and result; mode shown as fixed PAPER; the missing status; paging | 54.4 |
| C | **Journal and export gaps:** decision detail, timeline links, CSV source columns, complete history export, secret scan | 33.1, 33.3, 33.4, 33.5 |
| D | **Report snapshot v2:** exit buffer, momentum and volatility, alternative side and no-trade | 53.2, 53.3, 53.6 |
| E | **Missing tests** for 53.1 and 53.5 | 53.1, 53.5 |

**Existing faults this build fixes**

- The portfolio page shows a partial unrealized total without a warning.
- `GET /portfolio` reads cash, positions and ledger in separate queries, so a concurrent trade can make them disagree.
- `/reports/export.csv` stops at 1,000 rows without saying so.

**Not in this build**

- AI narratives (rest of SYN-56), PDF export (SYN-55), fill alerts (SYN-34), strategy runners (SYN-30, SYN-31).
- Real market data, new venues, multi-currency totals, performance claims. Synthetic results do not show forecasting skill.
- Drawdown and exposure (rest of FR-056), and tax or time-period reports.
- Changes to settlement, execution, risk limits, workers or Build 6 behaviour.
- PR #10, hosting, deployment and anything live (ADR-010).

## 3. P&L reconciliation contract

### Definitions

| Figure | Source | Rule |
| --- | --- | --- |
| **Realized** | sum of `ledger_entries.realized_pnl` | Already net of entry and exit fees. Includes settlements and corrections |
| **Unrealized** | one mark per open position: sale value at the current bids, less exit fees, less open cost basis | The cost basis already contains entry fees. Always an estimate |
| **Net** | realized + unrealized | **Never subtract fees again** |
| **Fees paid** | minus the sum of `FEE` ledger amounts | Information only: "already included in P&L" |
| **Open cost basis** | sum over open positions | Links P&L to cash |

**No "gross P&L" figure.** Realized + fees is wrong for open positions, whose entry fees are not yet realized, and for void
markets, where the refund returns the entry fees.

### Identities

They hold exactly, as decimals with no tolerance, for every report, every group and the portfolio.

1. Ledger realized = position realized + sum of settlement corrections.
2. Sum of ledger amounts, without the deposit = realized − open cost basis. So cash = starting cash + realized − open cost basis.
3. Ledger fees = position fees.
4. Starting cash + net = cash + sale value of open positions. Only when every position has a price.
5. For each dimension and each figure: sum over groups = portfolio total.

**Checked now:** a read-only query over the existing local test databases found no mismatch in identities 1–3 in 10,776 reports with
a position, of which 1,526 had corrections. For all 1,526, `positions.realized_pnl` alone would have given the wrong result.
This is synthetic test data. Identities 4 and 5 have not been checked.

### Rules

1. **One group per report and dimension.** Each ledger row belongs to one report, and each report has one market, venue and
   strategy. Sum the ledger per report first, then join. Joining ledger rows to fills, orders or settlements multiplies them.
2. **Same rows for total and groups.** The API computes both from one per-report result, never from two queries.
3. **Nothing is dropped.** The starting deposit is excluded by type. Any other row without a report goes to an "Unattributed" group
   and raises an operator warning.
4. **One database snapshot.** Read ledger, positions and reports inside the existing `withSnapshot`. Fetch prices after it closes.
5. **One mark per position,** computed once and reused in all three breakdowns.
6. **Missing price:** the unrealized and net figures of that group and of the portfolio are `null`, with the number of unpriced
   positions. Never zero and never a partial sum. Realized and fees remain available.
7. **Too little depth to sell everything:** the unsellable part counts as zero, as today, and the row says so.
8. **Rounding only on screen.** The API returns full decimal strings. A footer shows the portfolio total itself, not a sum of rounded rows.
9. **A failed identity is an error.** The API returns no breakdown and logs the identity and portfolio id. It never adjusts a figure to fit.

### Grouping keys

| Dimension | Key | Why |
| --- | --- | --- |
| Venue | `markets.venue_id` | Never changes for a market |
| Market | `trade_reports.market_id` | Two markets with the same question stay separate |
| Strategy | `strategyId` in the frozen snapshot, without its version | Fixed at entry; separates manual from signal trades. See D1 |

## 4. API and screens

| Change | Detail |
| --- | --- |
| `GET /portfolio` | Keeps its fields. Unrealized `value` becomes `null` when incomplete; the web app changes in the same commit |
| `GET /portfolio/breakdown?by=venue\|market\|strategy` | New. Rows: key, label, reports, open positions, realized, unrealized, net, fees, open cost basis, unpriced count. Also the portfolio totals |
| `GET /reports` | New filters `venue`, `category`, `strategy`, `result`. Unknown values return 400. Returns the total count for paging |
| `GET /decisions/:id` | New. Stored checks, inputs and reason codes |
| CSV exports | New columns at the end: venue, source, data class, strategy. History export contains every row |
| Portfolio page | Breakdown table with a venue/market/strategy switch, a total row, "estimate" and "unavailable" labels |
| Report page | New v2 fields. A v1 report shows them as "not recorded in this report version" |

Every new or changed endpoint is limited to the signed-in user and has a cross-tenant test. New fields that come from a signal
follow the existing current-rights redaction, on screen and in exports.

### Report snapshot v2

- New reports use `tdr-snapshot-v2`. The reader accepts v1 and v2. Existing reports are never rewritten, so their hashes stay valid.
- **Exit buffer:** seconds, policy version and latest allowed exit time, as separate fields.
- **Momentum and volatility:** value, unit and source for signal scalps where recorded; otherwise listed as unavailable.
- **Alternative side:** the other outcome's executable price and depth when a book is available. Net EV only for binary markets with a
  recorded probability. Otherwise unavailable, with the reason.
- **No-trade:** the thresholds the trade had to pass, and by how much it passed. No generated text.
- If the other side's book cannot be read, the trade is still allowed and the field is unavailable. The entry checks do not change.

## 5. Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| D1 | What is a "strategy" in the breakdown? | The strategy id, for example `manual-probability` or `synodos-price-scalp`, with all versions together. Engine is too coarse; trade type already has its own filter |
| D2 | Category filter: today's category or the one at entry? | The one at entry, from the frozen report. A venue can change a category later, which would move past trades |
| D3 | What is a "result"? | Closed or settled reports: win, loss or break-even by the sign of realized P&L, including corrections. Others: open or no fill. Disputed: under review |
| D4 | One missing price makes the whole unrealized total unavailable. Accept? | Yes. Show "unavailable: 1 of 5 positions has no price", with realized P&L still visible |
| D5 | Unknown signal type: reject, or accept with the label "unknown"? | Keep rejecting. It is stricter and matches the rule never to invent a type. Record it as an accepted deviation from 53.4 |
| D6 | Read the other side's order book at entry? | Yes, from the same provider, with a timeout and without blocking the trade |
| D7 | Close SYN-57 without 57.5? | Move 57.5 to SYN-56, where an LLM first exists |

D1–D4 are needed before work A and B. D5–D7 are needed before work D or acceptance.

## 6. Dependencies

| Dependency | Effect |
| --- | --- |
| PR #11 merged to `main` | Hard. The build uses its settlements, corrections and job queue |
| GitHub billing | Hard for acceptance: CI cannot run until it is fixed |
| Owner decisions D1–D7 | See section 5 |
| PR #10 | None in function. See section 7 |
| Market-data licence, AI provider, hosting | Not needed |

## 7. PR #10 and migrations

Inspected read-only at `1edfd34`. PR #10 was not changed.

**Overlap.** PR #10 does not touch reports, portfolio, trading or ledger code. Shared files are small: `apps/api/src/app.ts`,
`apps/api/test/env.ts`, the navigation in `AppShell.tsx` and `README.md`. Against PR #11 its one text conflict is
`docs/perf/results/small.json`.

**Migration history**

| Branch | Last migration |
| --- | --- |
| `main` | 0011 |
| PR #11 | 0016 |
| PR #10 | 0026 (adds 0017–0026, for research tables; none changes trade or ledger tables) |

**Two faults found in PR #10,** confirmed by applying its migrations to a temporary local database, since deleted:

1. `0025_vie_surge_fundamental_attribution.sql` fails with a syntax error at line 65. As committed, 0017–0026 cannot be applied in full.
2. Tables from 0021 on lose the application's read access. The migration runner ends by calling `apply_app_grants()`, which revokes
   everything and grants back only its own list. Confirmed for two such tables.

**How the runner behaves.** It applies any file not yet recorded, in file-name order. It accepts gaps and duplicate numbers. It refuses
to run if an applied file was changed or removed.

**Recommendation**

1. **This build adds no migration.** Every grouping key, filter and result comes from existing columns, and snapshot v2 is JSON.
2. **If one becomes unavoidable, merge order decides.** Take the next free number on `main` when merging: 0017 if this build merges first,
   0027 if PR #10 has.
3. **Do not reserve 0027 in advance.** If 0027 were applied first and 0017 later, 0017 would replace `apply_app_grants()` with an older
   list, and 0027's tables would lose access on existing databases but not on new ones.
4. **Whoever merges second renumbers.** For PR #10 this is safe on shared systems: no hosted database exists. Local databases that already
   ran its files must be recreated. Its fault in 0025 needs a fix anyway.
5. Any later migration that replaces `apply_app_grants()` or `jobs_kind_check` must contain the full current list.

## 8. Build sequence

Each step ends with all local gates passing. A later step does not start on a failing one.

| Step | Work | Finished when |
| --- | --- | --- |
| 0 | Branch from the updated `main`; record D1–D7 | Gates pass unchanged on the new base |
| 1 | Reconciliation tests first | The tests for identities 1–5 exist; the breakdown tests fail because the feature is missing |
| 2 | Domain function that groups per-report figures, then the API (A) | Step 1 tests pass; cross-tenant and concurrent-write tests pass |
| 3 | Portfolio page (A) | Browser tests cover complete, unpriced, partly sellable and empty portfolios |
| 4 | Filters, paging and full export (B) | Each filter tested alone and combined; an export of 1,001 or more reports is complete |
| 5 | Journal and export gaps (C) | 33.1, 33.3, 33.4 and 33.5 each have a passing test |
| 6 | Snapshot v2 (D) and missing tests (E) | A stored v1 report still verifies and exports; v2 has a test for every field |
| 7 | Release check | Section 9 is complete, with evidence for each line |

Snapshot v2 comes last because it changes a permanent record format. If it is delayed, steps 1–5 can still be released, but SYN-53 stays open.

## 9. Definition of Done

1. Each criterion in section 1 has a passing test or a recorded owner decision (53.4, 57.5).
2. **Reconciliation property test:** at least 1,000 generated portfolios with several venues, markets and strategies, mixing partial fills,
   partial exits, wins, losses, voids, corrections and missing prices. Zero mismatches; exact comparison.
3. **Database test:** identities 1–5 hold for a portfolio containing each of those cases, including disputed markets.
4. **Concurrency test:** at least 200 reads of the breakdown during trading and settlement, each one consistent.
5. **Deliberate faults are caught:** tests fail when fees are subtracted twice, corrections are ignored, a join multiplies rows, a missing
   price counts as zero, or an unattributed row is dropped.
6. Every report created before this build keeps its hash and can be opened and exported.
7. No secret, session value or internal user id appears in any export. Withdrawn signal rights also hide the new fields.
8. A portfolio with 1,000 reports is measured and the time recorded. The owner sets any limit from that; no capacity is claimed.
9. `pnpm format:check`, `lint`, `typecheck`, `test`, `build` and `test:e2e` pass with no skipped or weakened test.
10. No new migration, or one that follows section 7 and is tested on both a new and an upgraded database.

## 10. Release gates

1. PR #11 is merged to `main` with the owner's approval, after its own release gates.
2. GitHub CI is green on the exact commit to be merged. Local results do not replace it.
3. The owner reviews the breakdown page and one Probability and one Scalp report.
4. The owner accepts D1–D7 and the evidence for each criterion. Only then do Notion items move to Done.
5. The owner approves the merge. Deployment is a separate decision.
