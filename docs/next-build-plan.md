# Next build — reports and portfolio completion (specification)

**22 Dec 2026. Specification; steps 1–7 are implemented on the local branch `feat/portfolio-breakdown`. Not released: status in section 9.** Baseline: PR #11 head `4d73491`. Backlog items: SYN-32, SYN-33,
SYN-53, SYN-54, SYN-57. Working name: Build 7, unrelated to the "Build 7" label inside draft PR #10.

**Goal:** a trader can see where simulated profit and loss comes from, and why each trade was made, without gaps.

**Audit result:** of 30 acceptance criteria, 18 are met, 9 are partly met, 2 are missing and 1 cannot be tested yet.
The audit describes the state before step 1; section 1 is kept as it was then. Current evidence: [implementation log](implementation-log.md). Decisions D1–D8 are approved (section 5).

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
| 57.5 | LLM outage does not prevent report creation | **Moved to SYN-56** (D7) | No LLM exists, so nothing can fail |
| 57.6 | Entry rationale unchanged by later information | Met | `reports.test.ts:77`, `:167`; `trading.test.ts:446` |
| 57.7 | Paper/live and gross/net/estimated/realized not conflated | Met per report | `reports.test.ts:52`, `:262`. Portfolio page: see 32.3 |

**Count:** 18 met, 9 partly met, 2 missing, 1 not testable; 30 in total.

## 2. Scope

| # | Work | Closes |
| --- | --- | --- |
| A | **P&L breakdowns** by venue, market and strategy, with versions under each strategy, on the contract in section 3 | 32.3, 32.4, 32.5 |
| B | **History:** filters for venue, category, strategy and result; mode shown as fixed PAPER; the missing status; paging; complete export | 54.4 |
| C | **Journal and export gaps:** decision detail, timeline links, CSV source columns, secret scan | 33.1, 33.3, 33.4, 33.5 |
| D | **Report snapshot v2:** exit buffer, momentum and volatility, alternative side and no-trade | 53.2, 53.3, 53.6 |
| E | **Missing tests** for 53.1 and 53.5 | 53.1, 53.5 |

**Existing faults this build fixes**

- The portfolio page and the API show a partial unrealized total when a price is missing.
- Marks do not check the age of the price.
- `GET /portfolio` reads cash, positions and ledger in separate queries, so a concurrent trade can make them disagree.
- `/reports/export.csv` stops at 1,000 rows without saying so.
- History is sorted by time only and paged by offset, so reports can repeat or be skipped.

**Not in this build**

- AI narratives (rest of SYN-56), PDF export (SYN-55), fill alerts (SYN-34), strategy runners (SYN-30, SYN-31).
- Real market data, new venues, multi-currency totals, performance claims. Synthetic results do not show forecasting skill.
- Drawdown and exposure (rest of FR-056), and P&L earned within a period.
- Changes to settlement, execution, risk limits, workers or Build 6 behaviour.
- PR #10, hosting, deployment and anything live (ADR-010).

## 3. P&L contract

### 3.1 Definitions

| Term | Exact definition |
| --- | --- |
| **Fees** | Minus the sum of `FEE` ledger amounts: every entry and exit fee charged. Shown for information. **Already inside realized and unrealized P&L** |
| **Settlement correction** | A later change to a settled result, posted as an `ADJUSTMENT` ledger row. Sum of `realized_pnl_delta` over `CORRECTION` rows in `market_settlements`. **Already inside realized P&L**; also shown separately |
| **Realized P&L** | Sum of `ledger_entries.realized_pnl`: sale proceeds and settlement payouts, less exit fees, less the released cost including its entry fees, plus corrections. Net of fees |
| **Open position** | A position with quantity above zero, whatever the report status. A disputed market or a partial exit leaves it open |
| **Open cost basis** | Sum of `cost_basis` over open positions. Includes their entry fees |
| **Sale value** | What an open position would bring now: sold into the current bids, less exit fees, to 10 decimals, half-even. **Positions in the same market outcome share its bids:** their combined quantity is sold once and the proceeds are split by quantity, exactly and independent of order. Bids that exits already used on the same order book are gone ([ADR-007](adr/007-paper-fill-model.md), v2) |
| **Unrealized P&L** | Sale value − open cost basis. Always an estimate |
| **Net P&L** | Realized + unrealized. **Nothing else is added or subtracted** |

