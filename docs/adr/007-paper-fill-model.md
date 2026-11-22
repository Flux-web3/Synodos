# ADR-007 — Deterministic paper fill model and decimal arithmetic

**Status:** Proposed · **Traceability:** SYN-27/28; Notion 04 §5, §9; Notion 07 §EV contract

## Decision
* All financial arithmetic uses `decimal.js` (precision 40, `ROUND_HALF_EVEN` for display; explicit rounding at venue tick/lot boundaries). No JavaScript `number` is used for money, price or quantity. Values cross the API and DB as decimal strings.
* **Fill model v1 (`paper-book-walk-v1`)**: a taker order walks the persisted book snapshot level by level on the opposite side, up to the limit price. Fill price per slice = level price. Remaining quantity is handled per time-in-force from the venue capability profile: `IOC` cancels remainder (partial fill), `FOK` fills all-or-nothing, `GTC` rests unfilled in Sprint 0 (no queue simulation yet; documented limitation).
* Configurable, recorded assumptions: simulated latency (ms, informational only — the snapshot is not advanced), depth haircut (fraction of displayed depth assumed available, default 1.0), fee schedule version.
* Slippage is reported as `avgFillPrice − bestPriceAtDecision` per unit; it is a diagnostic, not a separate charge (no double counting — Notion 04 §5).
* Fees are computed per fill from the venue fee schedule; mock schedule only. Unknown fee components are not assumed zero: a schedule marked `UNKNOWN` blocks the trade.

## Known limitations
No queue position, no adverse selection model, no book evolution, no latency effects. Reports label every paper execution `PAPER / SIMULATED` with the fill model version, so results are never presented as achievable live fills.
