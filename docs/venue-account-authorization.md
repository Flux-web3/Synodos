# Venue account authorization model

**Status:** Founder-confirmed product direction, 22 November 2026. This document defines the target product/security model; it does not approve live execution, a particular venue connector, a licence or a regulatory perimeter.

## 1. Two separate identity domains

### SYNODOS application identity

Every user creates and signs in to a **SYNODOS account**. This authenticates the user to SYNODOS and controls access to the application workspace, settings, saved research, subscriptions, alerts, paper portfolio and user-owned records. The current code's registration, password, reset and session flows are for this SYNODOS account.

### Prediction-market venue authorization

A user already has an account at the prediction-market venue. SYNODOS does not ask for that venue's website username or password, does not scrape or automate venue web login, and does not impersonate a user through a browser session.

The user separately connects their existing venue account through the venue's officially supported mechanism. Depending on the platform, this may be:
- OAuth, an approved delegated-authorization or partner flow;
- a venue-issued API key/token with explicit read and trade scopes; or
- an external wallet connection and signer, such as a WalletConnect-compatible flow where the venue is wallet-native.

These mechanisms are not interchangeable. WalletConnect is a wallet transport/connection layer, not a universal connector for centralized venues and not automatically an unattended delegated signer. A signed message that proves wallet control is not necessarily authorization for trade execution. A venue application API key (for example, a builder/project key) is not automatically the customer's account signer.

## 2. Intended permission boundary

The intended future connection may provide:
- read-only access to the user's permitted account/trading state (for example, balances, positions, orders and fills, where the venue allows);
- permitted trade/order actions on the user's behalf, such as placing, amending, cancelling or closing an order/position through the venue's approved interfaces; and
- status/reconciliation reads required to prove the actual venue state.

It must not provide or request:
- venue website passwords or recovery credentials;
- withdrawal permissions;
- arbitrary deposits, transfers, asset movements, bridge or wallet-sweep operations;
- seed phrases, unrestricted root/private keys or equivalent master signing authority; or
- access to any other user's venue account.

**No-withdrawal is a technical and contractual control, not a UI promise.** The connector must inspect and record the venue's actual permission model. If a venue-issued credential can withdraw or transfer funds and that authority cannot be disabled or constrained, the credential must not be used for hosted SYNODOS execution. Do not enable that venue's hosted execution until a sanctioned, independently reviewed signer model proves the restriction.

A trade-only permission does not itself establish that SYNODOS is legally non-custodial or outside a regulated intermediary category. Legal classification depends on the actual service, control, execution, jurisdiction and contracts.

## 3. Connection lifecycle

1. User signs in to SYNODOS.
2. User selects a supported venue and is shown the exact proposed scopes, why they are needed, how orders could be submitted, what SYNODOS cannot do, and how to revoke access.
3. The user completes the venue's official authorization ceremony. SYNODOS never asks for the venue's account password.
4. SYNODOS validates the grant against the venue's documented scopes and account identity. Store only a non-secret account reference in ordinary application data.
5. If a venue-issued secret/token must be held for the sanctioned integration, store it encrypted with managed key protection, restrict access to the connector execution service, isolate it per user/venue connection, rotate it, and never place it in browser code, logs, analytics, prompts or LLM context.
6. Record connection state, authorization method, exact scopes, issue/expiry times, last validation, venue/account reference, revocation state and consent evidence. Never store the secret itself in an audit report.
7. Revalidate the grant and venue capability before each live order. Expiry, revocation, permission drift, account mismatch, unsupported scope or venue status uncertainty blocks new orders.
8. Provide a clear disconnect/revoke flow. Where venue revocation is available, invoke it; otherwise revoke/delete local credentials and clearly disclose any venue-side action the user must take. Reconcile existing orders and positions rather than implying that disconnect closes them.

## 4. Order authorization is separate from account connection

A successful connection proves only that a specific venue grant exists. It does not authorize every strategy, market, order size or autonomous action.

The product must separately define and record:
- whether each order requires a fresh user confirmation; or
- whether the user can opt into a bounded strategy authorization, limited by named venue, market/category, strategy, notional/exposure caps, time window, order types, loss limits and revocation.

