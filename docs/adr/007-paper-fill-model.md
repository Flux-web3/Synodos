# ADR-007 — Deterministic paper fill model and decimal arithmetic

**Status:** Proposed · **Traceability:** SYN-27/28; Notion 04 §5, §9; Notion 07 §EV contract

## Decision
* All financial arithmetic uses `decimal.js` (precision 40, `ROUND_HALF_EVEN` for display; explicit rounding at venue tick/lot boundaries). No JavaScript `number` is used for money, price or quantity. Values cross the API and DB as decimal strings.
* **Fill model v1 (`paper-book-walk-v1`)**: a taker order walks the persisted book snapshot level by level on the opposite side, up to the limit price. Fill price per slice = level price. Remaining quantity is handled per time-in-force from the venue capability profile: `IOC` cancels remainder (partial fill), `FOK` fills all-or-nothing, `GTC` rests unfilled in Sprint 0 (no queue simulation yet; documented limitation).
* Configurable, recorded assumptions: simulated latency (ms, informational only — the snapshot is not advanced), depth haircut (fraction of displayed depth assumed available, default 1.0), fee schedule version.
* Slippage is reported as `avgFillPrice − bestPriceAtDecision` per unit; it is a diagnostic, not a separate charge (no double counting — Notion 04 §5).
* Fees are computed per fill from the venue fee schedule; mock schedule only. Unknown fee components are not assumed zero: a schedule marked `UNKNOWN` blocks the trade.

## Amendment, 23 December 2026: fill model v2 (`paper-book-walk-v2`), shared buyers
Implemented on `feat/portfolio-breakdown`; not yet accepted by the owner.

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
of v1. Slippage is still measured from the best bid of the whole book. Buying is unchanged.

**Priority.** Price first, then time. Time is the order in which exits take the snapshot lock, not the order in which
jobs run. The exit monitor goes through positions by opening time, then report id. So the total sold does not depend on
any order of requests; who is served does. (With limits or FOK the total can depend on who comes first, as in a real book.)

**Consumption and release.** There is no release step. The status of the order decides: while it is unfinished its
allocation is held; once it is executed its fills count instead, in the same commit; if it expires or fails, nothing
counts. Bids that become free are offered to later exits, not to exits that were already authorized.

**Also enforced by the database** (migration 0017): an allocation beyond what is left of a bid is refused, and so is a
sell fill without an allocation, whichever version of the application writes it.

**What the user sees.** An exit that got nothing is CANCELLED with `BIDS_TAKEN_BY_OTHER_EXITS`; the position stays
open. The exit request event records what the book displayed and what was allocated. Orders and events carry the filled
and the remaining quantity.

**Old records are unchanged.** v1 fills, reports, hashes and P&L stay as recorded. Results before and after the change are
not directly comparable where exits shared thin bids. An exit authorized before the change and not yet executed expires
unfilled (`NO_BIDS_ALLOCATED`).

**Consequences and limits:**
- Paper users share buyers: an exit of one can leave less for another within the same snapshot. No identity or order
  is shown, only what is left. Allocation per portfolio would be the alternative; it would let ten accounts sell the same ten
  contracts.
- A new snapshot has new buyers, even if it shows the same bids. The mock venue makes one per minute.
- A provider must name one book with one snapshot id; the conformance harness checks it.
- Entries on the same snapshot can still be filled by the same *sellers*. That is the same defect on the other side of the
  book; it was not part of this change.

## Known limitations
No queue position, no adverse selection model, no book evolution, no latency effects. Reports label every paper execution `PAPER / SIMULATED` with the fill model version, so results are never presented as achievable live fills.
