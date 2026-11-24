import { createHash } from 'node:crypto';
import {
  dec,
  toDecimalString,
  type BookLevel,
  type CanonicalMarket,
  type Decimal,
  type FeeSchedule,
  type InstrumentFamily,
  type MarketStatus,
  type OrderBookSnapshot,
  type OrderCapabilityProfile,
  type PricePoint,
} from '@synodos/domain';
import {
  MarketNotFoundError,
  type MarketDataProvider,
  type MarketFilter,
  type ResolutionInfo,
} from './provider';

/**
 * SYNTHETIC market-data provider. Every market concerns FICTIONAL entities so that no output can be
 * mistaken for a real venue's data. Books are a deterministic function of (market, outcome, time bucket):
 * the same instant always yields the same book, which makes paper results reproducible.
 */
export interface MockMarketSeed {
  id: string;
  question: string;
  category: string;
  family: InstrumentFamily;
  status: MarketStatus;
  /** Base YES mid in ticks of 0.01. */
  baseYesTicks: number;
  /** Half spread in ticks for YES. */
  halfSpreadTicks: number;
  closeTime: string;
  rules: string;
  resolvedOutcome?: 'yes' | 'no';
  /**
   * NOISE (default): base ± up to 2 ticks of deterministic drift per bucket.
   * SAWTOOTH: a deterministic 20-bucket ramp (rises 1 tick per 2 buckets, then resets), so short-horizon
   * momentum exists for scalp demonstrations. Both are synthetic, not market behaviour.
   */
  pattern?: 'NOISE' | 'SAWTOOTH';
  /** Liquidity fixture: multiplies every level's quantity (0.05 = thin book). Default 1. */
  depthScale?: number;
  /** Stale-quote fixture: the venue's quotes are this many ms old when served. Default 0. */
  quoteLagMs?: number;
}

/** Synthetic threshold contracts on fictional crypto-like assets (see synthetic.ts for their terms). */
export const THRESHOLD_SEEDS: MockMarketSeed[] = [
  {
    id: 'syn-mck-1550-mar27',
    question:
      'Will the fictional MCK index (FIX) be at or above 1,550.00 MCU at 16:00 UTC on 31 March 2027?',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 27,
    halfSpreadTicks: 1,
    closeTime: '2027-03-31T16:00:00Z',
    rules:
      'Resolves YES if the Fictional Index Provider (FIX) MCK index 5-minute close for the bar ending 2027-03-31T16:00:00Z, rounded half-up to 2 decimals, is at or above 1550.00. If unavailable, the FIX secondary feed is used.',
  },
  {
    id: 'syn-mck-below-1300-mar27',
    question:
      'Will the fictional MCK index (FIX) be below 1,300.00 MCU at 16:00 UTC on 31 March 2027?',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 62,
    halfSpreadTicks: 1,
    closeTime: '2027-03-31T16:00:00Z',
    rules:
      'Resolves YES if the FIX MCK index 5-minute close for the bar ending 2027-03-31T16:00:00Z, rounded half-up to 2 decimals, is below 1300.00. If unavailable, the FIX secondary feed is used.',
  },
  {
    id: 'syn-mck-1600-jun27',
    question:
      'Will the fictional MCK index (FIX) be at or above 1,600.00 MCU at 16:00 UTC on 30 June 2027?',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 30,
    halfSpreadTicks: 1,
    closeTime: '2027-06-30T16:00:00Z',
    pattern: 'SAWTOOTH',
    rules:
      'Resolves YES if the FIX MCK index 5-minute close for the bar ending 2027-06-30T16:00:00Z, rounded half-up to 2 decimals, is at or above 1600.00. If unavailable, the FIX secondary feed is used.',
  },
  {
    id: 'syn-syn-40-mar27',
    question:
      'Will the fictional SYN index (FIX) be at or above 40.00 MCU at 16:00 UTC on 31 March 2027?',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 50,
    halfSpreadTicks: 1,
    closeTime: '2027-03-31T16:00:00Z',
    rules:
      'Resolves YES if the FIX SYN index 5-minute close for the bar ending 2027-03-31T16:00:00Z, rounded half-up to 2 decimals, is at or above 40.00. If unavailable, the FIX secondary feed is used.',
  },
  {
    id: 'syn-synz-25-mar27',
    question:
      'Will fictional SYN on the fictional Exchange Z trade at or above 25.00 at 16:00 UTC on 31 March 2027?',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 50,
    halfSpreadTicks: 1,
    closeTime: '2027-03-31T16:00:00Z',
    rules:
      'Resolves YES if the fictional Exchange Z SYN 5-minute close for the bar ending 2027-03-31T16:00:00Z, rounded half-up to 2 decimals, is at or above 25.00. Missing data resolves NO.',
  },
];

