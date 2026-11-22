# ADR-010 — Live trading is structurally absent in the initial release

**Status:** Proposed · **Traceability:** brief §2; Notion 03 §Environments; DEC-004/005; Launch Gates C/D

## Decision
* There is **no** live execution adapter, flag, environment variable or UI control. "Disabled" is not enough: an absent code path cannot be switched on accidentally.
* Type level: `ExecutionMode = 'PAPER'` only. The `MarketDataProvider` port has no order methods.
* Database level: `portfolios.mode`, `orders.mode`, `trade_reports.mode` have `CHECK (mode = 'PAPER')`.
* Robinhood is registered as `RESEARCH_MONITORING_ONLY`; the registry rejects any execution role for it.

## To change this
A future live path needs: a new ADR superseding this one; a separate, network-isolated execution service; approved signer model (DEC-004); written venue permission; legal sign-off; kill switch; a migration altering the CHECK constraints; and owner approval.
