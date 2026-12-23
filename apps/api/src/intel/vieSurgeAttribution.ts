import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { lockSources, loadCurrentSourcePolicy } from './currentRights';
import { assertMarketStudyPolicy } from './eventStudyExecution';
import { assertRightsPolicyCurrent, type SourceRightsPolicy } from './fundamentalEvents';
import {
  queryFundamentalAttribution,
  type FundamentalAttributionResult,
} from './fundamentalAttribution';

export const VIE_SURGE_TYPES = ['VOLUME_SURGE', 'PRICE_VOLUME_SURGE'] as const;

export const VIESurgeInput = z
  .object({
    surgeId: z.string().trim().min(1).max(160),
    instrumentId: z.string().trim().min(1).max(160),
    anomalyType: z.enum(VIE_SURGE_TYPES),
    moveStartedAt: z.string().datetime({ offset: true }),
    observedAt: z.string().datetime({ offset: true }),
    timeframeSec: z.number().int().min(60).max(86_400),
    volumeRatio: z.number().finite().gt(1).max(1_000_000),
    currentQuoteTurnover: z.number().finite().nonnegative().max(1e18).optional(),
    baselineQuoteTurnover: z.number().finite().positive().max(1e18).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Date.parse(value.observedAt) < Date.parse(value.moveStartedAt)) {
      ctx.addIssue({
        code: 'custom',
        path: ['observedAt'],
        message: 'observedAt must not precede moveStartedAt',
      });
    }
    if (Date.parse(value.observedAt) - Date.parse(value.moveStartedAt) > 30 * 86_400_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['moveStartedAt'],
        message: 'VIE surge windows cannot exceed 30 days',
      });
    }
    if (
      value.currentQuoteTurnover !== undefined &&
      value.baselineQuoteTurnover !== undefined &&
      value.baselineQuoteTurnover > value.currentQuoteTurnover
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['baselineQuoteTurnover'],
        message: 'baselineQuoteTurnover cannot exceed currentQuoteTurnover',
      });
    }
  });
export type VIESurgeInput = z.infer<typeof VIESurgeInput>;

export class VIESurgeAttributionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
type CrosswalkRow = {
  crosswalk_id: string;
  asset_id: string;
  instrument_id: string;
  relationship: 'SAME_ASSET_SPOT' | 'SAME_ASSET_PERPETUAL' | 'INDEX_REFERENCE';
  valid_from: Date;
  valid_to: Date | null;
  kind: 'SPOT' | 'PERPETUAL' | 'INDEX';
  exchange: string;
  quote_unit: string;
  source_id: string;
  data_class: 'SYNTHETIC' | 'VENUE_API';
};
type ResolvedSurge = { crosswalk: CrosswalkRow; marketPolicyVersion: string };
type SourcePolicyRow = { source_id: string; enabled: boolean; policy: SourceRightsPolicy };
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function validateTimes(input: VIESurgeInput, now: Date): void {
  if (!Number.isFinite(now.getTime()))
    throw new VIESurgeAttributionError('INVALID_CLOCK', 'The VIE attribution clock is invalid.');
  if (
    Date.parse(input.moveStartedAt) > now.getTime() ||
    Date.parse(input.observedAt) > now.getTime()
  ) {
    throw new VIESurgeAttributionError(
      'FUTURE_SURGE_TIME',
      'VIE surge timestamps cannot be in the future.',
    );
  }
}