/** Listings on the second synthetic venue: own prices and wording (see synthetic.ts for match grades). */
export const ALT_SEEDS: MockMarketSeed[] = [
  {
    id: 'alt-mck-1550-mar27',
    question: 'MCK index ≥ 1,550.00 at 12:00 New York time, 31 Mar 2027? (fictional)',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 31,
    halfSpreadTicks: 2,
    closeTime: '2027-03-31T16:00:00Z',
    rules:
      'YES if the FIX MCK index 5-minute close at 12:00 America/New_York (UTC−04:00) on 31 March 2027, rounded half-up to 2 decimals, is at or above 1550.00; FIX secondary feed if unavailable.',
  },
  {
    id: 'alt-mck-below-1300-mar27',
    question: 'MCK below 1,300 on Exchange X at 16:00 UTC, 31 Mar 2027? (fictional)',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 60,
    halfSpreadTicks: 2,
    closeTime: '2027-03-31T16:00:00Z',
    rules: 'YES if the last trade on the fictional Exchange X before 16:00 UTC is below 1300.',
  },
  {
    id: 'alt-mck-1700-jun27',
    question: 'MCK above 1,700 by end of June 2027? (fictional)',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 22,
    halfSpreadTicks: 2,
    closeTime: '2027-06-30T16:00:00Z',
    rules: 'YES if MCK is above 1700 at the end of June 2027.',
  },
];

export const MOCK_ALT_FEE_SCHEDULE: FeeSchedule = {
  scheduleId: 'mock-alt-synthetic-fees',
  version: '2026-11-24.1',
  venue: 'mock_alt',
  status: 'KNOWN',
  currency: 'USD',
  components: [
    {
      type: 'VENUE_TAKER',
      appliesTo: 'TAKER',
      model: { kind: 'NOTIONAL_BPS', bps: '150' },
      rounding: { dp: 2, mode: 'UP' },
    },
  ],
  source:
    'SYNTHETIC — illustrative only; deliberately different from mock to prove venue isolation',
  effectiveFrom: '2026-11-01T00:00:00Z',
};

