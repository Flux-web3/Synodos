import type { VenueConnectionCapability } from '@synodos/domain';

/**
 * Venue ACCOUNT-CONNECTION capability register (future; nothing here is enabled).
 *
 * Separate from data rights (registry.ts / DEFAULT_DATA_RIGHTS_POLICIES) and from order semantics
 * (capability profiles). No venue is APPROVED_IN_WRITING and no venue's no-withdrawal boundary is
 * verified, so evaluateVenueGrant() rejects every possible grant in this release.
 * Source: docs/venue-account-authorization.md (founder-confirmed 22 Nov 2026).
 */
export const VENUE_CONNECTION_CAPABILITIES: readonly VenueConnectionCapability[] = [
  {
    venue: 'kalshi',
    // Kalshi Institutional Support, 22 Nov 2026: customer account connection and order submission
    // through SYNODOS fall under the ISV programme, which is not onboarding new ISVs; SYNODOS is
    // on the waitlist. Do not implement or enable until WRITTEN ISV approval exists.
    accountConnection: 'WAITLISTED',
    noWithdrawalEnforcement: 'UNVERIFIED',
    supportedMethods: [],
    unattendedSigningSupported: null,
    evidence: 'Kalshi Institutional Support response, 22 Nov 2026 (ISV programme waitlist)',
    lastVerified: '2026-11-22',
  },
  {
    venue: 'polymarket',
    // Builder/Relayer credentials are not the customer's wallet signer; remote builder signing does
    // not delegate the customer's signer or approve custody/autonomous execution.
    accountConnection: 'NOT_ASSESSED',
    noWithdrawalEnforcement: 'UNVERIFIED',
    supportedMethods: ['EXTERNAL_WALLET_SIGNER'],
    unattendedSigningSupported: null,
    evidence: 'docs/venue-account-authorization.md §5; SYN-62 signer model unproven',
    lastVerified: '2026-11-22',
  },
  {
    venue: 'opinion',
    // Public OpenAPI is read-only; orders use the CLOB SDK and builder approval is separate.
    accountConnection: 'NOT_ASSESSED',
    noWithdrawalEnforcement: 'UNVERIFIED',
    supportedMethods: ['EXTERNAL_WALLET_SIGNER'],
    unattendedSigningSupported: null,
    evidence: 'docs/venue-account-authorization.md §5',
    lastVerified: '2026-11-22',
  },
  {
    venue: 'predict_fun',
    // Wallet-signed orders; the Predict Account flow exposes an exportable private key, which SYNODOS
    // must never request or store as a shortcut.
    accountConnection: 'NOT_ASSESSED',
    noWithdrawalEnforcement: 'UNVERIFIED',
    supportedMethods: ['EXTERNAL_WALLET_SIGNER'],
    unattendedSigningSupported: null,
    evidence: 'docs/venue-account-authorization.md §5',
    lastVerified: '2026-11-22',
  },
  {
    venue: 'sx_bet',
    accountConnection: 'NOT_ASSESSED',
    noWithdrawalEnforcement: 'UNVERIFIED',
    supportedMethods: [],
    unattendedSigningSupported: null,
    evidence: 'Service Terms: personal non-commercial licence; written permission required',
    lastVerified: '2026-11-22',
  },
  {
    venue: 'robinhood',
    accountConnection: 'BLOCKED',
    noWithdrawalEnforcement: 'NOT_ENFORCEABLE',
    supportedMethods: [],
    unattendedSigningSupported: false,
    evidence: 'Research/monitoring only; never an execution venue',
    lastVerified: '2026-11-22',
  },
  {
    venue: 'mock',
    accountConnection: 'BLOCKED',
    noWithdrawalEnforcement: 'NOT_ENFORCEABLE',
    supportedMethods: [],
    unattendedSigningSupported: false,
    evidence: 'Synthetic development venue; has no accounts',
    lastVerified: '2026-11-22',
  },
  {
    venue: 'mock_alt',
    accountConnection: 'BLOCKED',
    noWithdrawalEnforcement: 'NOT_ENFORCEABLE',
    supportedMethods: [],
    unattendedSigningSupported: false,
    evidence: 'Second synthetic development venue (venue-isolation fixture); has no accounts',
    lastVerified: '2026-11-24',
  },
];

export function getConnectionCapability(venue: string): VenueConnectionCapability | null {
  return VENUE_CONNECTION_CAPABILITIES.find((c) => c.venue === venue) ?? null;
}
