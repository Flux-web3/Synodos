# ADR-010 — Live trading is structurally absent in the initial release

**Status:** Proposed · **Traceability:** brief §2; Notion 03 §Environments; DEC-004/005; Launch Gates C/D

## Decision
* There is **no** live execution adapter, flag, environment variable or UI control. "Disabled" is not enough: an absent code path cannot be switched on accidentally.
* Type level: `ExecutionMode = 'PAPER'` only. The `MarketDataProvider` port has no order methods.
* Database level: `portfolios.mode`, `orders.mode`, `trade_reports.mode` have `CHECK (mode = 'PAPER')`.
* Robinhood is registered as `RESEARCH_MONITORING_ONLY`; the registry rejects any execution role for it.

## Scope clarification
This ADR excludes **customer venue-account connection and live order execution from the current release**. It does not remove the longer-term product direction to let users connect their existing venue accounts through venue-approved API/OAuth/delegated authorization or external wallet signing. SYNODOS application login is separate; venue passwords are never collected. The future model must have a venue-enforced no-withdrawal/no-transfer boundary. See [venue-account-authorization.md](../venue-account-authorization.md).

## To change this
A future live path needs: a new ADR superseding this one; a separate, network-isolated execution service; approved signer model (DEC-004); written venue permission; legal sign-off; kill switch; a migration altering the CHECK constraints; and owner approval.