const BASE_SEEDS: MockMarketSeed[] = [
  {
    id: 'mock-arvenia-election-2027',
    question:
      'Will the (fictional) Republic of Arvenia hold a snap general election before 30 June 2027?',
    category: 'Politics',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 42,
    halfSpreadTicks: 1,
    closeTime: '2027-06-30T23:59:59Z',
    rules:
      'Resolves YES if the fictional Arvenian Electoral Commission certifies a general election held before the close time. Otherwise NO.',
  },
  {
    id: 'mock-scb-rate-cut-mar-2027',
    question:
      'Will the (fictional) Synodia Central Bank cut its policy rate at its March 2027 meeting?',
    category: 'Economics',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 63,
    halfSpreadTicks: 1,
    closeTime: '2027-03-20T18:00:00Z',
    rules:
      'Resolves YES if the fictional Synodia Central Bank announces a policy-rate reduction at its scheduled March 2027 meeting.',
  },
  {
    id: 'mock-mockcoin-100k-2027',
    question:
      'Will the fictional token MOCKCOIN trade above 100,000 MCU on the fictional Exchange X before 1 April 2027?',
    category: 'Crypto',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 4,
    halfSpreadTicks: 1,
    closeTime: '2027-04-01T00:00:00Z',
    rules:
      'Resolves YES if the fictional Exchange X reports a trade above 100,000 MCU before the close time.',
  },
  {
    id: 'mock-helix-launch-q2-2027',
    question:
      'Will the fictional company Helix Dynamics launch its Model H device before 30 June 2027?',
    category: 'Technology',
    family: 'BINARY_OUTCOME',
    status: 'OPEN',
    baseYesTicks: 71,
    halfSpreadTicks: 3,
    closeTime: '2027-06-30T00:00:00Z',
    rules:
      'Resolves YES if the fictional Helix Dynamics announces general availability of Model H before the close time.',
  },
  {
    id: 'mock-league-final-halted',
    question: 'Will the fictional Northport Comets win the fictional Continental League final?',
    category: 'Sports',
    family: 'BINARY_OUTCOME',
    status: 'HALTED',
    baseYesTicks: 55,
    halfSpreadTicks: 2,
    closeTime: '2027-05-15T20:00:00Z',
    rules:
      'Resolves YES if the fictional Northport Comets are declared champions. Trading HALTED in fixture to exercise risk gates.',
  },
  {
    id: 'mock-combo-parlay',
    question: 'Fictional combo: Arvenia election AND Synodia rate cut (atomic combo contract)',
    category: 'Combos',
    family: 'ATOMIC_COMBO',
    status: 'OPEN',
    baseYesTicks: 27,
    halfSpreadTicks: 2,
    closeTime: '2027-03-20T18:00:00Z',
    rules:
      'Atomic combo fixture. Unsupported instrument family in Sprint 0; exercises fail-closed rejection.',
  },
  {
    id: 'mock-resolved-2026',
    question: 'Did the fictional Lake Varn freeze over before 1 November 2026?',
    category: 'Weather',
    family: 'BINARY_OUTCOME',
    status: 'RESOLVED',
    baseYesTicks: 99,
    halfSpreadTicks: 0,
    closeTime: '2026-11-01T00:00:00Z',
    rules:
      'Resolves YES if the fictional Varn Hydrological Office declares the lake frozen before the close time.',
    resolvedOutcome: 'yes',
  },
];

/** Seeds served by the default `mock` venue. */
const SEEDS: MockMarketSeed[] = [...BASE_SEEDS, ...THRESHOLD_SEEDS];

export const MOCK_FEE_SCHEDULE: FeeSchedule = {
  scheduleId: 'mock-synthetic-fees',
  version: '2026-11-22.1',
  venue: 'mock',
  status: 'KNOWN',
  currency: 'USD',
  components: [
    {
      type: 'VENUE_TAKER',
      appliesTo: 'TAKER',
      model: { kind: 'NOTIONAL_BPS', bps: '50' },
      rounding: { dp: 2, mode: 'UP' },
    },
  ],
  source: 'SYNTHETIC — illustrative only; not any venue’s published fee schedule',
  effectiveFrom: '2026-11-01T00:00:00Z',
};

export const MOCK_BINARY_PROFILE: OrderCapabilityProfile = {
  profileId: 'mock-binary-paper',
  venue: 'mock',
  instrumentFamily: 'BINARY_OUTCOME',
  version: '2026-11-22.1',
  sourceReference: 'Synthetic profile for the paper simulator (paper-book-walk-v1)',
  lastVerifiedAt: '2026-11-22T00:00:00Z',
  usage: 'PAPER_SIMULATION',
  orderTypes: ['LIMIT'],
  timeInForce: ['IOC', 'FOK'],
  sides: ['BUY', 'SELL'],
  priceTick: '0.01',
  minPrice: '0.01',
  maxPrice: '0.99',
  quantityIncrement: '1',
  fractionalQuantity: false,
  minQuantity: '1',
  maxQuantity: '100000',
  minNotional: '0.01',
  maxNotional: '100000',
  partialFills: true,
  postOnly: false,
  reduceOnly: false,
  cancelReplace: false,
  atomicCombos: false,
  individualLegClose: true,
  unknownSubmitSemantics: 'Not applicable: simulator is synchronous and in-process',
  selfTradePrevention: 'Not applicable: simulator does not match users against each other',
  notes: ['Resting orders (GTC/GTD) are not simulated in v1 and are rejected.'],
};