async function resolveSurge(db: Db, input: VIESurgeInput, now: Date): Promise<ResolvedSurge> {
  return withTransaction(db, async (tx) => {
    const candidates = await tx.query<CrosswalkRow>(
      `SELECT c.crosswalk_id, c.asset_id, c.instrument_id, c.relationship,
              c.valid_from, c.valid_to, i.kind, i.exchange, i.quote_unit,
              i.source_id, i.data_class
         FROM intel_asset_instrument_crosswalk c
         JOIN intel_assets a ON a.asset_id = c.asset_id
         JOIN instruments i ON i.instrument_id = c.instrument_id
        WHERE c.instrument_id = $1
          AND c.verification_status = 'VERIFIED'
          AND a.identity_status = 'VERIFIED'
          AND c.valid_from <= $2::timestamptz
          AND (c.valid_to IS NULL OR c.valid_to > $2::timestamptz)
          AND NOT EXISTS (
            SELECT 1 FROM intel_asset_instrument_crosswalk_retirements r
             WHERE r.crosswalk_id = c.crosswalk_id
          )
        ORDER BY c.crosswalk_id`,
      [input.instrumentId, input.moveStartedAt],
    );
    if (candidates.rows.length === 0) {
      throw new VIESurgeAttributionError(
        'VERIFIED_CROSSWALK_NOT_FOUND',
        'No verified canonical asset mapping is valid at the surge start.',
      );
    }
    if (candidates.rows.length !== 1) {
      throw new VIESurgeAttributionError(
        'AMBIGUOUS_CROSSWALK',
        'The instrument maps to multiple verified assets at the surge start.',
      );
    }

    const initial = candidates.rows[0]!;
    await tx.query(
      "SELECT pg_advisory_xact_lock_shared(hashtextextended('intel-asset-crosswalk:' || $1, 0))",
      [initial.crosswalk_id],
    );
    const refreshed = await tx.query<CrosswalkRow>(
      `SELECT c.crosswalk_id, c.asset_id, c.instrument_id, c.relationship,
              c.valid_from, c.valid_to, i.kind, i.exchange, i.quote_unit,
              i.source_id, i.data_class
         FROM intel_asset_instrument_crosswalk c
         JOIN intel_assets a ON a.asset_id = c.asset_id
         JOIN instruments i ON i.instrument_id = c.instrument_id
        WHERE c.crosswalk_id = $1
          AND c.verification_status = 'VERIFIED'
          AND a.identity_status = 'VERIFIED'
          AND c.valid_from <= $2::timestamptz
          AND (c.valid_to IS NULL OR c.valid_to > $2::timestamptz)
          AND NOT EXISTS (
            SELECT 1 FROM intel_asset_instrument_crosswalk_retirements r
             WHERE r.crosswalk_id = c.crosswalk_id
          )`,
      [initial.crosswalk_id, input.moveStartedAt],
    );
    const crosswalk = refreshed.rows[0];
    if (!crosswalk) {
      throw new VIESurgeAttributionError(
        'CROSSWALK_RETIRED_OR_EXPIRED',
        'The asset mapping was retired or is no longer valid.',
      );
    }

    const kindMatches =
      (crosswalk.relationship === 'SAME_ASSET_SPOT' && crosswalk.kind === 'SPOT') ||
      (crosswalk.relationship === 'SAME_ASSET_PERPETUAL' && crosswalk.kind === 'PERPETUAL') ||
      (crosswalk.relationship === 'INDEX_REFERENCE' && crosswalk.kind === 'INDEX');
    if (!kindMatches)
      throw new VIESurgeAttributionError(
        'CROSSWALK_KIND_MISMATCH',
        'The asset mapping does not match the instrument kind.',
      );
    if (crosswalk.data_class !== 'SYNTHETIC' && crosswalk.data_class !== 'VENUE_API') {
      throw new VIESurgeAttributionError(
        'DATA_CLASS_UNSUPPORTED',
        'The market data class is unsupported.',
      );
    }

    await lockSources(tx, [{ kind: 'UNDERLYING', id: crosswalk.source_id }], 'shared');
    const loaded = await loadCurrentSourcePolicy(tx, crosswalk.source_id);
    if (!loaded.policy) {
      throw new VIESurgeAttributionError(
        'MARKET_RIGHTS_MISSING',
        'No unambiguous market-data rights policy exists.',
      );
    }
    let marketPolicy: ReturnType<typeof assertMarketStudyPolicy>;
    try {
      marketPolicy = assertMarketStudyPolicy(
        loaded.policy,
        crosswalk.source_id,
        crosswalk.data_class,
        now,
      );
    } catch {
      throw new VIESurgeAttributionError(
        'MARKET_RIGHTS_BLOCKED',
        'Market rights do not permit storage, feature calculation and customer display.',
      );
    }

    const observations = await tx.query<{ total: number; eligible: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (
                WHERE source_id = $3 AND data_class = $4 AND received_at <= $5::timestamptz
              )::int AS eligible
         FROM market_observations
        WHERE instrument_id = $1 AND timeframe_sec = $2
          AND observed_at >= $6::timestamptz AND observed_at <= $7::timestamptz`,
      [
        crosswalk.instrument_id,
        input.timeframeSec,
        crosswalk.source_id,
        crosswalk.data_class,
        now.toISOString(),
        input.moveStartedAt,
        input.observedAt,
      ],
    );
    const counts = observations.rows[0];
    if (!counts || counts.total === 0) {
      throw new VIESurgeAttributionError(
        'SURGE_MARKET_EVIDENCE_MISSING',
        'No stored market observations cover the surge window.',
      );
    }
    if (counts.total !== counts.eligible) {
      throw new VIESurgeAttributionError(
        'MARKET_SOURCE_MISMATCH',
        'Surge-window bars do not match the instrument source and data class.',
      );
    }
    return { crosswalk, marketPolicyVersion: marketPolicy.version };
  });
}

/** Field by field: jsonb does not keep the order of keys, so the texts differ for equal values. */
function samePolicyVersions(
  a: Array<{ sourceId: string; version: number }>,
  b: Array<{ sourceId: string; version: number }>,
): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => x.sourceId === b[i]!.sourceId && x.version === b[i]!.version)
  );
}

async function lockAndCheckEventSources(
  tx: Tx,
  attribution: FundamentalAttributionResult,
  now: Date,
): Promise<Array<{ sourceId: string; version: number }>> {
  const sourceIds = new Set<string>();
  for (const item of attribution.items) {
    for (const link of item.links) {
      for (const evidence of link.evidence) sourceIds.add(evidence.sourceId);
    }
  }
  const ordered = [...sourceIds].sort();
  for (const sourceId of ordered) {
    await tx.query(
      "SELECT pg_advisory_xact_lock_shared(hashtextextended('intel-source-rights:' || $1, 0))",
      [sourceId],
    );
  }
  if (ordered.length === 0) return [];

  const policies = await tx.query<SourcePolicyRow>(
    `SELECT s.source_id, s.enabled,
            jsonb_build_object(
              'sourceId', r.source_id, 'version', r.version, 'status', r.status,
              'effectiveAt', r.effective_at, 'expiresAt', r.expires_at, 'revokedAt', r.revoked_at,
              'canIngest', r.can_ingest, 'canStoreMetadata', r.can_store_metadata,
              'canStoreHeadline', r.can_store_headline, 'canStoreExcerpt', r.can_store_excerpt,
              'canDerive', r.can_derive, 'canModelProcess', r.can_model_process,
              'canDisplayTitle', r.can_display_title, 'canDisplayDerived', r.can_display_derived,
              'canDisplayExcerpt', r.can_display_excerpt, 'canAlert', r.can_alert,
              'canExport', r.can_export, 'canRetainHistory', r.can_retain_history,
              'canHistoricalReplay', r.can_historical_replay, 'maxExcerptChars', r.max_excerpt_chars
            ) AS policy
       FROM intel_content_sources s
       JOIN LATERAL (
         SELECT * FROM intel_source_rights x
          WHERE x.source_id = s.source_id ORDER BY version DESC LIMIT 1
       ) r ON true
      WHERE s.source_id = ANY($1::text[])
      ORDER BY s.source_id`,
    [ordered],
  );
  if (policies.rows.length !== ordered.length) {
    throw new VIESurgeAttributionError(
      'EVENT_RIGHTS_CHANGED',
      'An event source no longer has a current rights record.',
    );
  }

  const versions: Array<{ sourceId: string; version: number }> = [];
  for (const row of policies.rows) {
    if (!row.enabled)
      throw new VIESurgeAttributionError(
        'EVENT_RIGHTS_CHANGED',
        'An event source was disabled during attribution.',
      );
    for (const purpose of ['DERIVE', 'DISPLAY', 'DISPLAY_DERIVED', 'HISTORY'] as const) {
      try {
        assertRightsPolicyCurrent(row.policy, now, purpose);
      } catch {
        throw new VIESurgeAttributionError(
          'EVENT_RIGHTS_CHANGED',
          'Current event-source rights no longer permit this result.',
        );
      }
    }
    versions.push({ sourceId: row.source_id, version: row.policy.version });
  }
  return versions;
}

export async function processVIESurge(db: Db, rawInput: unknown, now: Date = new Date()) {
  const parsed = VIESurgeInput.parse(rawInput);
  const input: VIESurgeInput = {
    ...parsed,
    moveStartedAt: new Date(parsed.moveStartedAt).toISOString(),
    observedAt: new Date(parsed.observedAt).toISOString(),
  };
  validateTimes(input, now);

  const resolved = await resolveSurge(db, input, now);
  const attribution = await queryFundamentalAttribution(
    db,
    { assetId: resolved.crosswalk.asset_id, moveStartedAt: input.moveStartedAt, limit: 50 },
    now,
  );

  return withTransaction(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('vie-surge:' || $1, 0))", [
      input.surgeId,
    ]);

    const fingerprintInput = {
      surgeId: input.surgeId,
      instrumentId: input.instrumentId,
      anomalyType: input.anomalyType,
      moveStartedAt: input.moveStartedAt,
      observedAt: input.observedAt,
      timeframeSec: input.timeframeSec,
      volumeRatio: input.volumeRatio,
      currentQuoteTurnover: input.currentQuoteTurnover ?? null,
      baselineQuoteTurnover: input.baselineQuoteTurnover ?? null,
      assetId: resolved.crosswalk.asset_id,
      crosswalkId: resolved.crosswalk.crosswalk_id,
      marketPolicyVersion: resolved.marketPolicyVersion,
    };
    const fingerprint = sha256(fingerprintInput);
    const eventPolicyVersions = await lockAndCheckEventSources(tx, attribution, now);
    const attributionHash = sha256(attribution);
    const existing = await tx.query<{
      run_id: string;
      fingerprint: string;
      result: FundamentalAttributionResult;
      attribution_hash: string;
      event_source_policy_versions: Array<{ sourceId: string; version: number }>;
      status: string;
      event_count: number;
      potential_catalyst_count: number;
    }>(
      `SELECT run_id, fingerprint, attribution_hash, event_source_policy_versions,
              result, status, event_count, potential_catalyst_count
         FROM intel_vie_surge_attributions
        WHERE source_system = 'VIE' AND surge_id = $1`,
      [input.surgeId],
    );
    if (existing.rows[0]) {
      const previous = existing.rows[0];
      if (previous.fingerprint !== fingerprint) {
        throw new VIESurgeAttributionError(
          'SURGE_ID_REUSED',
          'The VIE surge ID was reused with different immutable input.',
        );
      }
      if (
        previous.attribution_hash !== attributionHash ||
        !samePolicyVersions(previous.event_source_policy_versions, eventPolicyVersions)
      ) {
        throw new VIESurgeAttributionError(
          'ATTRIBUTION_CONTEXT_CHANGED',
          'Current event visibility or rights differ from the stored surge attribution; the previous result is not returned.',
        );
      }
      return {
        runId: previous.run_id,
        idempotent: true,
        status: previous.status,
        eventCount: previous.event_count,
        potentialCatalystCount: previous.potential_catalyst_count,
        attribution: previous.result,
        dataClass: resolved.crosswalk.data_class,
      };
    }

    await tx.query(
      "SELECT pg_advisory_xact_lock_shared(hashtextextended('intel-asset-crosswalk:' || $1, 0))",
      [resolved.crosswalk.crosswalk_id],
    );
    await lockSources(tx, [{ kind: 'UNDERLYING', id: resolved.crosswalk.source_id }], 'shared');

    const crosswalkCheck = await tx.query<{ retired: boolean; valid: boolean }>(
      `SELECT
          EXISTS (SELECT 1 FROM intel_asset_instrument_crosswalk_retirements r
                   WHERE r.crosswalk_id = c.crosswalk_id) AS retired,
          (c.verification_status = 'VERIFIED' AND a.identity_status = 'VERIFIED'
            AND c.valid_from <= $2::timestamptz
            AND (c.valid_to IS NULL OR c.valid_to > $2::timestamptz)) AS valid
         FROM intel_asset_instrument_crosswalk c
         JOIN intel_assets a ON a.asset_id = c.asset_id
        WHERE c.crosswalk_id = $1`,
      [resolved.crosswalk.crosswalk_id, input.moveStartedAt],
    );
    if (!crosswalkCheck.rows[0]?.valid || crosswalkCheck.rows[0]?.retired) {
      throw new VIESurgeAttributionError(
        'CROSSWALK_CHANGED',
        'The owner-managed mapping changed during attribution.',
      );
    }

    const marketPolicy = await loadCurrentSourcePolicy(tx, resolved.crosswalk.source_id);
    if (!marketPolicy.policy) {
      throw new VIESurgeAttributionError(
        'MARKET_RIGHTS_CHANGED',
        'The market-data policy changed during attribution.',
      );
    }
    let currentPolicy: ReturnType<typeof assertMarketStudyPolicy>;
    try {
      currentPolicy = assertMarketStudyPolicy(
        marketPolicy.policy,
        resolved.crosswalk.source_id,
        resolved.crosswalk.data_class,
        now,
      );
    } catch {
      throw new VIESurgeAttributionError(
        'MARKET_RIGHTS_CHANGED',
        'Current market-data rights no longer permit attribution.',
      );
    }
    if (currentPolicy.version !== resolved.marketPolicyVersion) {
      throw new VIESurgeAttributionError(
        'MARKET_RIGHTS_CHANGED',
        'Market-data policy version changed; retry the surge attribution.',
      );
    }

    const potentialCatalystCount = attribution.items.filter(
      (item) => item.tier === 'POTENTIAL_CATALYST',
    ).length;
    const status =
      potentialCatalystCount > 0
        ? 'POTENTIAL_CATALYST_CANDIDATE'
        : attribution.items.length > 0
          ? 'RELATED_CONTEXT_ONLY'
          : 'NO_MATCHING_EVENT_CONTEXT';
    const runId = randomUUID();

    await tx.query(
      `INSERT INTO intel_vie_surge_attributions(
        run_id, source_system, surge_id, fingerprint, instrument_id, crosswalk_id,
        asset_id, anomaly_type, timeframe_sec, move_started_at, observed_at,
        market_source_id, market_policy_version, data_class, input_metrics,
        event_source_policy_versions, attribution_as_of, status, event_count,
        potential_catalyst_count, attribution_hash, result
      ) VALUES(
        $1, 'VIE', $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21
      )`,
      [
        runId,
        input.surgeId,
        fingerprint,
        input.instrumentId,
        resolved.crosswalk.crosswalk_id,
        resolved.crosswalk.asset_id,
        input.anomalyType,
        input.timeframeSec,
        input.moveStartedAt,
        input.observedAt,
        resolved.crosswalk.source_id,
        resolved.marketPolicyVersion,
        resolved.crosswalk.data_class,
        JSON.stringify({
          volumeRatio: input.volumeRatio,
          currentQuoteTurnover: input.currentQuoteTurnover ?? null,
          baselineQuoteTurnover: input.baselineQuoteTurnover ?? null,
        }),
        JSON.stringify(eventPolicyVersions),
        now.toISOString(),
        status,
        attribution.items.length,
        potentialCatalystCount,
        attributionHash,
        JSON.stringify(attribution),
      ],
    );

    return {
      runId,
      idempotent: false,
      status,
      eventCount: attribution.items.length,
      potentialCatalystCount,
      attribution,
      dataClass: resolved.crosswalk.data_class,
    };
  });
}
