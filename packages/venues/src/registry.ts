import type { OrderCapabilityProfile, VenueDataRightsPolicy, VenueId } from '@synodos/domain';

/**
 * Venue registry. Values transcribe the Notion Exchange Integration Registry / DEC-015 as of
 * 31 Oct 2026. Router permission, commercial data use and signer autonomy are independent.
 * executionEligible is false for every venue in this release (ADR-010).
 */
export interface VenueRecord {
  venue: VenueId;
  displayName: string;
  role: 'TRADING_VENUE_CANDIDATE' | 'RESEARCH_MONITORING_ONLY' | 'DEVELOPMENT_MOCK';
  adapterStatus: 'NOT_IMPLEMENTED' | 'MOCK';
  connectorStage: 'Research' | 'Blocked' | 'Mock';
  commercialDataUse:
    | 'WRITTEN_AGREEMENT_REQUIRED'
    | 'COMMERCIAL_USE_UNCONFIRMED'
    | 'BLOCKED_BY_PUBLISHED_TERMS'
    | 'UNKNOWN'
    | 'SYNTHETIC_ONLY';
  multiCustomerPermission:
    'WRITTEN_APPROVAL_REQUIRED' | 'NOT_ESTABLISHED' | 'UNKNOWN' | 'NOT_APPLICABLE';
  executionEligible: false;
  evidence: string;
  lastVerified: string;
  openIssues: string[];
}

const DOC = 'Notion: 14 — Product Decisions, DEC-015; Exchange Integration Registry (31 Oct 2026)';