export const MOCK_ALT_BINARY_PROFILE: OrderCapabilityProfile = {
  ...MOCK_BINARY_PROFILE,
  profileId: 'mock-alt-binary-paper',
  venue: 'mock_alt',
  version: '2026-11-24.1',
  minQuantity: '5',
  quantityIncrement: '5',
  sourceReference: 'Synthetic profile for the second synthetic venue (paper-book-walk-v1)',
  lastVerifiedAt: '2026-11-24T00:00:00Z',
};

export const MOCK_COMBO_PROFILE: OrderCapabilityProfile = {
  ...MOCK_BINARY_PROFILE,
  profileId: 'mock-combo-unsupported',
  instrumentFamily: 'ATOMIC_COMBO',
  usage: 'CONFORMANCE_FIXTURE_ONLY',
  atomicCombos: true,
  individualLegClose: false,
  notes: ['Atomic combos are not simulated in Sprint 0.'],
};

const TICK = dec('0.01');

function h(...parts: (string | number)[]): number {
  const digest = createHash('sha256').update(parts.join('|')).digest();
  return digest.readUInt32BE(0);
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function ticks(n: number): Decimal {
  return TICK.times(n);
}

export interface MockProviderOptions {
  now?: () => Date;
  /** Width of the deterministic price bucket. */
  bucketMs?: number;
  /** Synthetic venue identity; default `mock`. `mock_alt` serves ALT_SEEDS with its own fees/profile. */
  venue?: 'mock' | 'mock_alt';
  /** Additional generated markets served by this venue (the synthetic research universe). */
  extraSeeds?: readonly MockMarketSeed[];
}

export class MockMarketDataProvider implements MarketDataProvider {
  readonly venue: 'mock' | 'mock_alt';
  readonly dataClass = 'SYNTHETIC' as const;
  private readonly now: () => Date;
  private readonly bucketMs: number;
  private readonly seeds: MockMarketSeed[];
  private readonly byId: Map<string, MockMarketSeed>;
  private readonly source: string;

  constructor(opts: MockProviderOptions = {}) {
    this.now = opts.now ?? (() => new Date());
    this.bucketMs = opts.bucketMs ?? 60_000;
    this.venue = opts.venue ?? 'mock';
    this.seeds = [...(this.venue === 'mock' ? SEEDS : ALT_SEEDS), ...(opts.extraSeeds ?? [])];
    this.byId = new Map(this.seeds.map((m) => [m.id, m]));
    this.source = this.venue === 'mock' ? 'mock-fixtures-v1' : 'mock-alt-fixtures-v1';
  }

  /** Whether this synthetic venue serves `marketId` (used by the composite router). */
  owns(marketId: string): boolean {
    return this.byId.has(marketId);
  }

  private seed(marketId: string): MockMarketSeed {
    const s = this.byId.get(marketId);
    if (!s) throw new MarketNotFoundError(marketId);
    return s;
  }

  private toCanonical(s: MockMarketSeed): CanonicalMarket {
    const now = this.now().toISOString();
    return {
      marketId: s.id,
      eventId: `evt-${s.id}`,
      venue: this.venue,
      venueMarketId: s.id,
      question: s.question,
      category: s.category,
      instrumentFamily: s.family,
      outcomes: [
        { outcomeId: 'yes', label: 'Yes', venueOutcomeId: `${s.id}-yes`, payoutIfTrue: '1' },
        { outcomeId: 'no', label: 'No', venueOutcomeId: `${s.id}-no`, payoutIfTrue: '1' },
      ],
      collateralAsset: 'USD (simulated)',
      tickSize: '0.01',
      status: s.status,
      openTime: '2026-11-01T00:00:00Z',
      closeTime: s.closeTime,
      resolveTime: s.status === 'RESOLVED' ? s.closeTime : null,
      resolution: {
        source: 'Fictional resolution source (synthetic fixture)',
        rulesText: s.rules,
        rulesHash: sha(s.rules),
        rulesVersion: '1',
      },
      resolvedOutcomeId: s.resolvedOutcome ?? null,
      provenance: {
        dataClass: 'SYNTHETIC',
        source: this.source,
        sourceTimestamp: now,
        receivedAt: now,
      },
    };
  }

  async discoverMarkets(filter: MarketFilter = {}): Promise<CanonicalMarket[]> {
    const q = filter.search?.toLowerCase();
    return this.seeds
      .filter((s) => !filter.category || s.category === filter.category)
      .filter((s) => !filter.status || s.status === filter.status)
      .filter((s) => !q || s.question.toLowerCase().includes(q))
      .map((s) => this.toCanonical(s));
  }

  async getMarket(marketId: string): Promise<CanonicalMarket | null> {
    const s = this.byId.get(marketId);
    return s ? this.toCanonical(s) : null;
  }

  /** YES mid in ticks for a time bucket: base ± up to 2 ticks of deterministic drift, clamped. */
  private yesMidTicks(s: MockMarketSeed, bucket: number): number {
    if (s.status === 'RESOLVED') return s.baseYesTicks;
    const drift =
      s.pattern === 'SAWTOOTH' ? Math.floor((bucket % 20) / 2) - 5 : (h(s.id, bucket) % 5) - 2;
    return Math.min(
      98 - s.halfSpreadTicks,
      Math.max(1 + s.halfSpreadTicks, s.baseYesTicks + drift),
    );
  }

  private bookAt(
    s: MockMarketSeed,
    outcomeId: string,
    at: Date,
  ): { bids: BookLevel[]; asks: BookLevel[]; bucket: number } {
    if (outcomeId !== 'yes' && outcomeId !== 'no')
      throw new MarketNotFoundError(`${s.id}/${outcomeId}`);
    const bucket = Math.floor(at.getTime() / this.bucketMs);
    const yesMid = this.yesMidTicks(s, bucket);
    // NO book is independent: centred on 1 − YES mid, with its own (wider) spread so asks sum > 1.
    const mid = outcomeId === 'yes' ? yesMid : 100 - yesMid;
    const half = outcomeId === 'yes' ? s.halfSpreadTicks : s.halfSpreadTicks + 1;
    const bestBid = Math.max(1, mid - half);
    const bestAsk = Math.min(99, mid + Math.max(1, half));
    const bids: BookLevel[] = [];
    const asks: BookLevel[] = [];
    for (let i = 0; i < 5; i += 1) {
      const bidTicks = bestBid - i;
      const askTicks = bestAsk + i;
      if (bidTicks >= 1)
        bids.push({
          price: toDecimalString(ticks(bidTicks)),
          quantity: String(
            Math.max(
              1,
              Math.round((100 + (h(s.id, outcomeId, 'b', i, bucket) % 900)) * (s.depthScale ?? 1)),
            ),
          ),
        });
      if (askTicks <= 99)
        asks.push({
          price: toDecimalString(ticks(askTicks)),
          quantity: String(
            Math.max(
              1,
              Math.round((100 + (h(s.id, outcomeId, 'a', i, bucket) % 900)) * (s.depthScale ?? 1)),
            ),
          ),
        });
    }
    return { bids, asks, bucket };
  }

  async getOrderBook(marketId: string, outcomeId: string): Promise<OrderBookSnapshot> {
    const s = this.seed(marketId);
    const at = new Date(this.now().getTime() - (s.quoteLagMs ?? 0));
    const { bids, asks, bucket } = this.bookAt(s, outcomeId, at);
    const ts = at.toISOString();
    return {
      snapshotId: `${this.venue}:${marketId}:${outcomeId}:${bucket}`,
      marketId,
      outcomeId,
      bids: s.status === 'RESOLVED' ? [] : bids,
      asks: s.status === 'RESOLVED' ? [] : asks,
      provenance: {
        dataClass: 'SYNTHETIC',
        source: this.source,
        sourceTimestamp: ts,
        receivedAt: ts,
        sequence: String(bucket),
      },
    };
  }

  async getMarketStatus(marketId: string): Promise<MarketStatus> {
    return this.seed(marketId).status;
  }

  async getResolution(marketId: string): Promise<ResolutionInfo> {
    const s = this.seed(marketId);
    return {
      marketId,
      status: s.status,
      resolvedOutcomeId: s.resolvedOutcome ?? null,
      resolutionSource: 'Fictional resolution source (synthetic fixture)',
      rulesHash: sha(s.rules),
    };
  }

  async getPriceHistory(
    marketId: string,
    outcomeId: string,
    from: Date,
    to: Date,
  ): Promise<PricePoint[]> {
    const s = this.seed(marketId);
    if (to < from) throw new RangeError('to must not precede from');
    const points: PricePoint[] = [];
    const start = Math.floor(from.getTime() / this.bucketMs);
    const end = Math.floor(to.getTime() / this.bucketMs);
    const step = Math.max(1, Math.ceil((end - start + 1) / 500));
    for (let b = start; b <= end; b += step) {
      const { bids, asks } = this.bookAt(s, outcomeId, new Date(b * this.bucketMs));
      points.push({
        timestamp: new Date(b * this.bucketMs).toISOString(),
        bestBid: bids[0]?.price ?? null,
        bestAsk: asks[0]?.price ?? null,
        lastTrade: null,
      });
    }
    return points;
  }

  async getFeeSchedule(marketId: string): Promise<FeeSchedule> {
    this.seed(marketId);
    return this.venue === 'mock' ? MOCK_FEE_SCHEDULE : MOCK_ALT_FEE_SCHEDULE;
  }

  async getCapabilityProfile(marketId: string): Promise<OrderCapabilityProfile> {
    if (this.seed(marketId).family !== 'BINARY_OUTCOME') return MOCK_COMBO_PROFILE;
    return this.venue === 'mock' ? MOCK_BINARY_PROFILE : MOCK_ALT_BINARY_PROFILE;
  }
}

/**
 * Routes read-only calls across several SYNTHETIC venues by market id. Each market's data, fees and
 * profile come only from the venue that owns it (venue isolation). No execution methods.
 */
export class CompositeMarketDataProvider implements MarketDataProvider {
  readonly venue = 'mock' as const;
  readonly dataClass = 'SYNTHETIC' as const;
  constructor(private readonly providers: MockMarketDataProvider[]) {}
  private route(marketId: string): MockMarketDataProvider {
    const p = this.providers.find((x) => x.owns(marketId));
    if (!p) throw new MarketNotFoundError(marketId);
    return p;
  }
  async discoverMarkets(filter: MarketFilter = {}): Promise<CanonicalMarket[]> {
    return (await Promise.all(this.providers.map((p) => p.discoverMarkets(filter)))).flat();
  }
  async getMarket(marketId: string): Promise<CanonicalMarket | null> {
    const p = this.providers.find((x) => x.owns(marketId));
    return p ? p.getMarket(marketId) : null;
  }
  getOrderBook(marketId: string, outcomeId: string) {
    return this.route(marketId).getOrderBook(marketId, outcomeId);
  }
  getMarketStatus(marketId: string) {
    return this.route(marketId).getMarketStatus(marketId);
  }
  getResolution(marketId: string) {
    return this.route(marketId).getResolution(marketId);
  }
  getPriceHistory(marketId: string, outcomeId: string, from: Date, to: Date) {
    return this.route(marketId).getPriceHistory(marketId, outcomeId, from, to);
  }
  getFeeSchedule(marketId: string) {
    return this.route(marketId).getFeeSchedule(marketId);
  }
  getCapabilityProfile(marketId: string) {
    return this.route(marketId).getCapabilityProfile(marketId);
  }
}

/** Default synthetic market data: both synthetic venues behind one router. */
export function createSyntheticMarketData(
  opts: Omit<MockProviderOptions, 'venue' | 'extraSeeds'> & {
    /** Generated research-universe markets per synthetic venue. */
    universeSeeds?: { mock: readonly MockMarketSeed[]; mock_alt: readonly MockMarketSeed[] };
  } = {},
): CompositeMarketDataProvider {
  const { universeSeeds, ...rest } = opts;
  return new CompositeMarketDataProvider([
    new MockMarketDataProvider({ ...rest, venue: 'mock', extraSeeds: universeSeeds?.mock }),
    new MockMarketDataProvider({ ...rest, venue: 'mock_alt', extraSeeds: universeSeeds?.mock_alt }),
  ]);
}
