import {
  canonicalJson,
  combineRightsDecisions,
  evaluateDataRights,
  evaluateSourceRights,
  sha256Hex,
  SourceRightsPolicy,
  VenueDataRightsPolicy,
  type RightsDecision,
  type SignalVersionContent,
  type VenueId,
} from '@synodos/domain';
import type { Queryable } from '../db/pool';

/**
 * CURRENT rights for derived signal content (review finding R1).
 *
 * A signal version stores the publication decision made at generation time. That is immutable historical
 * provenance, never the current authorization. Every customer-facing use re-evaluates the policies in
 * force NOW for every source the content derives from:
 *   - DISPLAY      signal content / venue plans returned by the API
 *   - ALERT        immediately before an alert is inserted
 *   - EXPORT       signal content frozen in a Trade Decision Report, when the report is exported
 *   - PAPER_ENTRY  inside the paper-entry transaction (Transaction A)
 *
 * Fail closed: a missing, malformed, expired, revoked, not-yet-effective, ambiguous (two different
 * policies recorded at the same instant) or unreadable policy → not allowed. An empty source list is
 * not allowed.
 *
 * Race resistance (documented guarantee):
 *   - Policy writers (recordSourcePolicy / recordVenuePolicy) take a transaction-scoped EXCLUSIVE advisory
 *     lock per source while inserting the new version.
 *   - Actions (paper entry, alert delivery) take SHARED locks on all their sources inside their own
 *     transaction, then read the current policy. A policy change therefore commits either before the
 *     action reads it (the action sees it) or after the action commits (the action was authorized under
 *     the policy then in force). Expiry is time-based and evaluated at the action's clock.
 *   - Reads (API display) run in one REPEATABLE READ snapshot, so the content returned and the policy it
 *     was authorized against are the same snapshot.
 */

export type RightsUse = 'DISPLAY' | 'ALERT' | 'PAPER_ENTRY' | 'EXPORT';
export interface SourceRef {
  kind: 'UNDERLYING' | 'VENUE';
  id: string;
}
export interface CurrentRights {
  allowed: boolean;
  reasonCodes: string[];
  decisions: {
    source: SourceRef;
    outcome: RightsDecision['outcome'];
    reasonCodes: string[];
    policyVersion: string | null;
  }[];
}

const UNDERLYING_PURPOSES: Record<RightsUse, Parameters<typeof evaluateSourceRights>[1][]> = {
  DISPLAY: ['CUSTOMER_DISPLAY'],
  ALERT: ['CUSTOMER_DISPLAY', 'ALERT_DELIVERY'],
  PAPER_ENTRY: ['SIGNAL_GENERATION', 'CUSTOMER_DISPLAY'],
  EXPORT: ['EXPORT'],
};
// Venue policies have no alert purpose: an alert is a customer display of derived venue data.
type VenueUse = Pick<Parameters<typeof evaluateDataRights>[1], 'category' | 'purpose' | 'form'>;
const VENUE_USES: readonly VenueUse[] = [
  { category: 'ORDER_BOOKS', purpose: 'CUSTOMER_DISPLAY', form: 'NORMALIZED' },
  { category: 'ORDER_BOOKS', purpose: 'DERIVED_ANALYTICS', form: 'DERIVED' },
];
// Export of venue-derived content needs the venue's own EXPORT permission (as report export does).
const VENUE_USES_FOR: Record<RightsUse, readonly VenueUse[]> = {
  DISPLAY: VENUE_USES,
  ALERT: VENUE_USES,
  PAPER_ENTRY: VENUE_USES,
  EXPORT: [{ category: 'ORDER_BOOKS', purpose: 'EXPORT', form: 'NORMALIZED' }],
};

const lockKey = (s: SourceRef) => `rights:${s.kind}:${s.id}`;

/** Shared (actions) or exclusive (policy writers) transaction-scoped locks, in a fixed order (no deadlocks). */
export async function lockSources(
  tx: Queryable,
  sources: SourceRef[],
  mode: 'shared' | 'exclusive',
): Promise<void> {
  const keys = [...new Set(sources.map(lockKey))].sort();
  const fn = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  for (const k of keys) await tx.query(`SELECT ${fn}(hashtextextended($1, 0))`, [k]);
}

type Loaded<T> = { policy: T | null; problem: string | null; hash: string | null };

/** Latest policy, failing closed on malformed rows and on ambiguity (different policies, same instant). */
async function loadLatest<T>(
  q: Queryable,
  table: 'data_source_policies' | 'venue_data_rights_policies',
  keyCol: 'source_id' | 'venue_id',
  id: string,
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
): Promise<Loaded<T>> {
  const { rows } = await q.query<{ policy: unknown; recorded_at: Date }>(
    `SELECT policy, recorded_at FROM ${table} WHERE ${keyCol} = $1 ORDER BY recorded_at DESC, version DESC LIMIT 2`,
    [id],
  );
  if (!rows[0]) return { policy: null, problem: 'NO_POLICY', hash: null };
  if (
    rows[1] &&
    rows[1].recorded_at.getTime() === rows[0].recorded_at.getTime() &&
    canonicalJson(rows[1].policy) !== canonicalJson(rows[0].policy)
  )
    return { policy: null, problem: 'POLICY_AMBIGUOUS', hash: null };
  const parsed = schema.safeParse(rows[0].policy);
  if (!parsed.success) return { policy: null, problem: 'POLICY_MALFORMED', hash: null };
  return { policy: parsed.data, problem: null, hash: sha256Hex(canonicalJson(rows[0].policy)) };
}