export const VENUE_REGISTRY: readonly VenueRecord[] = [
  {
    venue: 'polymarket',
    displayName: 'Polymarket',
    role: 'TRADING_VENUE_CANDIDATE',
    adapterStatus: 'NOT_IMPLEMENTED',
    connectorStage: 'Research',
    commercialDataUse: 'WRITTEN_AGREEMENT_REQUIRED',
    multiCustomerPermission: 'WRITTEN_APPROVAL_REQUIRED',
    executionEligible: false,
    evidence: `${DOC}; Polymarket Terms of Use effective 11 Aug 2026 (Capital Market Client / market-data distributor restriction)`,
    lastVerified: '2026-10-31',
    openIssues: [
      'Builder Unverified tier is a routing path, not a commercial data licence',
      'Builder Code of Conduct version conflict (30 Oct vs 15 Jun 2026)',
      'Unattended cloud signer model unproven (SYN-62)',
    ],
  },
  {
    venue: 'kalshi',
    displayName: 'Kalshi',
    role: 'TRADING_VENUE_CANDIDATE',
    adapterStatus: 'NOT_IMPLEMENTED',
    connectorStage: 'Research',
    commercialDataUse: 'WRITTEN_AGREEMENT_REQUIRED',
    multiCustomerPermission: 'WRITTEN_APPROVAL_REQUIRED',
    executionEligible: false,
    evidence: `${DOC}; Kalshi Developer Agreement (third-party data sharing / facilitating other members' trades); Kalshi Institutional Support response 22 Nov 2026`,
    lastVerified: '2026-11-22',
    openIssues: [
      'Data-only licence available subject to registered-business KYB and a signed agreement / Order Form — no Kalshi data may be used until both are in place',
      'Customer account connection and order submission fall under the ISV programme: not onboarding new ISVs; SYNODOS is on the waitlist — no connection, order submission or routing until written ISV approval',
      'Data licence and ISV approval are separate; neither implies the other; broker-registration analysis required before routing',
    ],
  },
  {
    venue: 'opinion',
    displayName: 'Opinion',
    role: 'TRADING_VENUE_CANDIDATE',
    adapterStatus: 'NOT_IMPLEMENTED',
    connectorStage: 'Research',
    commercialDataUse: 'COMMERCIAL_USE_UNCONFIRMED',
    multiCustomerPermission: 'NOT_ESTABLISHED',
    executionEligible: false,
    evidence: DOC,
    lastVerified: '2026-10-31',
    openIssues: [
      'Multi-customer SaaS display, retention, derived analytics and redistribution rights unconfirmed',
    ],
  },
  {
    venue: 'predict_fun',
    displayName: 'Predict.fun',
    role: 'TRADING_VENUE_CANDIDATE',
    adapterStatus: 'NOT_IMPLEMENTED',
    connectorStage: 'Research',
    commercialDataUse: 'COMMERCIAL_USE_UNCONFIRMED',
    multiCustomerPermission: 'NOT_ESTABLISHED',
    executionEligible: false,
    evidence: DOC,
    lastVerified: '2026-10-31',
    openIssues: ['REST API beta; OAuth endpoints Developing / not generally available'],
  },
  {
    venue: 'sx_bet',
    displayName: 'SX Bet',
    role: 'TRADING_VENUE_CANDIDATE',
    adapterStatus: 'NOT_IMPLEMENTED',
    connectorStage: 'Research',
    commercialDataUse: 'WRITTEN_AGREEMENT_REQUIRED',
    multiCustomerPermission: 'WRITTEN_APPROVAL_REQUIRED',
    executionEligible: false,
    evidence: `${DOC}; SX Service Terms (personal non-commercial licence; no service bureau / redistribution)`,
    lastVerified: '2026-10-31',
    openIssues: [
      'Sports instruments need dedicated instrument-family mapping (not binary coercion)',
    ],
  },
  {
    venue: 'robinhood',
    displayName: 'Robinhood (event contracts)',
    role: 'RESEARCH_MONITORING_ONLY',
    adapterStatus: 'NOT_IMPLEMENTED',
    connectorStage: 'Research',
    commercialDataUse: 'UNKNOWN',
    multiCustomerPermission: 'NOT_APPLICABLE',
    executionEligible: false,
    evidence: `${DOC}; no sanctioned public third-party market-data/execution API established`,
    lastVerified: '2026-10-31',
    openIssues: ['Research/monitoring only; never an execution venue'],
  },
  {
    venue: 'mock',
    displayName: 'SYNODOS Mock (synthetic)',
    role: 'DEVELOPMENT_MOCK',
    adapterStatus: 'MOCK',
    connectorStage: 'Mock',
    commercialDataUse: 'SYNTHETIC_ONLY',
    multiCustomerPermission: 'NOT_APPLICABLE',
    executionEligible: false,
    evidence: 'Synthetic fixtures authored in this repository; contains no third-party market data',
    lastVerified: '2026-11-22',
    openIssues: [
      'Not market data. For development, testing and paper-workflow demonstration only.',
    ],
  },
  {
    venue: 'mock_alt',
    displayName: 'SYNODOS Mock B (synthetic)',
    role: 'DEVELOPMENT_MOCK',
    adapterStatus: 'MOCK',
    connectorStage: 'Mock',
    commercialDataUse: 'SYNTHETIC_ONLY',
    multiCustomerPermission: 'NOT_APPLICABLE',
    executionEligible: false,
    evidence:
      'Second synthetic venue authored in this repository (own fees, spreads and wording) to prove per-venue isolation; contains no third-party market data',
    lastVerified: '2026-11-24',
    openIssues: ['Not a real venue and not market data.'],
  },
];

export function getVenueRecord(venue: VenueId): VenueRecord {
  const r = VENUE_REGISTRY.find((v) => v.venue === venue);
  if (!r) throw new Error(`Unregistered venue ${venue}`);
  return r;
}

const ALL_PURPOSES = [
  'INGESTION',
  'PERSISTENCE',
  'CACHE',
  'RESEARCH_MODEL_INPUT',
  'DERIVED_ANALYTICS',
  'CUSTOMER_DISPLAY',
  'EXPORT',
] as const;