**Void markets** return the remaining cost including entry fees. Fees still show what was charged, although the entry part was refunded.

**No "gross P&L" figure.** Realized + fees is wrong for void markets and for open positions.

### 3.2 Missing prices (D4)

A required price is **missing** when, for any open position:

- the order book or the fee schedule cannot be read in time;
- the price is older than `maxQuoteAgeMs` in the user's risk policy, or has a time in the future;
- the venue's data rights do not allow display;
- the book has no bids at all, or earlier exits used all of them.

| Level | Unrealized and net |
| --- | --- |
| That position | `null`, with the reason |
| Every group that contains it, and the portfolio | `null`, with "n of m positions have no price" |
| Groups that do not contain it | shown normally |

Realized P&L, fees, corrections, cost basis and cash never depend on prices and stay available. Zero, the last known price and partial
sums are never used. With no open positions, unrealized is exactly zero.

**Thin bids** are not missing: the part that cannot be sold counts as zero, as today, and the valuation is labelled partial (D8). If the bids cannot take
the combined quantity of all positions in that outcome, all of them are partial.

### 3.3 Result (D3)

Decided from the position, in this order. Every report gets exactly one result.

| Condition | Result |
| --- | --- |
| No position; status Unfilled, Cancelled or Failed | `NO_FILL` |
| No position; any other status | `PENDING` |
| Open position, even after a profitable partial exit | `OPEN` |
| Closed position, realized P&L including corrections above / below / equal to zero | `WIN` / `LOSS` / `BREAK_EVEN` |

The comparison uses the full stored value, not the rounded one. A loss of 0.001 is a loss, even if the screen shows 0.00. A correction
can change the result; the report's history keeps both events.

### 3.4 Attribution

Each report has exactly one value per dimension, fixed at entry.

| Dimension | Key |
| --- | --- |
| Venue | `markets.venue_id` (cannot change) |
| Market | `trade_reports.market_id` |
| Strategy (D1) | `strategy.strategyId` in entry snapshot version 1 |
| Strategy version (D1) | `strategy.strategyVersion` in the same snapshot, shown inside its strategy |
| Category (D2, filter only) | `market.category` in the same snapshot, never `markets.category` |

A missing key goes to a visible "Unattributed" group and raises an operator warning. So does any ledger row without a report, except
`SIMULATED_DEPOSIT`.

### 3.5 Invariants

Compared exactly, as decimals, with no tolerance.

| # | Invariant | Level |
| --- | --- | --- |
| I1 | Realized = position realized + corrections | report |
| I2 | Sum of ledger amounts = realized − open cost basis | report |
| I3 | Fees = position `fees_paid` = sum of fees on its fills | report |
| I4 | Cash = starting cash + realized − open cost basis | portfolio |
| I5 | Starting cash + net = cash + total sale value, when all prices exist | portfolio |
| I6 | For venue, market and strategy separately: sum over groups = portfolio, for realized, fees, corrections, open cost basis, number of reports and of open positions | breakdown |
| I7 | The same for unrealized and net when all prices exist. Otherwise the portfolio is `null` if and only if at least one group is `null` | breakdown |
| I8 | Sum over versions = their strategy, for every figure in I6 and I7 | breakdown |
| I9 | For each filter (venue, category, strategy, trade type, status, result): totals over all its values = the unfiltered totals. Combined filters = the intersection | filters |
| I10 | Walking all pages gives each matching report once; the page rows add up to the returned totals when nothing changes meanwhile | paging |
| I11 | The history export holds exactly the matching reports; its columns add up to the totals of the same filter at the export's snapshot | export |
| I12 | Realized P&L and fees in a report's JSON and CSV equal its page and its history row | export |

**Checked on existing synthetic test databases** with a trial query, using the application's own database role:

