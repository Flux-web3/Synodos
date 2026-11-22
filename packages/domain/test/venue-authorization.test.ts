import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  authorizeLiveOrder,
  AuthorizationMethod,
  evaluateVenueGrant,
  LIVE_EXECUTION_RELEASED,
  PERMITTED_SCOPES,
  PROHIBITED_SCOPES,
  type VenueConnectionCapability,
} from '../src';

const NOW = new Date('2026-11-22T12:00:00Z');
const USER = randomUUID();

// A hypothetical venue whose connection WOULD be acceptable, used to isolate each failure reason.
const approved: VenueConnectionCapability = {
  venue: 'hypothetical',
  accountConnection: 'APPROVED_IN_WRITING',
  noWithdrawalEnforcement: 'VERIFIED_TECHNICAL_AND_CONTRACTUAL',
  supportedMethods: ['OAUTH_DELEGATED'],
  unattendedSigningSupported: false,
  evidence: 'test fixture',
  lastVerified: '2026-11-22',
};
const grant = (over: Record<string, unknown> = {}) => ({
  grantId: randomUUID(),
  userId: USER,
  venue: 'hypothetical',
  accountReference: 'acct-public-123',
  method: 'OAUTH_DELEGATED',
  scopes: ['ACCOUNT_READ', 'ORDERS_READ', 'ORDER_PLACE', 'ORDER_CANCEL'],
  issuedAt: '2026-11-22T11:00:00Z',
  expiresAt: '2026-11-23T11:00:00Z',
  lastValidatedAt: '2026-11-22T11:55:00Z',
  validation: 'VALID',
  revokedAt: null,
  credentialRef: 'vault:conn-1',
  ...over,
});

describe('venue authorization grants (future model, fail closed)', () => {
  it('a fully compliant grant on an approved venue is usable — the baseline for every other test', () => {
    const r = evaluateVenueGrant(grant(), approved, NOW);
    expect(r).toEqual({
      usable: true,
      reasons: [],
      permittedScopes: ['ACCOUNT_READ', 'ORDERS_READ', 'ORDER_PLACE', 'ORDER_CANCEL'],
    });
  });

  it.each(PROHIBITED_SCOPES)('rejects a grant carrying the prohibited scope %s', (scope) => {
    const r = evaluateVenueGrant(
      grant({ scopes: ['ORDER_PLACE', scope.toLowerCase()] }),
      approved,
      NOW,
    );
    expect(r.usable).toBe(false);
    expect(r.reasons).toContain(`PROHIBITED_SCOPE:${scope}`);
  });

  it('rejects unknown scopes instead of ignoring them', () => {
    const r = evaluateVenueGrant(grant({ scopes: ['ORDER_PLACE', 'MANAGE_FUNDS'] }), approved, NOW);
    expect(r.reasons).toEqual(['UNKNOWN_SCOPE:MANAGE_FUNDS']);
  });

  it('the permitted set contains reads and order actions only — nothing that moves funds', () => {
    expect(
      PERMITTED_SCOPES.some((s) => /WITHDRAW|DEPOSIT|TRANSFER|KEY|SEED|SIGNER|PASSWORD/.test(s)),
    ).toBe(false);
  });

  it('has no password / website-login authorization method', () => {
    expect(AuthorizationMethod.options.some((m) => /PASSWORD|LOGIN|SCRAPE|BROWSER/.test(m))).toBe(
      false,
    );
    expect(evaluateVenueGrant(grant({ method: 'VENUE_PASSWORD' }), approved, NOW).reasons).toEqual([
      'GRANT_INVALID_SHAPE',
    ]);
  });

  it('a venue that cannot verify the no-withdrawal boundary is never usable, even with an approved connection', () => {
    for (const enforcement of ['UNVERIFIED', 'NOT_ENFORCEABLE'] as const) {
      const r = evaluateVenueGrant(
        grant(),
        { ...approved, noWithdrawalEnforcement: enforcement },
        NOW,
      );
      expect(r.reasons).toEqual(['NO_WITHDRAWAL_NOT_VERIFIED']);
    }
  });

  it('unknown venue capability fails closed', () => {
    expect(evaluateVenueGrant(grant(), null, NOW).reasons).toContain('CONNECTION_NOT_APPROVED');
    expect(evaluateVenueGrant(grant(), { ...approved, venue: 'other' }, NOW).reasons).toContain(
      'VENUE_MISMATCH',
    );
    for (const c of ['NOT_ASSESSED', 'BLOCKED', 'WAITLISTED'] as const)
      expect(
        evaluateVenueGrant(grant(), { ...approved, accountConnection: c }, NOW).reasons,
      ).toEqual(['CONNECTION_NOT_APPROVED']);
  });

  it('revocation and expiry take effect immediately', () => {
    expect(
      evaluateVenueGrant(grant({ revokedAt: '2026-11-22T11:59:00Z' }), approved, NOW).reasons,
    ).toEqual(['GRANT_REVOKED']);
    expect(
      evaluateVenueGrant(grant({ expiresAt: '2026-11-22T12:00:00Z' }), approved, NOW).reasons,
    ).toEqual(['GRANT_EXPIRED']);
  });

  it('requires a fresh successful validation', () => {
    expect(
      evaluateVenueGrant(grant({ validation: 'UNVALIDATED', lastValidatedAt: null }), approved, NOW)
        .reasons,
    ).toEqual(['GRANT_NOT_VALIDATED']);
    expect(evaluateVenueGrant(grant({ validation: 'INVALID' }), approved, NOW).reasons).toEqual([
      'GRANT_NOT_VALIDATED',
    ]);
    expect(
      evaluateVenueGrant(grant({ lastValidatedAt: '2026-11-22T11:30:00Z' }), approved, NOW).reasons,
    ).toEqual(['GRANT_VALIDATION_STALE']);
  });

  it('rejects a method the venue does not support', () => {
    expect(
      evaluateVenueGrant(grant({ method: 'EXTERNAL_WALLET_SIGNER' }), approved, NOW).reasons,
    ).toEqual(['METHOD_NOT_SUPPORTED_BY_VENUE']);
  });
});