Per-order approval versus autonomous execution remains an open product decision and must be evaluated per venue. Never infer autonomous permission from an API key, OAuth token, wallet connection or prior order.

Before accepting an order, the server must enforce user ownership, live-release eligibility, jurisdiction and venue eligibility, venue/data/trading rights, current authorization scopes, instrument/order semantics, risk limits, idempotency, freshness and kill-switch status. The research/LLM layer must never receive signer secrets or submit orders directly.

## 5. Venue-specific capability assessment

Maintain a separate capability profile for every venue, including:
- data API and commercial data rights;
- customer account-connection method;
- order-write and cancellation methods;
- signer/key location and whether user-present approval is required;
- whether unattended signing is officially supported;
- permission granularity and evidence that withdrawals/transfers are disabled;
- expiry and revocation behaviour;
- account types, geography and user eligibility;
- rate limits, fee model, order lifecycle, fills, settlement and reconciliation; and
- written multi-customer/SaaS, router and partner permission.

Examples from current research:
- **Kalshi:** Institutional Support's 22 November 2026 response says a data-only license is available subject to registered-business KYB and a signed agreement/Order Form. The same response says new ISVs are not currently being onboarded and SYNODOS is on the waitlist. Data-only licensing does not authorize customer account connection or order routing; separate broker-registration analysis is required before introducing/routing orders.
- **Opinion:** public OpenAPI is documented as read-only; order operations use the CLOB SDK and builder approval is a separate requirement. Verify the exact TypeScript SDK, user signer and no-withdrawal model before execution.
- **Predict.fun:** current docs describe an application API key plus a wallet-specific JWT obtained through a signed message; orders are wallet-signed. Its Predict Account flow documents an associated Privy wallet and an exportable private key. SYNODOS must not request/store that unrestricted customer key as a shortcut; validate a sanctioned wallet-present or constrained delegated alternative.
- **Polymarket:** distinguish Builder/Relayer credentials from the customer's wallet signer. A builder integration or remote builder signing does not itself delegate the customer's signer or approve custody/autonomous execution.

These notes are research inputs, not approval. Revalidate official terms, technical docs and contracts before each connector release.

## 6. Current release boundary

The current SYNODOS release is **Observe + Paper only**. It has a SYNODOS application login but no customer venue-account connection, customer trade credential, live order-write endpoint, customer wallet signer or real-money position management. Existing paper trading uses virtual capital and synthetic/replay fixtures as documented.

Future live venue connectivity and execution remain outside the current MVP and require all of:
1. written venue/API/router and multi-customer permission;
2. commercial data rights for every data operation (ingestion, storage, derived metrics, display, alerts, reports and export);
3. jurisdiction-specific regulatory/legal classification and venue/user eligibility;
4. proven no-withdrawal/no-transfer authorization and signer design;
5. independent security and privacy review;
6. complete order/fill/cancel/reconciliation and Trade Decision Report lifecycle; and
7. explicit product-owner approval of the release and selected execution mode.

## 7. Implementation status (22 November 2026)

Implemented as **disabled, fail-closed** code. There is no route, table, connector or credential in this release. See [identity-venue-authorization-audit.md](identity-venue-authorization-audit.md).

- `packages/domain/src/venues/authorization.ts`:
  - the grant model, with no password method;
  - permitted and prohibited scopes, with unknown scopes rejected;
  - `evaluateVenueGrant` (connection approval, verified no-withdrawal, supported method, expiry, revocation, fresh validation);
  - `authorizeLiveOrder` (ownership, scope, separate order authorization). It always rejects while `LIVE_EXECUTION_RELEASED = false`.
- `packages/venues/src/connections.ts`: per-venue connection capability. No venue is approved. Kalshi is `WAITLISTED` (ISV programme).
- `apps/api/src/security/secrets.ts`: `RedactedSecret` and the AES-256-GCM `CredentialVault` (key ids, owner-bound associated data, rotation). Unwired.
- Log and audit redaction of credential-shaped fields.
