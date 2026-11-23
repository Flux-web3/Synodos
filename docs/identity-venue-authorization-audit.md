# Identity and venue-authorization implementation audit

**Date:** 22 Nov 2026
**Scope:** the whole repository on branch `ccr-96db0a47-351uhr` (PR #1), after the founder-confirmed
model in [venue-account-authorization.md](venue-account-authorization.md) (commit `ebb035f`).
**Release:** Observe + Paper only. Nothing was enabled, deployed or merged.

## 1. Method

1. A repository-wide search over all TypeScript/TSX/SQL for `wallet | signer | seed phrase | mnemonic |
   private key | withdraw | deposit | transfer | oauth | api key | access/refresh token | venue
   password/login/credential/account | walletconnect | live order/execution`. Every hit was inspected.
2. A full inventory of API routes and of the database schema (`information_schema`).
3. A line-by-line read of the auth service and routes, session hooks, CSRF and proxy-secret hooks, the
   logger, the audit writer, the market-data provider port, the conformance harness, the venue registry,
   the data-rights seeding, the web auth pages, the settings page and the app shell.
4. Each conclusion was then pinned with a regression test. Two of those tests were mutation-checked.

## 2. Confirmed compliant (no change needed)

| Area | Evidence |
| --- | --- |
| **One application login** | SYNODOS accounts only: `apps/api/src/auth/*`. The routes are `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/session`, `/auth/password-reset/*` and `/auth/password/change`. No route connects, authorizes or logs in to a venue |
| **No venue credential collection** | No input, column, table or route accepts a venue username, password, seed phrase, private key, API key or token. The only "deposit" in the code is the ledger entry type `SIMULATED_DEPOSIT` (virtual paper capital) |
| **Tenant ownership** | Every user-owned query is keyed by `user_id`; cross-tenant tests cover reports, exports, exits, portfolio and idempotency keys. Migration 0008 makes ownership columns immutable for the runtime role |
| **Read-only market-data port** | `MarketDataProvider` exposes discovery, books, status, resolution, history, fees and capability profiles only. The conformance harness rejects execution methods |
| **No live execution path** | `ExecutionPort` has one implementation, the paper simulator. `CHECK (mode = 'PAPER')` exists on portfolios, reports and orders; `venues.execution_eligible` is `CHECK = false`; the risk service fails `MODE_PAPER_ONLY`; `/health` reports `liveTrading: false` |
| **Sessions and CSRF** | Server-side hashed tokens, `__Host-` cookies, idle and absolute expiry, revocation, CSRF header plus Origin check, proxy secret. Audited in WP1 |
| **Data rights fail closed** | Every real venue is non-ALLOW by default. Kalshi is `WRITTEN_AGREEMENT_REQUIRED` and therefore not ALLOW |

## 3. Defects and gaps found (all fixed in this package)

| ID | Sev. | Where | Finding | Fix | Test |
| --- | --- | --- | --- | --- | --- |
| V1 | Medium | (absent) | The venue-authorization model existed **only in documentation**. No code-level gate would have rejected: a grant carrying withdrawal or transfer scopes; a venue whose no-withdrawal boundary is unverified; an expired, revoked or unvalidated grant; another user's grant; or an order backed by a connection alone. The first connector could have been built without any of these controls | `packages/domain/src/venues/authorization.ts`: grant schema (no password method), permitted vs prohibited scopes (unknown scopes rejected), `evaluateVenueGrant` (fail closed, all reasons reported) and `authorizeLiveOrder` (single server-side gate; separate per-order or bounded-strategy order authorization; ownership checks). It **always rejects** via the hard-coded `LIVE_EXECUTION_RELEASED = false` | `venue-authorization.test.ts` (23 tests) |
| V2 | Medium | `packages/venues/src/registry.ts` (Kalshi) | Kalshi's record was last verified on 31 Oct. It did not reflect the 22 Nov response: account connection and order submission fall under the **ISV programme (waitlisted)**, and the data-only route needs **KYB plus a signed agreement and Order Form** | Registry evidence and open issues updated. A new `VENUE_CONNECTION_CAPABILITIES` register (`packages/venues/src/connections.ts`) records Kalshi as `WAITLISTED`, every other venue as not approved, and no-withdrawal as unverified everywhere | `mock.test.ts`: register covers every venue and approves none; Kalshi waitlisted; Kalshi data not ALLOW |
| V3 | Medium | `apps/api/src/logger.ts` | Redaction paths were `*.password`, `*.token`, … which pino matches **only one level deep**. A top-level `log.info({ token })` or any credential-shaped key (`apiKey`, `privateKey`, `seedPhrase`, `accessToken`, …) would have been logged in clear. The proxy-secret header was not listed either | Twenty sensitive keys are redacted at the top level, one level and two levels deep, plus the `x-synodos-proxy-auth` header | `identity-separation.test.ts` "structured logs redact…" (mutation-checked: fails without the fix) |
| V4 | Low | `apps/api/src/audit.ts` | Audit metadata was stored verbatim ("must not contain secrets" was a comment, not a control) | `redactSensitive()` applied to all metadata, recursively | "audit metadata redacts sensitive keys at any depth" |
| V5 | Low | `packages/venues/src/conformance.ts` | The forbidden-method list on the read-only provider port missed `deposit`, signing, credential and account-connection methods | Extended to 19 methods (order, account, credential, signing, fund movement) | "conformance harness rejects a provider exposing account, signing or fund-movement methods" |
| V6 | Low | `apps/web` login page | The sign-in screen did not say that it is a SYNODOS-only login. Register did, partially | Login and register both state "SYNODOS account only — not a login to any prediction-market venue" and list what is never requested | E2E "auth screens collect only SYNODOS credentials" |

**Not added, deliberately:** a database table for venue grants or credentials, an API route, a
connector, or an environment variable for vault keys. The current MVP must remain **completely free of
customer trading credentials**. Storage arrives with the first connector ADR, together with a migration
whose `CHECK` constraints mirror the prohibited-scope list. The secret primitives in
`apps/api/src/security/secrets.ts` (`RedactedSecret`, AES-256-GCM `CredentialVault` with key ids,
owner-bound associated data and rotation) are tested and **wired to nothing**.

## 4. Documentation / code mismatches

| Item | Status |
| --- | --- |
| Kalshi registry vs the 22 Nov Kalshi response | Fixed (V2) |
| `security.md` "no venue credential storage exists" vs the new vault primitive | Still true: the vault stores nothing and is unwired. Wording clarified |
| ADR-012 / `venue-account-authorization.md` require secret redaction | Previously documented only; now implemented (V3, V4) |
| Email verification (FR-001, owner identity direction (22 Nov, unnumbered)) | **Not implemented.** Documented as planned in WP4; no document claims otherwise |
| MFA | Not implemented; shown as "planned" in the design. Not claimed anywhere |

## 5. Venue-specific blockers

| Venue | Account connection / orders | Data |
| --- | --- | --- |
| **Kalshi** | **Blocked: ISV programme waitlist.** No implementation or enablement until written ISV approval. Broker-registration analysis is required before routing | **Blocked** until registered-business KYB, a signed data licence and an Order Form are in place |
| Polymarket | Not assessed. Builder/Relayer credentials are not the customer signer | Written agreement required (Terms, 11 Aug 2026) |
| Opinion | Not assessed. Public OpenAPI is read-only; orders need the CLOB SDK plus builder approval | Commercial use unconfirmed |
| Predict.fun | Not assessed. The exportable-private-key flow must never be used | Commercial use unconfirmed |
| SX Bet | Not assessed | Written agreement required |
| Robinhood | Blocked: research and monitoring only | Unknown |

## 6. Verification

The test counts and gate results are in the report for this work package and on the PR's hosted checks.