describe('live order gate (no live execution in this release)', () => {
  const orderHash = 'a'.repeat(64);
  const base = {
    requestingUserId: USER,
    venue: 'hypothetical',
    orderHash,
    scopeNeeded: 'ORDER_PLACE' as const,
    grant: grant(),
    capability: approved,
    orderAuthorization: {
      mode: 'PER_ORDER_CONFIRMATION' as const,
      userId: USER,
      orderHash,
      confirmedAt: NOW.toISOString(),
    },
    now: NOW,
  };

  it('the release gate is a hard-coded constant and always rejects, even when everything else passes', () => {
    expect(LIVE_EXECUTION_RELEASED).toBe(false);
    expect(authorizeLiveOrder(base)).toEqual({
      decision: 'REJECT',
      reasons: ['LIVE_EXECUTION_NOT_RELEASED'],
    });
  });

  it('a connected account is not blanket permission: an order still needs its own authorization', () => {
    expect(authorizeLiveOrder({ ...base, orderAuthorization: null }).reasons).toContain(
      'ORDER_AUTHORIZATION_MISSING',
    );
    expect(
      authorizeLiveOrder({
        ...base,
        orderAuthorization: { ...base.orderAuthorization, orderHash: 'b'.repeat(64) },
      }).reasons,
    ).toContain('ORDER_AUTHORIZATION_MISMATCH');
  });

  it("isolates users: another user's grant or confirmation cannot be used", () => {
    const other = randomUUID();
    const r = authorizeLiveOrder({ ...base, requestingUserId: other });
    expect(r.reasons).toEqual(
      expect.arrayContaining(['GRANT_OWNERSHIP_MISMATCH', 'ORDER_AUTHORIZATION_MISMATCH']),
    );
  });

  it('requires the specific scope and rejects expired bounded strategy grants', () => {
    expect(
      authorizeLiveOrder({ ...base, grant: grant({ scopes: ['ACCOUNT_READ'] }) }).reasons,
    ).toContain('SCOPE_NOT_GRANTED');
    const strategy = {
      mode: 'BOUNDED_STRATEGY_GRANT' as const,
      userId: USER,
      strategyId: 's1',
      venue: 'hypothetical',
      maxNotional: '100',
      validUntil: '2026-11-22T11:00:00Z',
      revokedAt: null,
    };
    expect(authorizeLiveOrder({ ...base, orderAuthorization: strategy }).reasons).toContain(
      'ORDER_AUTHORIZATION_EXPIRED',
    );
  });
});