export const loadCurrentSourcePolicy = (q: Queryable, sourceId: string) =>
  loadLatest<SourceRightsPolicy>(
    q,
    'data_source_policies',
    'source_id',
    sourceId,
    SourceRightsPolicy,
  );
export const loadCurrentVenuePolicy = (q: Queryable, venue: string) =>
  loadLatest<VenueDataRightsPolicy>(
    q,
    'venue_data_rights_policies',
    'venue_id',
    venue,
    VenueDataRightsPolicy,
  );

/**
 * Sources a version's content derives from. Probability/value content derives from underlying sources;
 * price-scalp content from the venue's own contract data. Plans additionally derive from their venue.
 */
export function contentSources(
  content: Pick<SignalVersionContent, 'strategy' | 'provenance'>,
): SourceRef[] {
  const kind = content.strategy === 'PRICE_SCALP' ? 'VENUE' : 'UNDERLYING';
  return [...new Set(content.provenance?.sources ?? [])].map((id) => ({ kind, id }));
}

export class RightsEvaluator {
  private readonly cache = new Map<
    string,
    Promise<RightsDecision & { policyHash: string | null }>
  >();
  constructor(
    private readonly q: Queryable,
    private readonly at: Date,
  ) {}

  private one(
    s: SourceRef,
    use: RightsUse,
  ): Promise<RightsDecision & { policyHash: string | null }> {
    const key = `${use}|${s.kind}|${s.id}`;
    let p = this.cache.get(key);
    if (!p) {
      p = (async () => {
        if (s.kind === 'UNDERLYING') {
          const l = await loadCurrentSourcePolicy(this.q, s.id);
          if (!l.policy)
            return {
              outcome: 'REVIEW_REQUIRED',
              reasonCodes: [l.problem!],
              policyId: s.id,
              policyVersion: null,
              policyHash: null,
            };
          const d = combineRightsDecisions(
            UNDERLYING_PURPOSES[use].map((pur) => evaluateSourceRights(l.policy, pur, this.at)),
          );
          return {
            ...d,
            policyId: l.policy.sourceId,
            policyVersion: l.policy.version,
            policyHash: l.hash,
          };
        }
        const l = await loadCurrentVenuePolicy(this.q, s.id);
        if (!l.policy)
          return {
            outcome: 'REVIEW_REQUIRED',
            reasonCodes: [l.problem!],
            policyId: null,
            policyVersion: null,
            policyHash: null,
          };
        const d = combineRightsDecisions(
          VENUE_USES_FOR[use].map((u) =>
            evaluateDataRights(l.policy, { venue: s.id as VenueId, ...u, at: this.at }),
          ),
        );
        return {
          ...d,
          policyId: l.policy.policyId,
          policyVersion: l.policy.version,
          policyHash: l.hash,
        };
      })();
      this.cache.set(key, p);
    }
    return p;
  }

  async evaluate(sources: SourceRef[], use: RightsUse): Promise<CurrentRights> {
    if (sources.length === 0) return { allowed: false, reasonCodes: ['NO_SOURCES'], decisions: [] };
    const decisions = [];
    for (const s of sources) {
      const d = await this.one(s, use);
      decisions.push({
        source: s,
        outcome: d.outcome,
        reasonCodes: d.reasonCodes,
        policyVersion: d.policyVersion,
      });
    }
    const failed = decisions.filter((d) => d.outcome !== 'ALLOW');
    return {
      allowed: failed.length === 0,
      reasonCodes: [
        ...new Set(
          failed.flatMap((d) =>
            d.reasonCodes.map((c) => `CURRENT:${d.source.kind}:${d.source.id}:${c}`),
          ),
        ),
      ],
      decisions,
    };
  }

  /** Immutable provenance: the exact policy versions/hashes in force at generation time. */
  async provenance(sources: SourceRef[]): Promise<
    {
      kind: string;
      id: string;
      policyId: string | null;
      policyVersion: string | null;
      policyHash: string | null;
      outcome: string;
    }[]
  > {
    const out = [];
    for (const s of sources) {
      const d = await this.one(s, 'DISPLAY');
      out.push({
        kind: s.kind,
        id: s.id,
        policyId: d.policyId,
        policyVersion: d.policyVersion,
        policyHash: d.policyHash,
        outcome: d.outcome,
      });
    }
    return out;
  }
}

/** Append a source policy version under an exclusive lock (serialises against in-flight actions). */
export async function recordSourcePolicy(tx: Queryable, p: SourceRightsPolicy): Promise<boolean> {
  await lockSources(tx, [{ kind: 'UNDERLYING', id: p.sourceId }], 'exclusive');
  const { rowCount } = await tx.query(
    `INSERT INTO data_source_policies (source_id, version, status, policy) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [p.sourceId, p.version, p.status, JSON.stringify(p)],
  );
  return (rowCount ?? 0) > 0;
}

export async function recordVenuePolicy(tx: Queryable, p: VenueDataRightsPolicy): Promise<boolean> {
  await lockSources(tx, [{ kind: 'VENUE', id: p.venue }], 'exclusive');
  const { rowCount } = await tx.query(
    `INSERT INTO venue_data_rights_policies (policy_id, version, venue_id, status, policy) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [p.policyId, p.version, p.venue, p.status, JSON.stringify(p)],
  );
  return (rowCount ?? 0) > 0;
}
