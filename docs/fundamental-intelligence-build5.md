# Fundamental Intelligence — Build 5

## Scope

Build 5 adds an owner-managed canonical coin registry and safe alias lifecycle. Event ingestion must not infer a coin from a ticker alone.

## Identity rules

- Canonical assets are recorded with a stable internal asset ID, uppercase symbol, name, canonical chain identifier, optional contract address, identity status and HTTPS evidence reference.
- A verified identity requires an explicit operator action and a chain identifier. For native assets, use a stable chain namespace (for example, CAIP-2 style).
- The registry and aliases are append-only and runtime read-only.
- Ticker, project name, exchange symbol, contract and legacy symbol are aliases, not canonical identity. A single alias mapping to multiple asset identities is AMBIGUOUS and must never be resolved automatically.
- Any alias mapped to an AMBIGUOUS or UNVERIFIED asset also returns AMBIGUOUS.
- Alias validity is time-bounded. Retirement is recorded in a separate append-only table with reason and HTTPS evidence; no historical alias row is overwritten.

## Operator commands

Register a verified asset (use the canonical chain and contract for the actual token):

\`pnpm --filter @synodos/api fundamental:asset:register --id ethereum-mainnet-eth --symbol ETH --name Ethereum --chain eip155:1 --evidence https://ethereum.org/en/what-is-ethereum/ --alias EXCHANGE_SYMBOL=ETHUSDT\`

The command uses the migration/owner database connection in production, inserts the identity and aliases in one transaction, and always creates the new record as VERIFIED. It does not automatically make an existing ambiguous identity verified; that requires a separately reviewed new canonical record and fresh alias assignments.

Retire a bad or superseded alias:

\`pnpm --filter @synodos/api fundamental:asset:alias:retire --alias-id <alias-uuid> --reason "Exchange mapping superseded" --evidence https://example.org/evidence\`

Retirement records are immutable. The alias resolver excludes retired aliases while retaining their historical evidence.

## API and product

- \`GET /fundamental/assets?q=<text>&limit=25\` is authenticated and returns verified assets only.
- Search matches symbol, canonical name and active aliases. Retired or time-invalid aliases are excluded.
- The Fundamentals page can filter events by a verified coin and search the verified asset registry.
- Asset identity evidence, ambiguous and unverified identities are never returned to ordinary users.
- Event-to-asset linking remains separately evidence-based and rights-gated; registry presence alone does not assert that an event impacts a coin.

## Explicit exclusions

This does not add real crypto price/volume feeds, surge attribution, forecasts, or live trading. It does not automatically import a third-party coin catalogue or trust vendor tickers. Initial asset identities must be curated by an owner from suitable primary evidence.

## Validation

Resolver collision, alias-retirement, verified-only search and authenticated route tests are authored. No local test, typecheck, migration or build pass is claimed. Migration 0021 is not applied to production.
