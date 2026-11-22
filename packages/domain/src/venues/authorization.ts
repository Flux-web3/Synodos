import { z } from 'zod';

/**
 * Venue-account AUTHORIZATION model (future; disabled in this release).
 *
 * Two identity domains are kept strictly separate:
 *   1. The SYNODOS application account (apps/api/src/auth) — the only login SYNODOS has.
 *   2. A grant that a user may, in a FUTURE release, give SYNODOS through a venue's own approved
 *      mechanism (OAuth/delegated authorization, a venue-scoped API credential, or an external wallet
 *      signer). It is never a venue username/password and never a SYNODOS login.
 *
 * Nothing in this release creates, stores or uses a grant: there is no route, table or connector.
 * These types and evaluators exist so that every future code path goes through ONE fail-closed gate.
 * See docs/venue-account-authorization.md and ADR-010.
 */

/** Hard release gate. A constant on purpose — not an env var or a feature flag (ADR-010). */
export const LIVE_EXECUTION_RELEASED = false as const;

/** Mechanisms a venue may offer. Deliberately has no "password" or "website login" member. */
export const AuthorizationMethod = z.enum([
  'OAUTH_DELEGATED',
  'VENUE_SCOPED_API_CREDENTIAL',
  'EXTERNAL_WALLET_SIGNER',
]);
export type AuthorizationMethod = z.infer<typeof AuthorizationMethod>;

/** The maximum future permission set: account/trading reads plus permitted order actions. */
export const PERMITTED_SCOPES = [
  'ACCOUNT_READ',
  'BALANCES_READ',
  'POSITIONS_READ',
  'ORDERS_READ',
  'FILLS_READ',
  'ORDER_PLACE',
  'ORDER_AMEND',
  'ORDER_CANCEL',
  'POSITION_CLOSE',
] as const;
export type PermittedScope = (typeof PERMITTED_SCOPES)[number];

/** Never acceptable, in any release. A grant carrying any of these is rejected outright. */
export const PROHIBITED_SCOPES = [
  'WITHDRAW',
  'DEPOSIT',
  'TRANSFER',
  'ASSET_MOVEMENT',
  'BRIDGE',
  'WALLET_SWEEP',
  'SEED_PHRASE',
  'PRIVATE_KEY_EXPORT',
  'UNRESTRICTED_SIGNER',
  'ACCOUNT_PASSWORD',
] as const;
export type ProhibitedScope = (typeof PROHIBITED_SCOPES)[number];

/**
 * A future venue grant, as SYNODOS would record it. `scopes` are the scopes the VENUE reports for the
 * grant (normalized to upper-case names), not what SYNODOS asked for. `credentialRef` points into a
 * secret vault; the secret itself is never part of this record, an audit event, a log, the browser or
 * any LLM context.
 */
export const VenueAuthorizationGrant = z.object({
  grantId: z.string().uuid(),
  userId: z.string().uuid(),
  venue: z.string().min(1),
  /** Non-secret venue account reference (e.g. a public account id or wallet address). */
  accountReference: z.string().min(1).max(256),
  method: AuthorizationMethod,
  scopes: z.array(z.string().min(1)).max(64),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime().nullable(),
  lastValidatedAt: z.string().datetime().nullable(),
  validation: z.enum(['VALID', 'INVALID', 'UNVALIDATED']),
  revokedAt: z.string().datetime().nullable(),
  credentialRef: z.string().max(128).nullable(),
});
export type VenueAuthorizationGrant = z.infer<typeof VenueAuthorizationGrant>;

/** Per-venue assessment of the CONNECTION capability (separate from data rights and order semantics). */
export interface VenueConnectionCapability {
  venue: string;
  /** Written permission for SYNODOS to connect customer accounts and submit/route their orders. */
  accountConnection: 'NOT_ASSESSED' | 'BLOCKED' | 'WAITLISTED' | 'APPROVED_IN_WRITING';
  /** Proven technically AND contractually that granted credentials cannot withdraw/transfer. */
  noWithdrawalEnforcement: 'VERIFIED_TECHNICAL_AND_CONTRACTUAL' | 'UNVERIFIED' | 'NOT_ENFORCEABLE';
  supportedMethods: readonly AuthorizationMethod[];
  /** Officially supported unattended signing; null = unknown (treated as unsupported). */
  unattendedSigningSupported: boolean | null;
  evidence: string;
  lastVerified: string;
}

export type GrantReason =
  | 'GRANT_INVALID_SHAPE'
  | 'CONNECTION_NOT_APPROVED'
  | 'NO_WITHDRAWAL_NOT_VERIFIED'
  | 'METHOD_NOT_SUPPORTED_BY_VENUE'
  | 'VENUE_MISMATCH'
  | 'GRANT_REVOKED'
  | 'GRANT_EXPIRED'
  | 'GRANT_NOT_VALIDATED'
  | 'GRANT_VALIDATION_STALE'
  | `PROHIBITED_SCOPE:${string}`
  | `UNKNOWN_SCOPE:${string}`;

export interface GrantEvaluation {
  usable: boolean;
  reasons: GrantReason[];
  permittedScopes: PermittedScope[];
}

/** A validation older than this is stale; the grant must be revalidated before any use. */
export const GRANT_REVALIDATION_MAX_AGE_MS = 15 * 60_000;

/**
 * Fail-closed evaluation of a venue grant. Every failure is reported (not just the first), so audits
 * show the complete picture. An unknown scope is rejected rather than ignored: a venue that adds a new
 * permission must be re-assessed before SYNODOS accepts grants that carry it.
 */
