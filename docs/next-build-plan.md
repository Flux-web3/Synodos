# Next build — reports and portfolio completion (proposal)

**22 Dec 2026. Proposal only; nothing has been started.** Working name: Build 7. It is unrelated to the "Build 7" inside draft
PR #10, which numbers its own work.

**Goal:** a trader can see where simulated profit and loss comes from, and why each trade was made, without gaps.

**Why this one:** it closes the item Build 6 leaves open (SYN-32) and a P0 item (SYN-53), and it needs no market-data licence, AI
provider or hosting. Most other open MVP items wait for one of these.

## 1. Scope

| # | Item | Exists today | To build |
| --- | --- | --- | --- |
| 1 | **Profit and loss breakdowns** by venue, market and strategy (SYN-32) | portfolio totals; strategy figures for signal trades only | breakdown for all paper trades in the API and on the portfolio page. Realized, unrealized and fees stay separate |
| 2 | **Report explanations** for Probability and Scalp (SYN-53) | estimate, evidence, costs, book depth, target, stop, maximum hold | pre-resolution exit buffer; momentum and volatility inputs, or "unavailable"; why the other side or no trade was not chosen, where data exists |
| 3 | **Report history filters** (SYN-54) | status, engine, trade type, dates | venue, category and result. Mode is always PAPER and shown as such |
| 4 | **Evidence check** of the journal and report tests (SYN-33, SYN-57) | timeline, rejected decisions, exports, reconciliation tests | map each criterion to a test; write only the missing tests |

**Order:** 4, 1, 3, 2. The check comes first because it may shrink the rest. Item 2 is last because it changes the frozen report
format.

## 2. Acceptance

1. For every portfolio, each breakdown adds up exactly to the portfolio total, including fees, settlements, corrections
   and disputes. Tested as an invariant.
2. A position without a current price shows its unrealized value as unavailable, never as zero.
3. All arithmetic is decimal and deterministic. No generated text.
4. Existing frozen reports keep their hash and stay readable. A new field gets a new snapshot version; old reports show it as
   unavailable, never filled in afterwards.
5. A scalp report does not imply a high chance of the outcome unless a separate forecast is recorded.
6. New and changed endpoints are scoped by user, with cross-tenant tests.
7. All gates in `CLAUDE.md` pass, the browser tests cover the new views, and GitHub CI is green.

## 3. Dependencies

| Dependency | Effect |
| --- | --- |
| **PR #11 merged to `main`** | start from the updated `main`. Starting earlier would add another branch to an unmerged stack |
| GitHub billing | no build can be accepted without CI |
| Draft PR #10 | conflicts with PR #11 and already uses migrations 0017–0026. This build aims for no migration; if it needs one, agree on the numbering first |
| Definition of "result" and of the exit buffer (item 2, 3) | check the Report Specification in Notion before coding |

## 4. Not in this build

- **AI-written narratives (rest of SYN-56):** needs a provider, a cost decision and data-handling approval.
- **Real market data (SYN-7, SYN-11, SYN-67):** blocked on written commercial rights.
- **Strategy runners (SYN-30, SYN-31), alerts for fills (SYN-34), PDF export (SYN-55):** later builds.
- **Hosting, deployment and PR #10.**
- Live trading: excluded by ADR-010.

## 5. Starting point

First task, once PR #11 is on `main`: take the criteria of SYN-32, 33, 53, 54 and 57, record for each the existing test or "missing",
and have the owner confirm the resulting list. Then build item 1, starting with a failing test for acceptance point 1.