function blockedPolicy(r: VenueRecord): VenueDataRightsPolicy {
  return {
    policyId: `rights-${r.venue}`,
    version: '2026-10-31.1',
    venue: r.venue,
    sourceChannel: 'any',
    termsUrl: null,
    termsVersion: null,
    lastVerifiedAt: '2026-10-31T00:00:00Z',
    licenseeLegalEntity: null,
    customerClassification: 'UNRESOLVED',
    territories: [],
    grants: [],
    status:
      r.commercialDataUse === 'WRITTEN_AGREEMENT_REQUIRED'
        ? 'WRITTEN_AGREEMENT_REQUIRED'
        : r.commercialDataUse === 'BLOCKED_BY_PUBLISHED_TERMS'
          ? 'BLOCKED_BY_TERMS'
          : 'UNKNOWN',
    writtenApprovalReference: null,
    effectiveFrom: null,
    expiresAt: null,
    reviewer: null,
    notes: r.evidence,
  };
}

/** Default data-rights policies. Every real venue is non-ALLOW until a written grant is recorded. */
export const DEFAULT_DATA_RIGHTS_POLICIES: readonly VenueDataRightsPolicy[] = [
  ...VENUE_REGISTRY.filter((r) => r.venue !== 'mock' && r.venue !== 'mock_alt').map(blockedPolicy),
  ...(['mock', 'mock_alt'] as const).map((venue): VenueDataRightsPolicy => ({
    policyId: `rights-${venue}`,
    version: venue === 'mock' ? '2026-11-22.1' : '2026-11-24.1',
    venue,
    sourceChannel: 'in-repo synthetic fixtures',
    termsUrl: null,
    termsVersion: null,
    lastVerifiedAt: '2026-11-22T00:00:00Z',
    licenseeLegalEntity: null,
    customerClassification: 'INTERNAL_DEVELOPMENT',
    territories: ['*'],
    grants: (['MARKET_METADATA', 'PRICES', 'ORDER_BOOKS', 'HISTORICAL', 'RESOLUTION'] as const).map(
      (category) => ({
        category,
        purposes: [...ALL_PURPOSES],
        forms: ['RAW', 'NORMALIZED', 'DERIVED', 'AGGREGATED'],
      }),
    ),
    status: 'GRANTED',
    writtenApprovalReference: 'SYNTHETIC-IN-REPO: generated data, no third-party source',
    effectiveFrom: '2026-11-01T00:00:00Z',
    // Review date: forces a deliberate renewal of the synthetic-data policy.
    expiresAt: '2027-12-31T00:00:00Z',
    reviewer: 'engineering',
    notes: 'Covers synthetic data only. Grants nothing for any real venue.',
  })),
];

/**
 * Robinhood conformance fixture (SYN-69): documented IOC/GTD contract orders, whole-contract quantities,
 * and custom combos traded as a single atomic FOK contract whose legs cannot be closed independently.
 * Source: Notion 03 §Venue order-semantics. CONFORMANCE_FIXTURE_ONLY — can never be used to execute.
 */
export const ROBINHOOD_CONFORMANCE_FIXTURE: OrderCapabilityProfile = {
  profileId: 'robinhood-combo-fixture',
  venue: 'robinhood',
  instrumentFamily: 'ATOMIC_COMBO',
  version: '2026-10-31.1',
  sourceReference:
    'Notion 03 — Venue order-semantics and market-integrity enforcement (31 Oct 2026)',
  lastVerifiedAt: '2026-10-31T00:00:00Z',
  usage: 'CONFORMANCE_FIXTURE_ONLY',
  orderTypes: ['LIMIT'],
  timeInForce: ['IOC', 'GTD', 'FOK'],
  sides: ['BUY', 'SELL'],
  priceTick: '0.01',
  minPrice: '0.01',
  maxPrice: '0.99',
  quantityIncrement: '1',
  fractionalQuantity: false,
  minQuantity: '1',
  maxQuantity: '1000000',
  minNotional: '0.01',
  maxNotional: '1000000',
  partialFills: false,
  postOnly: false,
  reduceOnly: false,
  cancelReplace: false,
  atomicCombos: true,
  individualLegClose: false,
  unknownSubmitSemantics: 'undocumented for third parties',
  selfTradePrevention: 'undocumented for third parties',
  notes: ['Combos are a single FOK contract; never decompose into independent binary legs.'],
};
