import {
  buildSyntheticUniverse,
  SYNTHETIC_LISTINGS,
  SYNTHETIC_PROPOSITIONS,
  universeObservations,
  universeSize,
  type MockMarketSeed,
  type SyntheticUniverse,
} from '@synodos/venues';
import type {
  Decimal,
  Instrument,
  MarketObservation,
  SourceRightsPolicy,
  UnderlyingAsset,
} from '@synodos/domain';

/**
 * The research universe the pipeline works over: the curated demonstration catalogue (PR #5 fixtures)
 * plus an optional deterministic generated SYNTHETIC universe (`INTEL_UNIVERSE`: demo | small | medium |
 * large | stress | <n>). One object supplies observations, catalogue pages and recorded binary outcomes,
 * so every component sees the same fixtures.
 */

export interface ObservationSource {
  readonly assets: readonly UnderlyingAsset[];
  readonly instruments: readonly Instrument[];
  readonly policies: readonly SourceRightsPolicy[];
  /** Completed bars as of `asOf` (never bars that end after it). */
  fetchBars(instrumentId: string, asOf: Date, count: number): Promise<MarketObservation[]>;
  /** Oracle value of the bar ending exactly at `at`, if published by `asOf` (settlement). */
  observedValue(instrumentId: string, at: Date, asOf: Date): Decimal | null;
}

export interface CatalogPropositionItem {
  kind: 'PROPOSITION';
  propositionId: string;
  propKind: 'THRESHOLD' | 'BINARY_EVENT';
  title: string;
  category: string;
  featureInstruments: string[];
  terms: unknown;
  lifecycle: 'ACTIVE' | 'RESOLVED' | 'DISPUTED';
}
export interface CatalogListingItem {
  kind: 'LISTING';
  listingId: string;
  venueId: string;
  marketId: string;
  propositionId: string;
  yesOutcomeId: string;
  wording: string;
  terms: unknown;
  review: unknown;
  status: 'ACTIVE' | 'DELISTED';
}
export type CatalogItem = CatalogPropositionItem | CatalogListingItem;

export interface CatalogSource {
  /** Identifies the catalogue content (changes when fixtures change). */
  readonly revision: string;
  readonly total: number;
  /** Stable, ordered pages: every proposition first, then every listing. Cursor is opaque. */
  page(cursor: string | null, limit: number): { items: CatalogItem[]; next: string | null };
}

export interface IntelUniverse {
  readonly profile: string;
  readonly generated: SyntheticUniverse;
  readonly observation: ObservationSource;
  readonly catalog: CatalogSource;
  readonly seeds: { mock: MockMarketSeed[]; mock_alt: MockMarketSeed[] };
  /** Recorded outcome of a resolved synthetic BINARY_EVENT (null when unresolved or disputed). */
  binaryOutcome(propositionId: string): 'YES' | 'NO' | 'VOID' | null;
  disputed(propositionId: string): boolean;
}

const cache = new Map<string, IntelUniverse>();

export function createIntelUniverse(
  profile: string | number = 'demo',
  revision = 1,
): IntelUniverse {
  const key = `${profile}|${revision}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const generated = buildSyntheticUniverse({ size: universeSize(profile), revision });
  const obs = universeObservations(generated);
  const items: CatalogItem[] = [
    ...SYNTHETIC_PROPOSITIONS.map((p): CatalogPropositionItem => ({
      kind: 'PROPOSITION',
      propositionId: p.propositionId,
      propKind: 'THRESHOLD',
      title: p.title,
      category: p.category,
      featureInstruments: p.featureInstruments,
      terms: p.terms,
      lifecycle: 'ACTIVE',
    })),
    ...generated.propositions.map((p): CatalogPropositionItem => ({
      kind: 'PROPOSITION',
      propositionId: p.propositionId,
      propKind: p.kind,
      title: p.title,
      category: p.category,
      featureInstruments: p.featureInstruments,
      terms: p.terms,
      lifecycle: p.lifecycle,
    })),
  ].sort((a, b) => (a.propositionId < b.propositionId ? -1 : 1));
  const listings: CatalogItem[] = [
    ...SYNTHETIC_LISTINGS.map((l): CatalogListingItem => ({
      kind: 'LISTING',
      listingId: l.listingId,
      venueId: l.venueId,
      marketId: l.marketId,
      propositionId: l.propositionId,
      yesOutcomeId: l.yesOutcomeId,
      wording: l.wording,
      terms: l.terms,
      review: l.review,
      status: 'ACTIVE',
    })),
    ...generated.listings.map((l): CatalogListingItem => ({
      kind: 'LISTING',
      listingId: l.listingId,
      venueId: l.venueId,
      marketId: l.marketId,
      propositionId: l.propositionId,
      yesOutcomeId: l.yesOutcomeId,
      wording: l.wording,
      terms: l.terms,
      review: l.review,
      status: l.status,
    })),
  ].sort((a, b) =>
    (a as CatalogListingItem).listingId < (b as CatalogListingItem).listingId ? -1 : 1,
  );
  const all = [...items, ...listings];
  const byProp = new Map(generated.propositions.map((p) => [p.propositionId, p]));
  const u: IntelUniverse = {
    profile: String(profile),
    generated,
    observation: {
      assets: obs.assets,
      instruments: obs.instruments,
      policies: obs.policies,
      fetchBars: async (id, asOf, count) => obs.bars(id, asOf, count),
      observedValue: (id, at, asOf) => obs.observedValue(id, at, asOf),
    },
    catalog: {
      revision: `${generated.seed}:${generated.size}:r${revision}`,
      total: all.length,
      page(cursor, limit) {
        const start = cursor === null ? 0 : Number(/^i:(\d+)$/.exec(cursor)?.[1] ?? NaN);
        if (!Number.isInteger(start) || start < 0) throw new RangeError('invalid catalogue cursor');
        const items_ = all.slice(start, start + limit);
        const nextIdx = start + items_.length;
        return { items: items_, next: nextIdx < all.length ? `i:${nextIdx}` : null };
      },
    },
    seeds: generated.seeds,
    binaryOutcome: (id) => {
      const p = byProp.get(id);
      return p && p.kind === 'BINARY_EVENT' && p.lifecycle === 'RESOLVED'
        ? p.recordedOutcome
        : null;
    },
    disputed: (id) => byProp.get(id)?.lifecycle === 'DISPUTED',
  };
  cache.set(key, u);
  return u;
}