- I1–I3 (position fees): no mismatch in 10,776 reports with a position, 1,526 of them corrected. For all 1,526,
  `positions.realized_pnl` alone would be wrong.
- I4 and I6 (realized, fees and cost basis; plus I8 and category): no mismatch in 1,307 portfolios with 11,015 reports. No key was missing.
- Not checked yet: I5, I7, I9–I12 and the fill part of I3. They need code that does not exist.

### 3.6 Computation rules

1. **Aggregate the ledger per report first, then join.** Joining ledger rows to fills, orders or corrections multiplies them.
2. **One computation.** Totals and all breakdowns come from the same per-report rows and the same prices, in one response. Two requests
   would use different prices and could not agree.
3. **One database snapshot.** Read inside the existing `withSnapshot`; fetch prices after it closes. The response gives the snapshot time
   and each price time. A trade committed later appears in the next response.
4. **Decimals only.** Sums run in PostgreSQL `NUMERIC` or `Decimal`. The API returns full decimal strings. Rounding a sale value once per
   position keeps later sums exact.
5. **Rounding only on screen.** The total row shows the rounded total, not the sum of rounded rows. A note says rows may differ by a cent.
6. **A failed invariant is an error.** I1–I4, I6 and I8 are checked on each request. On failure the API returns an error, logs the
   invariant and portfolio id, and never adjusts a figure.

## 4. API and screens

| Change | Detail |
| --- | --- |
| `GET /portfolio` | Keeps its fields. Unrealized `value` becomes `null` when a price is missing; adds net P&L, corrections, unpriced count and snapshot time |
| `GET /portfolio?breakdown=true` | Adds `venue`, `market` and `strategy` lists; each strategy holds its `versions`. Rows: key, label, reports, open positions, realized, unrealized, net, fees, corrections, open cost basis, unpriced count |
| `GET /reports` | New filters `venue`, `category`, `strategy`, `strategyVersion`, `result`; returns `totals` and `nextCursor`. Malformed values return 400; a valid value without matches returns an empty list |
| `GET /reports/export.csv` | Same filters, every row, one database snapshot. New columns at the end: venue, source, data class, category, strategy, strategy version, result, corrections, open cost basis |
| `GET /decisions/:id` | New. Stored checks, inputs and reason codes, under the data rights in force now |
| `GET /decisions` | Pages with `nextCursor`; no longer stops at the latest entries |
| `GET /reports/:id` | Each timeline row has `links`; its `actor` is `user` or a system name, never an internal id |
| `GET /reports/:id/export.csv` | New columns at the end: venue, source, data class |
| Portfolio page | Breakdown with a venue/market/strategy switch, expandable versions, total row, "estimate" and "unavailable" labels |
| Report page | New v2 fields. A v1 report shows them as "not recorded in this report version" |

**Paging.** Sort by `created_at`, then `id`, newest first. The cursor carries both, with the time at full microsecond precision: a
JavaScript date would cut it to milliseconds and skip rows. `offset` stays for existing callers. Pages are not one snapshot; the export is.

**Date filter.** It selects trades by entry time and shows their whole-life P&L. It is not P&L earned in that period, and the page says so.

**Unrealized P&L is not in the history totals or the history export.** It is an estimate at one moment. Open cost basis is there instead.

**Access.** Every new or changed endpoint is limited to the signed-in user, with a cross-tenant test. New signal-derived fields follow
the current-rights redaction on screen and in exports.

### Report snapshot v2

- New reports use `tdr-snapshot-v2`. The reader accepts v1 and v2. Existing reports are never rewritten, so their hashes stay valid.
- **Exit buffer:** seconds, policy version and latest allowed exit time, as separate fields.
- **Momentum and volatility:** value, unit and source for signal scalps where recorded; otherwise listed as unavailable.
- **Alternative side:** the other outcome's executable price and depth when a book is available. Net EV only for binary markets with a
  recorded probability. Otherwise unavailable, with the reason.
- **No-trade:** the thresholds the trade had to pass, and by how much it passed. No generated text.
- If the other side's book cannot be read, the trade is still allowed and the field is unavailable. The entry checks do not change.

