import type { Db } from '../db/pool';
import { withSnapshot } from '../db/pool';
import { OFFICIAL_SOURCE_CLASSES, OWN_STATEMENTS } from './fundamentalEvents';

export type AttributionTiming =
  | 'SCANNER_KNOWN_BEFORE_MOVE'
  | 'PUBLISHED_PRE_MOVE_NOT_READY'
  | 'PUBLISHED_AFTER_MOVE'
  | 'PUBLICATION_TIME_UNKNOWN';

export type AttributionTier =
  | 'POTENTIAL_CATALYST'
  | 'PRE_MOVE_RELATED_CONTEXT'
  | 'PUBLISHED_PRE_MOVE_NOT_READY'
  | 'PUBLISHED_AFTER_MOVE_CONTEXT'
  | 'TIMING_UNKNOWN'
  | 'RETRACTED_OR_SUPERSEDED';

export interface AttributionEvidenceTimestamps {
  publishedAt: string | Date | null;
  firstSeenAt: string | Date;
  ingestedAt: string | Date;
  sourceUpdatedAt: string | Date | null;
  eventVersionRecordedAt: string | Date;
  assetLinkRecordedAt: string | Date;
}

export class FundamentalAttributionError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = 'FundamentalAttributionError';
    this.code = code;
  }
}

function instant(value: string | Date, field: string): number {
  const raw = value instanceof Date ? value.toISOString() : value;
  const zonedIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
  if (typeof raw !== 'string' || !zonedIso.test(raw)) {
    throw new FundamentalAttributionError(
      'INVALID_TIMESTAMP',
      field + ' must include an explicit timezone.',
    );
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) {
    throw new FundamentalAttributionError(
      'INVALID_TIMESTAMP',
      field + ' must be a valid ISO-8601 timestamp.',
    );
  }
  return parsed;
}