export function evaluateVenueGrant(
  raw: unknown,
  capability: VenueConnectionCapability | null | undefined,
  now: Date,
): GrantEvaluation {
  const parsed = VenueAuthorizationGrant.safeParse(raw);
  if (!parsed.success)
    return { usable: false, reasons: ['GRANT_INVALID_SHAPE'], permittedScopes: [] };
  const g = parsed.data;
  const reasons: GrantReason[] = [];
  const permitted: PermittedScope[] = [];

  for (const s of g.scopes.map((x) => x.trim().toUpperCase())) {
    if ((PROHIBITED_SCOPES as readonly string[]).includes(s)) reasons.push(`PROHIBITED_SCOPE:${s}`);
    else if ((PERMITTED_SCOPES as readonly string[]).includes(s))
      permitted.push(s as PermittedScope);
    else reasons.push(`UNKNOWN_SCOPE:${s}`);
  }
  if (!capability || capability.venue !== g.venue) {
    reasons.push(capability ? 'VENUE_MISMATCH' : 'CONNECTION_NOT_APPROVED');
  } else {
    if (capability.accountConnection !== 'APPROVED_IN_WRITING')
      reasons.push('CONNECTION_NOT_APPROVED');
    if (capability.noWithdrawalEnforcement !== 'VERIFIED_TECHNICAL_AND_CONTRACTUAL')
      reasons.push('NO_WITHDRAWAL_NOT_VERIFIED');
    if (!capability.supportedMethods.includes(g.method))
      reasons.push('METHOD_NOT_SUPPORTED_BY_VENUE');
  }
  if (g.revokedAt && new Date(g.revokedAt) <= now) reasons.push('GRANT_REVOKED');
  if (g.expiresAt && new Date(g.expiresAt) <= now) reasons.push('GRANT_EXPIRED');
  if (g.validation !== 'VALID' || !g.lastValidatedAt) reasons.push('GRANT_NOT_VALIDATED');
  else if (now.getTime() - new Date(g.lastValidatedAt).getTime() > GRANT_REVALIDATION_MAX_AGE_MS)
    reasons.push('GRANT_VALIDATION_STALE');

  return { usable: reasons.length === 0, reasons, permittedScopes: permitted };
}

/**
 * Order authorization is SEPARATE from account connection: a connected account never implies
 * permission to trade autonomously. Each order needs either a fresh per-order user confirmation bound
 * to that exact order, or a bounded strategy grant the user explicitly opted into.
 */
export type OrderAuthorization =
  | { mode: 'PER_ORDER_CONFIRMATION'; userId: string; orderHash: string; confirmedAt: string }
  | {
      mode: 'BOUNDED_STRATEGY_GRANT';
      userId: string;
      strategyId: string;
      venue: string;
      maxNotional: string;
      validUntil: string;
      revokedAt: string | null;
    };

export interface LiveOrderRequest {
  requestingUserId: string;
  venue: string;
  orderHash: string;
  scopeNeeded: Extract<
    PermittedScope,
    'ORDER_PLACE' | 'ORDER_AMEND' | 'ORDER_CANCEL' | 'POSITION_CLOSE'
  >;
  grant: unknown;
  capability: VenueConnectionCapability | null | undefined;
  orderAuthorization: OrderAuthorization | null;
  now: Date;
}

export type LiveOrderReason =
  | 'LIVE_EXECUTION_NOT_RELEASED'
  | 'GRANT_OWNERSHIP_MISMATCH'
  | 'SCOPE_NOT_GRANTED'
  | 'ORDER_AUTHORIZATION_MISSING'
  | 'ORDER_AUTHORIZATION_MISMATCH'
  | 'ORDER_AUTHORIZATION_EXPIRED'
  | GrantReason;

/**
 * The single server-side gate every FUTURE live order must pass. In this release it always rejects
 * (LIVE_EXECUTION_NOT_RELEASED), and it still evaluates and reports every other reason so the gate's
 * logic is exercised by tests before any connector exists.
 */
export function authorizeLiveOrder(req: LiveOrderRequest): {
  decision: 'REJECT';
  reasons: LiveOrderReason[];
} {
  const reasons: LiveOrderReason[] = [];
  if (!LIVE_EXECUTION_RELEASED) reasons.push('LIVE_EXECUTION_NOT_RELEASED');
  const parsed = VenueAuthorizationGrant.safeParse(req.grant);
  if (parsed.success && parsed.data.userId !== req.requestingUserId)
    reasons.push('GRANT_OWNERSHIP_MISMATCH');
  if (parsed.success && parsed.data.venue !== req.venue) reasons.push('VENUE_MISMATCH');
  const grant = evaluateVenueGrant(req.grant, req.capability, req.now);
  reasons.push(...grant.reasons);
  if (!grant.permittedScopes.includes(req.scopeNeeded)) reasons.push('SCOPE_NOT_GRANTED');
  const oa = req.orderAuthorization;
  if (!oa) reasons.push('ORDER_AUTHORIZATION_MISSING');
  else if (oa.userId !== req.requestingUserId) reasons.push('ORDER_AUTHORIZATION_MISMATCH');
  else if (oa.mode === 'PER_ORDER_CONFIRMATION') {
    if (oa.orderHash !== req.orderHash) reasons.push('ORDER_AUTHORIZATION_MISMATCH');
  } else if (oa.venue !== req.venue) reasons.push('ORDER_AUTHORIZATION_MISMATCH');
  else if (oa.revokedAt || new Date(oa.validUntil) <= req.now)
    reasons.push('ORDER_AUTHORIZATION_EXPIRED');
  // A type-level guarantee as well as a runtime one: this release has no ALLOW branch.
  return { decision: 'REJECT', reasons: [...new Set(reasons)] };
}