## 5. Decisions

**Approved by the owner, 22 Dec 2026**

| # | Decision |
| --- | --- |
| D1 | Strategy breakdowns group by strategy id across versions, with a drill-down to each version |
| D2 | The category filter uses the category recorded at entry |
| D3 | Win, loss and break-even use corrected realized net P&L, including fees and settlement corrections. Open positions remain open |
| D4 | One missing required price makes the entire unrealized total unavailable. A partial total is never shown as complete |

| D5 | Unknown signal types are rejected. Accepted deviation from 53.4 |
| D6 | The other side's order book is captured at entry when available. It never blocks a trade |
| D7 | The AI outage test (57.5) moves to SYN-56, where AI is introduced |
| D8 | Thin bids: the unfilled part is valued at zero and the valuation is labelled partial. With no bids at all, the price is unavailable |

## 6. Dependencies

| Dependency | State on 22 Dec 2026 | Effect |
| --- | --- | --- |
| **PR #11 on `main`** | **Open, not merged.** Its four [release gates](ops/build6-release-handover.md) are open | Blocks the merge, not the coding. Steps 1–3 are built on `feat/portfolio-breakdown`, on top of PR #11's head, because `market_settlements` exists only there |
| GitHub billing | Blocked | No CI, so no acceptance |
| Decisions D1–D8 | Approved | — |
| PR #10 | Open draft, with defects | None for this build |
| Market-data licence, AI provider, hosting | — | Not needed |

## 7. Migrations and PR #10

**The portfolio and history work needs no migration.** Confirmed as follows:

| Need | Why existing tables are enough |
| --- | --- |
| Breakdowns, versions, category, result | The trial query in section 3.5 ran with the application's role and existing columns |
| Snapshot v2 | `trade_report_versions.schema_version` is free text and `snapshot` is JSON |
| Export records | The history export uses the existing scope `HISTORY` |
| Decision detail | `trade_decisions` already stores checks and inputs |

The one possible reason is an index, if step 7 shows that a large portfolio is too slow. That would be a separate owner decision.

**State on 23 December 2026** (read from the branches):

| Branch | Files | Own files |
| --- | --- | --- |
| `main` | 0001–0011 | |
| PR #11 | 0001–0016 | 0012–0016 |
| PR #10 (draft) | 0001–0026 | 0017–0026; its 0001–0016 are identical to PR #11's |
| `feat/portfolio-breakdown`, local, never pushed | 0001–0016, 0027, 0028 | `0027_shared_exit_bids.sql` (until 23 December: 0017), `0028_shared_entry_asks.sql` |

**The conflict, solved.** 0017 existed twice: here and in PR #10, with different content. The runner tells files apart by their full name, so
both would have been applied, but a number would no longer have identified a migration. With the owner's approval the file here became 0027
on 23 December, before this branch was ever pushed. No number now has two names, and no name has two contents, on any of the four branches.

**Plan**

| Step | Change | State |
| --- | --- | --- |
| 1 | `0017_shared_exit_bids.sql` becomes `0027_shared_exit_bids.sql`, content byte for byte the same (SHA-256 `1bb5588a…6172d`) | Done |
| 2 | PR #10 keeps 0017–0026. Its planned grants fix takes **0029**, not 0027 | Open, in PR #10 |
| 3 | Whichever is merged second ends with one more file that replaces `apply_app_grants()` with the tables of **both**: 0029 in PR #10 if this branch is first, 0030 here if PR #10 is first | Open, at the second merge |
| 4 | A test refuses two files with one number (`db.test.ts`) | Done |

**Tested after the rename**, in scratch databases, with the migration files of the branches themselves. PR #10's 0025 was repaired as in the review
(as it is, it still stops with a syntax error), and trial files were used for 0029 and 0030:

| Order | Empty database | Database written by PR #11's application at 0016 |
| --- | --- | --- |
| This branch alone | 18 files | 0027 and 0028 are added |
| This branch, then PR #10 | same result as below | same result as below |
| PR #10, then this branch | same result as above | same result as above |
| All at once | same result | — |

