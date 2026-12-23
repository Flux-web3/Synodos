# ADR-007 — Deterministic paper fill model and decimal arithmetic

**Status:** Proposed · **Traceability:** SYN-27/28; Notion 04 §5, §9; Notion 07 §EV contract

## Decision
* All financial arithmetic uses `decimal.js` (precision 40, `ROUND_HALF_EVEN` for display; explicit rounding at venue tick/lot boundaries). No JavaScript `number` is used for money, price or quantity. Values cross the API and DB as decimal strings.
* **Fill model v1 (`paper-book-walk-v1`)**: a taker order walks the persisted book snapshot level by level on the opposite side, up to the limit price. Fill price per slice = level price. Remaining quantity is handled per time-in-force from the venue capability profile: `IOC` cancels remainder (partial fill), `FOK` fills all-or-nothing, `GTC` rests unfilled in Sprint 0 (no queue simulation yet; documented limitation).
* Configurable, recorded assumptions: simulated latency (ms, informational only — the snapshot is not advanced), depth haircut (fraction of displayed depth assumed available, default 1.0), fee schedule version.
* Slippage is reported as `avgFillPrice − bestPriceAtDecision` per unit; it is a diagnostic, not a separate charge (no double counting — Notion 04 §5).
* Fees are computed per fill from the venue fee schedule; mock schedule only. Unknown fee components are not assumed zero: a schedule marked `UNKNOWN` blocks the trade.

## Amendment, 23 December 2026: fill model v2 (`paper-book-walk-v2`), shared buyers
Implemented on `feat/portfolio-breakdown`. Scope decided by the owner on 23 December 2026: all paper portfolios of all users share
one finite market, for buying and for selling. v3 below adds the buying side.

**Defect in v1.** Every order walked the whole snapshot. Two exits of 10 on bids for 10 were both filled, by the same
buyers. Realized paper P&L was too good when several exits met thin bids.

**Rule.** One bid of one order book is sold to once, across all exits and all paper portfolios.
A book is identified by its snapshot id; it belongs to one market and one outcome.

**Algorithm.** An exit gets its part of the bids when it is authorized, in Transaction A:
1. lock the snapshot (transaction-scoped advisory lock `bids:<snapshotId>`);
2. read the *stored* book, the one the order will be executed on;
3. per price: `left = displayed × depth haircut − sold − held`. *Sold* is every recorded sell fill on this snapshot,
   v1 fills included. *Held* is every allocation whose order is still AUTHORIZED, SUBMITTING or UNKNOWN. Not below zero;
4. walk `left` from the best price down to the exit's limit, up to its quantity. An FOK exit that cannot be filled
   completely gets nothing;
5. store the result, one row per price, in `exit_bid_allocations`, in the same transaction as the order.

The simulator fills a sell with its own allocation and nothing else. Prices, fees, limit and time-in-force rules are those
of v1. Slippage is still measured from the best bid of the whole book. v2 left buying unchanged; v3 changes it.

**Priority.** Price first, then time. Time is the order in which exits take the snapshot lock, not the order in which
jobs run. The exit monitor goes through positions by opening time, then report id. So the total sold does not depend on
any order of requests; who is served does. (With limits or FOK the total can depend on who comes first, as in a real book.)

**Consumption and release.** There is no release step. The status of the order decides: while it is unfinished its
allocation is held; once it is executed its fills count instead, in the same commit; if it expires or fails, nothing
counts. Bids that become free are offered to later exits, not to exits that were already authorized.

**Also enforced by the database** (migration 0027): an allocation beyond what is left of a bid is refused, and so is a
sell fill without an allocation, whichever version of the application writes it.

**What the user sees.** An exit that got nothing is CANCELLED with `BIDS_TAKEN_BY_OTHER_EXITS`; the position stays
open. The exit request event records what the book displayed and what was allocated. Orders and events carry the filled
and the remaining quantity.

**Old records are unchanged.** v1 fills, reports, hashes and P&L stay as recorded. Results before and after the change are
not directly comparable where exits shared thin bids. An exit authorized before the change and not yet executed expires
unfilled (`NO_BIDS_ALLOCATED`).

**Consequences and limits:**
- Paper users share buyers: an exit of one can leave less for another within the same snapshot. No identity or order
  is shown, only what is left. There are no pools per user or per portfolio: with them, ten accounts could sell the same ten
  contracts.
- A new snapshot has new buyers, even if it shows the same bids. The mock venue makes one per minute.
- A provider must name one book with one snapshot id; the conformance harness checks it.
- Entries on the same snapshot could still be filled by the same *sellers*. Corrected by v3.

## Amendment, 23 December 2026: fill model v3 (`paper-book-walk-v3`), shared sellers
Implemented on `feat/portfolio-breakdown`. The owner decided the rule; the implementation has not been accepted yet.

**Defect in v1 and v2.** Every entry walked the whole snapshot. Two entries of 10 on offers for 10 bought 20. Paper cost was too
low, and size too large, when several entries met thin offers.

**Rule.** One offer of one order book is bought from once, across all entries, users and portfolios. YES and NO, every market, every
venue and every snapshot have their own offers. Together with v2: **all paper portfolios of all users share the liquidity of a
market, on both sides.**

**Algorithm.** The one of v2, mirrored: lock `asks:<snapshotId>`, stored book, `left = displayed × depth haircut − bought − held`,
walk from the lowest price up to the entry's limit, store in `entry_ask_allocations`. One function serves both sides
(`packages/domain/src/execution/sharedBook.ts`, `apps/api/src/trading/sharedBook.ts`). Consumption and release are as in v2.