function iso(value: string | Date | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * A story being published before a move is not enough to say the scanner knew about it.
 * It must also have been observed, ingested, normalized into an event version, and linked
 * to the verified asset before the measured move began.
 */
export function classifyAttributionTiming(
  evidence: AttributionEvidenceTimestamps,
  moveStartedAt: string,
): AttributionTiming {
  const moveAt = instant(moveStartedAt, 'moveStartedAt');
  if (evidence.publishedAt === null) return 'PUBLICATION_TIME_UNKNOWN';

  const publishedAt = instant(evidence.publishedAt, 'publishedAt');
  if (publishedAt > moveAt) return 'PUBLISHED_AFTER_MOVE';

  const availableAt = [
    instant(evidence.firstSeenAt, 'firstSeenAt'),
    instant(evidence.ingestedAt, 'ingestedAt'),
    evidence.sourceUpdatedAt === null
      ? Number.NEGATIVE_INFINITY
      : instant(evidence.sourceUpdatedAt, 'sourceUpdatedAt'),
    instant(evidence.eventVersionRecordedAt, 'eventVersionRecordedAt'),
    instant(evidence.assetLinkRecordedAt, 'assetLinkRecordedAt'),
  ];
  return availableAt.every((time) => time <= moveAt)
    ? 'SCANNER_KNOWN_BEFORE_MOVE'
    : 'PUBLISHED_PRE_MOVE_NOT_READY';
}

function tierOrder(tier: AttributionTier): number {
  return {
    POTENTIAL_CATALYST: 0,
    PRE_MOVE_RELATED_CONTEXT: 1,
    PUBLISHED_PRE_MOVE_NOT_READY: 2,
    PUBLISHED_AFTER_MOVE_CONTEXT: 3,
    TIMING_UNKNOWN: 4,
    RETRACTED_OR_SUPERSEDED: 5,
  }[tier];
}

interface AssetRow {
  asset_id: string;
  symbol: string;
  name: string;
  chain_id: string | null;
}

interface LinkRow {
  event_id: string;
  version: number;
  category: string;
  status: string;
  severity: string;
  source_confidence: string;
  title: string;
  event_occurred_at: Date | null;
  time_precision: string;
  event_version_recorded_at: Date;
  link_id: string;
  relationship: 'DIRECT' | 'INDIRECT' | 'SPECULATIVE';
  mechanism: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  asset_link_recorded_at: Date;
}

interface EvidenceRow {
  link_id: string;
  observation_id: string;
  source_id: string;
  display_name: string;
  source_class: string;
  attribution_text: string | null;
  lineage_type: string;
  rights_version: number;
  published_at: Date | null;
  first_seen_at: Date;
  ingested_at: Date;
  source_updated_at: Date | null;
}

export interface FundamentalAttributionEvidence {
  observationId: string;
  sourceId: string;
  sourceName: string;
  sourceClass: string;
  attribution: string | null;
  lineageType: string;
  rightsVersion: number;
  publishedAt: string | null;
  firstSeenAt: string;
  ingestedAt: string;
  sourceUpdatedAt: string | null;
  timing: AttributionTiming;
}

export interface FundamentalAttributionLink {
  relationship: 'DIRECT' | 'INDIRECT' | 'SPECULATIVE';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  mechanism: string;
  timing: AttributionTiming;
  tier: AttributionTier;
  reasonCodes: string[];
  evidence: FundamentalAttributionEvidence[];
}

export interface FundamentalAttributionItem {
  eventId: string;
  version: number;
  category: string;
  status: string;
  severity: string;
  sourceConfidence: string;
  title: string;
  eventOccurredAt: string | null;
  timePrecision: string;
  eventVersionRecordedAt: string;
  tier: AttributionTier;
  links: FundamentalAttributionLink[];
}

export interface FundamentalAttributionResult {
  label: 'FUNDAMENTAL / RIGHTS-CHECKED / RETROSPECTIVE-CONTEXT';
  disclaimer: string;
  asset: { assetId: string; symbol: string; name: string; chainId: string | null };
  moveStartedAt: string;
  causality: 'NOT_ESTABLISHED';
  directionalImpact: 'NOT_INFERRED';
  items: FundamentalAttributionItem[];
}

export function hasPreMoveConfidenceEvidence(
  sourceConfidence: string,
  evidence: Array<
    Pick<FundamentalAttributionEvidence, 'sourceId' | 'sourceClass' | 'lineageType' | 'timing'>
  >,
): boolean {
  const available = evidence.filter((item) => item.timing === 'SCANNER_KNOWN_BEFORE_MOVE');
  if (sourceConfidence === 'PRIMARY_CONFIRMED') {
    return available.some(
      (item) =>
        OFFICIAL_SOURCE_CLASSES.includes(item.sourceClass) &&
        OWN_STATEMENTS.includes(item.lineageType),
    );
  }
  if (sourceConfidence === 'INDEPENDENTLY_CORROBORATED') {
    const independentSources = new Set(
      available
        .filter(
          (item) =>
            item.lineageType === 'ORIGINATES' || item.lineageType === 'INDEPENDENT_CORROBORATION',
        )
        .map((item) => item.sourceId),
    );
    return independentSources.size >= 2;
  }
  return false;
}

function aggregateTiming(timings: AttributionTiming[]): AttributionTiming {
  if (timings.includes('SCANNER_KNOWN_BEFORE_MOVE')) return 'SCANNER_KNOWN_BEFORE_MOVE';
  if (timings.includes('PUBLISHED_PRE_MOVE_NOT_READY')) return 'PUBLISHED_PRE_MOVE_NOT_READY';
  if (timings.includes('PUBLISHED_AFTER_MOVE')) return 'PUBLISHED_AFTER_MOVE';
  return 'PUBLICATION_TIME_UNKNOWN';
}

function classifyTier(input: {
  eventStatus: string;
  sourceConfidence: string;
  relationship: LinkRow['relationship'];
  linkConfidence: LinkRow['confidence'];
  timing: AttributionTiming;
  confidenceEvidenceReady: boolean;
}): AttributionTier {
  if (input.eventStatus === 'RETRACTED' || input.eventStatus === 'SUPERSEDED') {
    return 'RETRACTED_OR_SUPERSEDED';
  }
  if (input.timing === 'PUBLISHED_PRE_MOVE_NOT_READY') return 'PUBLISHED_PRE_MOVE_NOT_READY';
  if (input.timing === 'PUBLISHED_AFTER_MOVE') return 'PUBLISHED_AFTER_MOVE_CONTEXT';
  if (input.timing === 'PUBLICATION_TIME_UNKNOWN') return 'TIMING_UNKNOWN';

  const strongEvidence =
    input.timing === 'SCANNER_KNOWN_BEFORE_MOVE' &&
    input.eventStatus !== 'REPORTED_UNCONFIRMED' &&
    input.relationship === 'DIRECT' &&
    input.linkConfidence === 'HIGH' &&
    ['PRIMARY_CONFIRMED', 'INDEPENDENTLY_CORROBORATED'].includes(input.sourceConfidence) &&
    input.confidenceEvidenceReady;

  return strongEvidence ? 'POTENTIAL_CATALYST' : 'PRE_MOVE_RELATED_CONTEXT';
}

function tierReasonCodes(input: {
  eventStatus: string;
  sourceConfidence: string;
  relationship: LinkRow['relationship'];
  linkConfidence: LinkRow['confidence'];
  timing: AttributionTiming;
  confidenceEvidenceReady: boolean;
}): string[] {
  const reasons = [
    'CAUSALITY_NOT_ESTABLISHED',
    'DIRECTIONAL_IMPACT_NOT_INFERRED',
    input.timing,
    'ASSET_LINK_' + input.relationship,
    'LINK_CONFIDENCE_' + input.linkConfidence,
    'EVENT_SOURCE_' + input.sourceConfidence,
    'EVENT_STATUS_' + input.eventStatus,
    input.confidenceEvidenceReady
      ? 'QUALIFYING_SOURCE_EVIDENCE_PRE_MOVE'
      : 'NO_QUALIFYING_SOURCE_EVIDENCE_PRE_MOVE',
  ];
  return reasons;
}

/**
 * Read-only, point-in-time event context for a move in a verified asset.
 * Every event source must still permit derivation, title display, derived display and history.
 * No raw provider text, excerpts, model output or numeric probability is returned.
 */
export async function queryFundamentalAttribution(
  db: Db,
  input: { assetId: string; moveStartedAt: string; limit?: number },
  now: Date = new Date(),
): Promise<FundamentalAttributionResult> {
  const assetId = input.assetId.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{1,159}$/u.test(assetId)) {
    throw new FundamentalAttributionError(
      'INVALID_ASSET_ID',
      'A canonical verified asset ID is required.',
    );
  }
  if (!Number.isFinite(now.getTime())) {
    throw new FundamentalAttributionError('INVALID_CLOCK', 'The attribution clock is invalid.');
  }
  const moveTime = instant(input.moveStartedAt, 'moveStartedAt');
  if (moveTime > now.getTime()) {
    throw new FundamentalAttributionError(
      'FUTURE_MOVE_TIME',
      'Move start time must not be in the future.',
    );
  }
  const moveStartedAt = new Date(moveTime).toISOString();
  const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 25)));
  const asOf = now.toISOString();

  return withSnapshot(db, async (tx) => {
    const assetResult = await tx.query<AssetRow>(
      [
        'SELECT asset_id, symbol, name, chain_id',
        '  FROM intel_assets',
        " WHERE asset_id = $1 AND identity_status = 'VERIFIED'",
      ].join('\n'),
      [assetId],
    );
    const asset = assetResult.rows[0];
    if (!asset) {
      throw new FundamentalAttributionError(
        'VERIFIED_ASSET_NOT_FOUND',
        'The verified coin identity was not found.',
      );
    }

    const linksResult = await tx.query<LinkRow>(
      [
        'WITH latest_versions AS (',
        '  SELECT DISTINCT ON (event_id) event_id, version, category, status, severity, source_confidence,',
        '         title, event_occurred_at, time_precision, recorded_at',
        '    FROM intel_event_versions',
        '   ORDER BY event_id, version DESC',
        '), source_visibility AS (',
        '  SELECT eo.event_id, eo.event_version, count(*)::int AS source_count,',
        "         count(*) FILTER (WHERE s.enabled = true AND r.status = 'APPROVED'",
        '           AND r.effective_at <= $2::timestamptz AND r.expires_at > $2::timestamptz',
        '           AND (r.revoked_at IS NULL OR r.revoked_at > $2::timestamptz)',
        '           AND r.can_derive = true AND r.can_display_title = true',
        '           AND r.can_display_derived = true AND r.can_retain_history = true)::int AS eligible_count',
        '    FROM intel_event_observations eo',
        '    JOIN intel_source_observations o ON o.observation_id = eo.observation_id',
        '    JOIN intel_content_sources s ON s.source_id = o.source_id',
        '    LEFT JOIN LATERAL (',
        '      SELECT status, effective_at, expires_at, revoked_at, can_derive, can_display_title,',
        '             can_display_derived, can_retain_history',
        '        FROM intel_source_rights sr WHERE sr.source_id = o.source_id',
        '       ORDER BY version DESC LIMIT 1',
        '    ) r ON true',
        '   GROUP BY eo.event_id, eo.event_version',
        ')',
        'SELECT v.event_id::text, v.version, v.category, v.status, v.severity, v.source_confidence,',
        '       v.title, v.event_occurred_at, v.time_precision, v.recorded_at AS event_version_recorded_at,',
        '       al.link_id::text, al.relationship, al.mechanism, al.confidence,',
        '       al.recorded_at AS asset_link_recorded_at',
        '  FROM latest_versions v',
        '  JOIN source_visibility x ON x.event_id = v.event_id AND x.event_version = v.version',
        '  JOIN intel_event_asset_links al ON al.event_id = v.event_id AND al.event_version = v.version',
        "  JOIN intel_assets a ON a.asset_id = al.asset_id AND a.identity_status = 'VERIFIED'",
        ' WHERE a.asset_id = $1 AND x.source_count > 0 AND x.source_count = x.eligible_count',
        '   AND EXISTS (SELECT 1 FROM intel_event_asset_link_evidence le WHERE le.link_id = al.link_id)',
        ' ORDER BY v.recorded_at DESC, v.event_id, al.link_id',
        ' LIMIT $3',
      ].join('\n'),
      [assetId, asOf, limit],
    );

    const linkRows = linksResult.rows;
    if (linkRows.length === 0) {
      return {
        label: 'FUNDAMENTAL / RIGHTS-CHECKED / RETROSPECTIVE-CONTEXT',
        disclaimer:
          'No currently rights-visible event links were found for this verified asset. ' +
          'Absence of a recorded event is not evidence that no catalyst existed.',
        asset: {
          assetId: asset.asset_id,
          symbol: asset.symbol,
          name: asset.name,
          chainId: asset.chain_id,
        },
        moveStartedAt,
        causality: 'NOT_ESTABLISHED',
        directionalImpact: 'NOT_INFERRED',
        items: [],
      };
    }

    const linkIds = linkRows.map((row) => row.link_id);
    const evidenceResult = await tx.query<EvidenceRow>(
      [
        'SELECT le.link_id::text, o.observation_id::text, o.source_id, s.display_name, s.source_class,',
        '       r.attribution_text, eo.lineage_type, o.rights_version, o.published_at, o.first_seen_at,',
        '       o.ingested_at, o.source_updated_at',
        '  FROM intel_event_asset_link_evidence le',
        '  JOIN intel_source_observations o ON o.observation_id = le.observation_id',
        '  JOIN intel_event_asset_links al ON al.link_id = le.link_id',
        '  JOIN intel_event_observations eo ON eo.event_id = al.event_id',
        '       AND eo.event_version = al.event_version',
        '                                  AND eo.observation_id = o.observation_id',
        '  JOIN intel_content_sources s ON s.source_id = o.source_id',
        '  JOIN LATERAL (',
        '    SELECT status, effective_at, expires_at, revoked_at, can_derive, can_display_title,',
        '           can_display_derived, can_retain_history, attribution_text',
        '      FROM intel_source_rights sr WHERE sr.source_id = o.source_id',
        '     ORDER BY version DESC LIMIT 1',
        '  ) r ON true',
        ' WHERE le.link_id = ANY($1::uuid[])',
        "   AND s.enabled = true AND r.status = 'APPROVED'",
        '   AND r.effective_at <= $2::timestamptz AND r.expires_at > $2::timestamptz',
        '   AND (r.revoked_at IS NULL OR r.revoked_at > $2::timestamptz)',
        '   AND r.can_derive = true AND r.can_display_title = true',
        '   AND r.can_display_derived = true AND r.can_retain_history = true',
        ' ORDER BY le.link_id, s.display_name, o.first_seen_at, o.observation_id',
      ].join('\n'),
      [linkIds, asOf],
    );

    const evidenceByLink = new Map<string, EvidenceRow[]>();
    for (const row of evidenceResult.rows) {
      const items = evidenceByLink.get(row.link_id) ?? [];
      items.push(row);
      evidenceByLink.set(row.link_id, items);
    }

    const itemByEvent = new Map<string, FundamentalAttributionItem>();
    for (const row of linkRows) {
      const evidenceRows = evidenceByLink.get(row.link_id) ?? [];
      if (evidenceRows.length === 0) continue;

      const evidence = evidenceRows.map((source) => ({
        observationId: source.observation_id,
        sourceId: source.source_id,
        sourceName: source.display_name,
        sourceClass: source.source_class,
        attribution: source.attribution_text,
        lineageType: source.lineage_type,
        rightsVersion: source.rights_version,
        publishedAt: iso(source.published_at),
        firstSeenAt: iso(source.first_seen_at)!,
        ingestedAt: iso(source.ingested_at)!,
        sourceUpdatedAt: iso(source.source_updated_at),
        timing: classifyAttributionTiming(
          {
            publishedAt: source.published_at,
            firstSeenAt: source.first_seen_at,
            ingestedAt: source.ingested_at,
            sourceUpdatedAt: source.source_updated_at,
            eventVersionRecordedAt: row.event_version_recorded_at,
            assetLinkRecordedAt: row.asset_link_recorded_at,
          },
          moveStartedAt,
        ),
      }));
      const timing = aggregateTiming(evidence.map((entry) => entry.timing));
      const classificationInput = {
        eventStatus: row.status,
        sourceConfidence: row.source_confidence,
        relationship: row.relationship,
        linkConfidence: row.confidence,
        timing,
        confidenceEvidenceReady: hasPreMoveConfidenceEvidence(row.source_confidence, evidence),
      };
      const tier = classifyTier(classificationInput);
      const link: FundamentalAttributionLink = {
        relationship: row.relationship,
        confidence: row.confidence,
        mechanism: row.mechanism,
        timing,
        tier,
        reasonCodes: tierReasonCodes(classificationInput),
        evidence,
      };

      const existing = itemByEvent.get(row.event_id);
      if (existing) {
        existing.links.push(link);
        if (tierOrder(tier) < tierOrder(existing.tier)) existing.tier = tier;
      } else {
        itemByEvent.set(row.event_id, {
          eventId: row.event_id,
          version: row.version,
          category: row.category,
          status: row.status,
          severity: row.severity,
          sourceConfidence: row.source_confidence,
          title: row.title,
          eventOccurredAt: iso(row.event_occurred_at),
          timePrecision: row.time_precision,
          eventVersionRecordedAt: iso(row.event_version_recorded_at)!,
          tier,
          links: [link],
        });
      }
    }

    const items = [...itemByEvent.values()].sort((a, b) => {
      const tierDifference = tierOrder(a.tier) - tierOrder(b.tier);
      if (tierDifference !== 0) return tierDifference;
      return Date.parse(b.eventVersionRecordedAt) - Date.parse(a.eventVersionRecordedAt);
    });

    return {
      label: 'FUNDAMENTAL / RIGHTS-CHECKED / RETROSPECTIVE-CONTEXT',
      disclaimer:
        'A pre-move event is a research candidate, not proof of causation or directional impact. ' +
        'Scanner-known status requires publication, observation, ingestion, event normalization and ' +
        'verified-asset linking to have completed before the move start. ' +
        'Results are retrospective context, ' +
        'not a calibrated forecast or trading instruction.',
      asset: {
        assetId: asset.asset_id,
        symbol: asset.symbol,
        name: asset.name,
        chainId: asset.chain_id,
      },
      moveStartedAt,
      causality: 'NOT_ESTABLISHED',
      directionalImpact: 'NOT_INFERRED',
      items,
    };
  });
}