- **Schema and privileges:** the dumps (`pg_dump --schema-only`, with grants) of the orders are byte for byte equal.
- **Access:** `synodos_app` can read all 68 relations of this branch and all 86 with PR #10. Only reference data, `schema_migrations` and the two
  views are read-only. `anon`, `authenticated` and `service_role` have no access. Both security scripts pass on all seven databases.
- **Data:** 13 reports, 16 fills and their ledger are unchanged by the upgrade in every order, and all report hashes verify. The application opens them,
  expires the one unfinished order without a fill, and records new entries with fill model v3.
- **Runner:** each file is applied once, a second run applies nothing, and no checksum differs.
- **Without step 3** the application loses access to tables: 12 when this branch is first (also some of PR #10's own), all 18 of PR #10 when it is
  first. Tested again after the rename.

- **Step 3 is not optional.** Every file that replaces `apply_app_grants()` or `jobs_kind_check` sets the whole list, and the last one applied wins.
- **A local database that ran the old name** is refused: "Applied migration 0017_shared_exit_bids.sql is missing". Create it again. Only local test
  databases were affected; no hosted database exists.
- The comments inside 0027 and 0028 still say 0017, because the content was not to change.

**PR #10 cannot be merged as it is.** Its migrations stop at 0025, and even when repaired the application cannot use the new tables. Defects,
evidence and fixes: [PR #10 migration review](ops/pr10-migration-review.md). This build does not depend on them.

## 8. Tests

| # | Area | Test |
| --- | --- | --- |
| T1 | Reconciliation | At least 1,000 generated portfolios, fixed seed: several venues, markets, strategies and versions; partial fills and exits, wins, losses, voids, corrections, missing prices. I1–I8 exact |
| T2 | Reconciliation, real database | One portfolio with each of those cases and a disputed market, written through the real trade and settlement paths. I1–I12 exact |
| T3 | Fees | Net is not reduced by fees again. Entry fee only, exit fee, zero-fee, and void after a partial exit |
| T4 | Corrections | Win → loss → win, win → void, and a correction of zero. Realized P&L, result, breakdown, filter and export all follow; position and earlier ledger rows do not change |
| T5 | Missing prices | Each cause in 3.2. Only affected groups and the portfolio are `null`; realized P&L stays. One missing price among many; all missing; no open positions |
| T6 | Thin bids | The remainder counts as zero and the row is marked |
| T7 | Concurrent update, controlled | Stop the reader after its first query, commit a fill and a settlement, continue. The response equals the earlier state exactly |
| T8 | Concurrent update, load | At least 200 breakdown reads during trades, exits, settlements and corrections. No invariant failure |
| T9 | Paging | 1,000, 1,001 and 2,500 reports; many with the same time, some differing by microseconds. Each appears once. New trades between pages cause no repeat and no gap |
| T10 | Export | The same 2,500 reports: all rows present and totals equal. A correction committed during the export is fully in or fully out |
| T11 | Versions | Two versions of one strategy and the same version text in two strategies. Versions add up; registering a new version moves no old trade |
| T12 | Category | Change a market's category after entry. The trade stays under the old one |
| T13 | Result | Every row of 3.3, a value of ±0.0000000001, and a disputed open position |
| T14 | Precision | 10-decimal prices and quantities, cost that does not divide evenly, values near the column limit, a sum of 10,000 tiny amounts. Exact strings; no exponent form; no JavaScript numbers |
| T15 | Filters | Each filter alone, all pairs, and all together. I9 exact |
| T16 | Access | Another user's reports, decisions, filters, cursors and exports are not reachable |
| T17 | Exports | No password hash, session value, token or internal user id in any export. Withdrawn signal rights hide new fields |
| T18 | Old reports | Stored v1 reports verify, open and export with the same hash after v2 is introduced |
| T19 | Browser | Portfolio: complete, one price missing, thin bids, empty. Version drill-down. Filters and paging beyond one page |

**Deliberate faults.** The tests must fail when the code is changed to: subtract fees twice; ignore corrections; join fills to ledger rows;
treat a missing price as zero; drop an unattributed row; use today's category; use the position's realized P&L; read outside the snapshot;
cut the cursor to milliseconds; cap the export at 1,000.

## 9. Build sequence

Each step ends with all local gates passing. No step starts on a failing one.

| Step | Work | Finished when |
| --- | --- | --- |
| 0 | Confirm PR #11 is on `main`; branch from it | Gates pass unchanged on the new base |
| 1 | Domain rules: definitions, result, grouping, invariants | T1, T3–T6, T11, T13, T14 pass at domain level |
| 2 | Portfolio API with breakdown (A) | T2 (I1–I8), T5, T7, T8, T16 pass |
| 3 | Portfolio and dashboard pages (A) | T19 passes for the portfolio |
| 4 | Filters, paging, totals and complete export (B) | T2 (I9–I12), T4, T9, T10, T12, T15 pass; T19 for history |
| 5 | Journal and export gaps (C) | T16 and T17 pass; 33.1, 33.3, 33.4 and 33.5 have tests |
| 6 | Snapshot v2 (D) and missing tests (E) | T18 passes; every v2 field, 53.1 and 53.5 have tests |
| 7 | Deliberate faults, measurement, evidence | Sections 10 and 11 are complete |

**Status, 23 Dec 2026**

| Step | Status | Open |
| --- | --- | --- |
| 0 | Partial | PR #11 is not on `main`; the branch starts from its head |
| 1–6 | Complete | — |
| 7 | Complete locally | Hosted CI has not run: GitHub billing blocks it |

A1–A12 have local evidence ([implementation log](implementation-log.md)). The release gates in section 11 are all open.

Snapshot v2 comes last because it changes a permanent record format. If it is delayed, steps 1–5 can be released, but SYN-53 stays open.

## 10. Acceptance criteria

| # | A reviewer can confirm that |
| --- | --- |
| A1 | Venue, market and strategy breakdowns each add up exactly to the portfolio for every figure |
| A2 | A strategy opens to its versions, and they add up to it |
| A3 | Net P&L is realized + unrealized, and fees are labelled "already included" |
| A4 | A corrected settlement changes P&L, result, breakdown, filter and export in the same way, and the correction is visible |
| A5 | With one price missing, the portfolio's unrealized and net P&L say "unavailable" with the count, and realized P&L is still shown |
| A6 | A trade stays in its entry category after the market's category changes |
| A7 | Each report has one result, and open positions are never a win or a loss |
| A8 | More than 1,000 reports can be paged and exported without a missing or repeated row |
| A9 | Figures stay consistent while trades and settlements run |
| A10 | Rejected decisions can be opened with their checks and inputs |
| A11 | Probability and Scalp reports show every field of SYN-53, or "unavailable" with a reason |
| A12 | Old reports still verify, and no user sees another user's data |

## 11. Definition of Done

1. A1–A12 are shown with evidence, and every criterion in section 1 has a passing test or a recorded owner decision (53.4, 57.5).
2. T1–T19 pass with zero mismatches, and every deliberate fault is caught.
3. `pnpm format:check`, `lint`, `typecheck`, `test`, `build` and `test:e2e` pass with no skipped or weakened test.
4. No migration is added. If that changes, section 7 applies, with tests on a new and on an upgraded database, and owner approval.
5. A portfolio with 1,000 and one with 2,500 reports are measured and the times recorded. The owner sets any limit; no capacity is claimed.
6. No change to settlement, execution, risk checks or existing ledger rows. The Build 6 tests pass unchanged, except where D4 changes the
   unrealized total or a test names the snapshot version.
7. API documentation and the implementation log are updated. Notion shows evidence, not Done.

**Release gates, in order**

1. PR #11 is on `main` with the owner's approval, after its own gates.
2. GitHub CI is green on the exact commit to be merged. Local results do not replace it.
3. The owner reviews the breakdown page and one Probability and one Scalp report.
4. The owner accepts the evidence. Only then do Notion items move to Done.
5. The owner approves the merge. Deployment is a separate decision.