**What entries need in addition.** An entry has a risk decision, a report and a cash reservation that depend on its price:
1. It is evaluated on the offers that are left, not on those displayed: price, size, fees, EV, sizing, loss to the stop, and the
   other outcome shown for comparison.
2. Its part is allocated in Transaction A, under the lock. If the offers changed since the evaluation, everything is evaluated again
   there. So the frozen report, the reservation and the risk decision always describe the offers the order can be filled with.
3. If the second evaluation refuses the trade, Transaction A is rolled back and the refusal is recorded, as for any other refusal.

**Priority.** Price, then time of authorization, as in v2. A repeated request returns its first result and does not compete with itself.

**Partial and unfilled entries.** What is not left is not bought. A portfolio's minimum fill ratio (default 0.5) applies to what is left:
an entry that can get less is refused before an order exists (`DEPTH_SUFFICIENT`). Above that, an IOC entry is CANCELLED with its
filled quantity, and an FOK entry fills completely or not at all (`ASKS_TAKEN_BY_OTHER_ENTRIES` if the book alone would have
been enough).

**Also enforced by the database** (migration 0028): no allocation beyond what is left of an offer or above the order's limit, and no
purchase without an allocation.

**What the user sees.** Preview, report and refused decision say that all paper portfolios share the offers, and how much earlier entries
had taken. The report stores it (`liquidity.sharedAsks`). No user, portfolio or order of someone else is named.

### Effect on fairness
- First come, first served, whoever it is. There is no share per user and no priority for size, plan or strategy. The only limits on
  how much one user can take are that user's own risk limits.
- Users are no longer independent. An entry can become dearer, smaller or impossible because someone else was a moment earlier.
  A signal goes to all users at once, so the first of them get the best prices. Later ones pay more or are refused until the next book.
- The more users trade one market, the more entries are refused. That is intended: it is the size of the simulated market.
- Quantities taken are visible, so a user can infer that others are trading a market, but not who.

### Effect on comparability
- **Old records are unchanged.** Fills, reports, hashes and P&L of v1 and v2 stay as recorded. They count as taken on their snapshot, even
  where they took too much.
- Results of v1 and v2 are not comparable with v3 where several entries met thin offers: they bought more, or cheaper, than the market
  offered. Each fill records its model version. Reports and breakdowns separate them; see the next amendment.
- The results of two users, or of two strategies, are not independent samples any more: one can have used the liquidity the other missed.
- An entry authorized before the change and not yet executed expires unfilled (`NO_ASKS_ALLOCATED`), and its reservation is released.

### Consequences and limits
- A new snapshot has new sellers, even if it shows the same offers. The mock venue makes one per minute.
- YES and NO books are separate. On a real venue an offer of YES can be the mirror of a bid for NO; here buying one takes nothing from
  the other.
- Signals are generated on the displayed book and are the same for everyone. Whether a user can still act on one is decided at entry.
- The checks of an entry's stop read the displayed bids: the stop would be sold on a later book.
- The valuation of a portfolio asks what *this* portfolio would get for its positions now, after what was already sold. It does not reserve
  bids, so the values of several portfolios cannot be added up to what all could sell together.

## Amendment, 23 December 2026: integrity and history (migration 0031)
Implemented on `feat/portfolio-breakdown`, not yet accepted. The fill model is still v3: prices, fees, risk rules, limits and priority are unchanged.

**The database limits both sides in the same way.** Whatever the application does, an allocation, and so a fill, is
- within the limit price of its order (until now checked for entries only);
- together with the order's other allocations at most the quantity ordered (new on both sides);
- on one snapshot per order (new on both sides);
- at most what is left of the displayed level, on an AUTHORIZED order of the same side, market and outcome (as before).

**Every order names its model.** `orders.fill_model_version` is set at authorization and cannot change. The database refuses an order without
it, and a fill of another version than its order. An order that another version authorized is not executed: it ends EXPIRED with
`EXECUTION_MODEL_CHANGED` and frees its cash and allocation. Orders from before 0031 keep NULL; their fills name their model.

**A repeated request returns its first result**, for entries and exits, one after the other or at once, also when the venue is down, the
book is stale by now, the position is closed or the limits are used up. The answer carries `replayed: true`. Details:
- **It costs nothing.** The first result is looked up before anything else: the venue is not asked, nothing is evaluated, written or locked. Two more
  checks, under the lock and after a failure, are for requests that arrive at the same moment. The unique key in the database is the last resort.
- The same key with a different request is a conflict (409). So is another exit while one is running.
- **A refused request is not bound to its key.** It created no order, so a repetition is a new attempt on the current book and may
  succeed. Every refusal is recorded. Whoever must not trade later has to stop repeating.

**Results of different versions are kept apart.**
- The portfolio has a breakdown by simulator version. A trade filled by two versions has a group of its own and counts to neither.
- History, exports, reports and the performance page show the version. History can be filtered by it.
- Wherever a total mixes versions, or contains an older one, the page says that the results are not directly comparable, and why. Totals still
  include every trade: they are the account's actual cash and P&L.
- Nothing is recalculated. A trade without fills shows the version it was authorized under, but does not make a total "mixed".
- The version is read from the fills each time, not stored a second time on the report. That costs about 8 µs per report; see the baseline in
  [the performance notes](../perf/README.md).

**What prevents double allocation.** Three things, each sufficient alone: the lock per snapshot, the database guard that locks and adds up
itself, and the row of the market, which every authorization updates first. The last one is a side effect and not relied on.

## Known limitations
No queue position, no adverse selection model, no book evolution, no latency effects. Reports label every paper execution `PAPER / SIMULATED` with the fill model version, so results are never presented as achievable live fills.
