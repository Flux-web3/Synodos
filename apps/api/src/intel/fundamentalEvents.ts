import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withTransaction, type Db, type Queryable } from '../db/pool';

export const FUNDAMENTAL_EVENT_CATEGORIES = [
  'CEX_LISTING',
  'CEX_DELISTING',
  'CEX_RESTRICTION',
  'TOKEN_LAUNCH',
  'TOKEN_UNLOCK',
  'TOKEN_EMISSION',
  'TOKEN_BURN',
  'TOKEN_BUYBACK',
  'TREASURY_ACTIVITY',
  'PROTOCOL_LAUNCH',
  'PROTOCOL_UPGRADE',
  'INTEGRATION',
  'GOVERNANCE',
  'EXPLOIT',
  'OUTAGE',
  'REGULATORY',
  'MACRO',
  'INSTITUTIONAL_FLOW',
  'ONCHAIN_FLOW',
  'DERIVATIVES_POSITIONING',
  'GEOPOLITICAL',
  'NATURAL_HAZARD',
  'OTHER',
] as const;
export const EVENT_LIFECYCLE_STATES = [
  'SCHEDULED',
  'REPORTED_UNCONFIRMED',
  'CORROBORATED',
  'ESCALATED',
  'UPDATED',
  'RESOLVED',
  'RETRACTED',
  'SUPERSEDED',
] as const;
export const SOURCE_LINEAGE_TYPES = [
  'ORIGINATES',
  'SYNDICATED_COPY',
  'INDEPENDENT_CORROBORATION',
  'UPDATES',
  'CORRECTS',
  'RETRACTS',
] as const;

const HASH = /^[a-f0-9]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{1,79}$/u;
const ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{1,159}$/u;
const instant = z.string().min(20).max(40);
const nullableInstant = instant.nullable().optional();

export class FundamentalEventError extends Error {
  public readonly code: string;
  public constructor(code: string, message: string) {
    super(message);
    this.name = 'FundamentalEventError';
    this.code = code;
  }
}

function parseInstant(value: string, field: string): number {
  if (!/(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) {
    throw new FundamentalEventError(
      'INVALID_TIMESTAMP',
      field + ' must include an explicit timezone.',
    );
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed))
    throw new FundamentalEventError('INVALID_TIMESTAMP', field + ' must be valid ISO-8601.');
  return parsed;
}

export const sourceRightsPolicySchema = z
  .object({
    sourceId: z.string().regex(SOURCE_ID),
    version: z.number().int().positive(),
    status: z.enum(['APPROVED', 'SUSPENDED', 'REVOKED']),
    effectiveAt: instant,
    expiresAt: instant,
    revokedAt: nullableInstant,
    canIngest: z.boolean(),
    canStoreMetadata: z.boolean(),
    canStoreHeadline: z.boolean(),
    canStoreExcerpt: z.boolean(),
    canDerive: z.boolean(),
    canModelProcess: z.boolean(),
    canDisplayTitle: z.boolean(),
    canDisplayDerived: z.boolean(),
    canDisplayExcerpt: z.boolean(),
    canAlert: z.boolean(),
    canExport: z.boolean(),
    canRetainHistory: z.boolean(),
    canHistoricalReplay: z.boolean(),
    maxExcerptChars: z.number().int().min(0).max(4000),
  })
  .strict();
export type SourceRightsPolicy = z.infer<typeof sourceRightsPolicySchema>;

export const sourceObservationInputSchema = z
  .object({
    sourceId: z.string().regex(SOURCE_ID),
    sourceEventId: z.string().trim().min(1).max(240),
    canonicalUrl: z
      .string()
      .url()
      .max(2048)
      .refine((value) => value.startsWith('https://'))
      .nullable()
      .optional(),
    publisher: z.string().trim().min(1).max(160).nullable().optional(),
    headline: z.string().trim().min(1).max(500).nullable().optional(),
    excerpt: z.string().trim().min(1).max(4000).nullable().optional(),
    contentSha256: z.string().regex(HASH),
    language: z
      .string()
      .regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u)
      .nullable()
      .optional(),
    observedCategory: z.enum(FUNDAMENTAL_EVENT_CATEGORIES),
    publishedAt: nullableInstant,
    eventOccurredAt: nullableInstant,
    sourceUpdatedAt: nullableInstant,
    firstSeenAt: instant,
    dataClass: z.enum([
      'SYNTHETIC',
      'REPLAY',
      'LICENSED_EXTERNAL',
      'PUBLIC_EXTERNAL',
      'USER_SUBMITTED',
    ]),
  })
  .strict();
export type SourceObservationInput = z.infer<typeof sourceObservationInputSchema>;
export interface ValidatedSourceObservation extends SourceObservationInput {
  rightsVersion: number;
  ingestedAt: string;
}

export function assertRightsPolicyCurrent(
  rawPolicy: SourceRightsPolicy,
  at: Date,
  purpose:
    'INGEST' | 'DERIVE' | 'MODEL' | 'DISPLAY' | 'DISPLAY_DERIVED' | 'ALERT' | 'EXPORT' | 'HISTORY',
): SourceRightsPolicy {
  const policy = sourceRightsPolicySchema.parse(rawPolicy);
  const time = at.getTime();
  const effective = parseInstant(policy.effectiveAt, 'effectiveAt');
  const expires = parseInstant(policy.expiresAt, 'expiresAt');
  const revoked = policy.revokedAt ? parseInstant(policy.revokedAt, 'revokedAt') : null;
  if (
    !Number.isFinite(time) ||
    effective > time ||
    expires <= time ||
    (revoked !== null && revoked <= time)
  ) {
    throw new FundamentalEventError(
      'SOURCE_RIGHTS_OUT_OF_WINDOW',
      'The source grant is not effective at this time.',
    );
  }
  if (policy.status !== 'APPROVED') {
    throw new FundamentalEventError(
      'SOURCE_RIGHTS_NOT_APPROVED',
      'The source is suspended or revoked.',
    );
  }
  const allowed = {
    INGEST: policy.canIngest && policy.canStoreMetadata,
    DERIVE: policy.canDerive,
    MODEL: policy.canModelProcess,
    DISPLAY: policy.canDisplayTitle,
    DISPLAY_DERIVED: policy.canDisplayDerived,
    ALERT: policy.canAlert,
    EXPORT: policy.canExport,
    HISTORY: policy.canRetainHistory && policy.canHistoricalReplay,
  }[purpose];
  if (!allowed)
    throw new FundamentalEventError(
      'SOURCE_RIGHTS_BLOCKED',
      'The source grant does not permit ' + purpose.toLowerCase() + '.',
    );
  return policy;
}

export function validateSourceObservation(
  rawInput: unknown,
  rawPolicy: SourceRightsPolicy,
  ingestedAt: Date,
): ValidatedSourceObservation {
  const input = sourceObservationInputSchema.parse(rawInput);
  const policy = assertRightsPolicyCurrent(rawPolicy, ingestedAt, 'INGEST');
  if (!policy.canRetainHistory) {
    throw new FundamentalEventError(
      'SOURCE_HISTORY_RETENTION_BLOCKED',
      'The source grant does not permit retaining this observation.',
    );
  }
  if (input.dataClass === 'REPLAY') assertRightsPolicyCurrent(policy, ingestedAt, 'HISTORY');
  if (input.sourceId !== policy.sourceId)
    throw new FundamentalEventError(
      'SOURCE_ID_MISMATCH',
      'Observation and rights source IDs differ.',
    );
  if (input.canonicalUrl && !policy.canStoreMetadata)
    throw new FundamentalEventError(
      'SOURCE_METADATA_BLOCKED',
      'Source metadata storage is not permitted.',
    );
  if (input.publisher && !policy.canStoreMetadata)
    throw new FundamentalEventError(
      'SOURCE_METADATA_BLOCKED',
      'Publisher metadata storage is not permitted.',
    );
  if (input.headline && !policy.canStoreHeadline)
    throw new FundamentalEventError(
      'SOURCE_HEADLINE_BLOCKED',
      'Headline storage is not permitted.',
    );
  if (input.excerpt && (!policy.canStoreExcerpt || input.excerpt.length > policy.maxExcerptChars)) {
    throw new FundamentalEventError(
      'SOURCE_EXCERPT_BLOCKED',
      'Excerpt storage or its requested length is not permitted.',
    );
  }
  const firstSeen = parseInstant(input.firstSeenAt, 'firstSeenAt');
  const ingested = ingestedAt.getTime();
  if (!Number.isFinite(ingested) || firstSeen > ingested)
    throw new FundamentalEventError(
      'INVALID_TIMESTAMP_ORDER',
      'firstSeenAt must not follow ingestedAt.',
    );
  if (input.publishedAt && parseInstant(input.publishedAt, 'publishedAt') > firstSeen) {
    throw new FundamentalEventError(
      'INVALID_TIMESTAMP_ORDER',
      'publishedAt must not follow firstSeenAt.',
    );
  }
  if (input.sourceUpdatedAt && parseInstant(input.sourceUpdatedAt, 'sourceUpdatedAt') > ingested) {
    throw new FundamentalEventError(
      'INVALID_TIMESTAMP_ORDER',
      'sourceUpdatedAt must not follow ingestedAt.',
    );
  }
  if (input.eventOccurredAt) parseInstant(input.eventOccurredAt, 'eventOccurredAt');
  return {
    ...input,
    canonicalUrl: input.canonicalUrl ?? null,
    publisher: input.publisher ?? null,
    headline: input.headline ?? null,
    excerpt: input.excerpt ?? null,
    language: input.language ?? null,
    publishedAt: input.publishedAt ?? null,
    eventOccurredAt: input.eventOccurredAt ?? null,
    sourceUpdatedAt: input.sourceUpdatedAt ?? null,
    rightsVersion: policy.version,
    ingestedAt: ingestedAt.toISOString(),
  };
}

type RightsRow = Record<string, unknown>;
function mapRightsRow(row: RightsRow): SourceRightsPolicy {
  return {
    sourceId: String(row.sourceId),
    version: Number(row.version),
    status: String(row.status) as SourceRightsPolicy['status'],
    effectiveAt: new Date(row.effectiveAt as string | Date).toISOString(),
    expiresAt: new Date(row.expiresAt as string | Date).toISOString(),
    revokedAt: row.revokedAt ? new Date(row.revokedAt as string | Date).toISOString() : null,
    canIngest: Boolean(row.canIngest),
    canStoreMetadata: Boolean(row.canStoreMetadata),
    canStoreHeadline: Boolean(row.canStoreHeadline),
    canStoreExcerpt: Boolean(row.canStoreExcerpt),
    canDerive: Boolean(row.canDerive),
    canModelProcess: Boolean(row.canModelProcess),
    canDisplayTitle: Boolean(row.canDisplayTitle),
    canDisplayDerived: Boolean(row.canDisplayDerived),
    canDisplayExcerpt: Boolean(row.canDisplayExcerpt),
    canAlert: Boolean(row.canAlert),
    canExport: Boolean(row.canExport),
    canRetainHistory: Boolean(row.canRetainHistory),
    canHistoricalReplay: Boolean(row.canHistoricalReplay),
    maxExcerptChars: Number(row.maxExcerptChars),
  };
}

async function lockSourceRights(tx: Queryable, sourceIds: string[]): Promise<void> {
  for (const id of [...new Set(sourceIds)].sort()) {
    await tx.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('intel-source-rights:' || $1, 0))",
      [id],
    );
  }
}

async function assertSourceEnabled(tx: Queryable, sourceId: string): Promise<string> {
  const { rows } = await tx.query<{ enabled: boolean; source_class: string }>(
    'SELECT enabled, source_class FROM intel_content_sources WHERE source_id = $1',
    [sourceId],
  );
  if (rows[0]?.enabled !== true)
    throw new FundamentalEventError(
      'SOURCE_DISABLED',
      'This source is not enabled for ingestion or derivation.',
    );
  return rows[0].source_class;
}

// No row lock: the runtime role has no UPDATE on these append-only tables, which FOR SHARE needs. Every caller
// holds lockSourceRights(), and adding a rights version takes the same advisory lock in the database (0017).
const RIGHTS_SELECT = [
  'SELECT source_id AS "sourceId", version, status, effective_at AS "effectiveAt", expires_at AS "expiresAt",',
  '       revoked_at AS "revokedAt", can_ingest AS "canIngest", can_store_metadata AS "canStoreMetadata",',
  '       can_store_headline AS "canStoreHeadline", can_store_excerpt AS "canStoreExcerpt",',
  '       can_derive AS "canDerive", can_model_process AS "canModelProcess",',
  '       can_display_title AS "canDisplayTitle", can_display_derived AS "canDisplayDerived", can_display_excerpt AS "canDisplayExcerpt",',
  '       can_alert AS "canAlert", can_export AS "canExport", can_retain_history AS "canRetainHistory",',
  '       can_historical_replay AS "canHistoricalReplay", max_excerpt_chars AS "maxExcerptChars"',
  '  FROM intel_source_rights WHERE source_id = $1 ORDER BY version DESC LIMIT 1',
].join('\n');

async function currentSourceRights(tx: Queryable, sourceId: string): Promise<SourceRightsPolicy> {
  const { rows } = await tx.query<RightsRow>(RIGHTS_SELECT, [sourceId]);
  if (!rows[0])
    throw new FundamentalEventError('SOURCE_RIGHTS_MISSING', 'No source-rights grant exists.');
  return mapRightsRow(rows[0]);
}

export type FundamentalSourceAdapterMode =
  'SYNTHETIC_FIXTURE' | 'LICENSED_EXTERNAL' | 'PUBLIC_EXTERNAL';

const LICENSED_SOURCE_CLASSES = new Set([
  'OFFICIAL_PRIMARY',
  'LICENSED_NEWS',
  'AGGREGATOR',
  'ONCHAIN_PROVIDER',
  'MACRO_OFFICIAL',
  'HAZARD_OFFICIAL',
]);
const PUBLIC_SOURCE_CLASSES = new Set(['MACRO_OFFICIAL', 'HAZARD_OFFICIAL']);

function assertSourceDataClass(
  sourceClass: string,
  dataClass: SourceObservationInput['dataClass'],
): void {
  const allowed =
    (dataClass === 'SYNTHETIC' && sourceClass === 'SYNTHETIC_FIXTURE') ||
    (dataClass === 'LICENSED_EXTERNAL' && LICENSED_SOURCE_CLASSES.has(sourceClass)) ||
    (dataClass === 'PUBLIC_EXTERNAL' && PUBLIC_SOURCE_CLASSES.has(sourceClass)) ||
    (dataClass === 'REPLAY' &&
      (LICENSED_SOURCE_CLASSES.has(sourceClass) ||
        PUBLIC_SOURCE_CLASSES.has(sourceClass) ||
        sourceClass === 'SYNTHETIC_FIXTURE')) ||
    (dataClass === 'USER_SUBMITTED' && sourceClass === 'USER_SUBMITTED');
  if (!allowed) {
    throw new FundamentalEventError(
      'SOURCE_DATA_CLASS_MISMATCH',
      'The observation data class is not compatible with this source registry class.',
    );
  }
}

/** Check source activation and current ingestion rights before an adapter performs network or fixture I/O. */
export async function assertSourceAdapterEligible(
  db: Db,
  sourceId: string,
  mode: FundamentalSourceAdapterMode,
  at: Date,
): Promise<{ sourceClass: string; rightsVersion: number }> {
  return withTransaction(db, async (tx) => {
    await lockSourceRights(tx, [sourceId]);
    const sourceClass = await assertSourceEnabled(tx, sourceId);
    const rights = assertRightsPolicyCurrent(await currentSourceRights(tx, sourceId), at, 'INGEST');
    assertRightsPolicyCurrent(rights, at, 'DERIVE');
    if (!rights.canRetainHistory) {
      throw new FundamentalEventError(
        'SOURCE_HISTORY_RETENTION_BLOCKED',
        'This ingestion pipeline requires permission to retain an event history.',
      );
    }
    if (!rights.canStoreHeadline) {
      throw new FundamentalEventError(
        'SOURCE_HEADLINE_STORAGE_BLOCKED',
        'The source grant does not permit headline storage required by this adapter.',
      );
    }
    if (mode === 'SYNTHETIC_FIXTURE' && sourceClass !== 'SYNTHETIC_FIXTURE') {
      throw new FundamentalEventError(
        'SOURCE_CLASS_MISMATCH',
        'A fixture adapter may only read a SYNTHETIC_FIXTURE source.',
      );
    }
    if (mode === 'LICENSED_EXTERNAL' && !LICENSED_SOURCE_CLASSES.has(sourceClass)) {
      throw new FundamentalEventError(
        'SOURCE_CLASS_MISMATCH',
        'An external adapter requires an approved licensed source class.',
      );
    }
    if (mode === 'PUBLIC_EXTERNAL' && !PUBLIC_SOURCE_CLASSES.has(sourceClass)) {
      throw new FundamentalEventError(
        'SOURCE_CLASS_MISMATCH',
        'A public-data adapter requires an approved official public source class.',
      );
    }
    return { sourceClass, rightsVersion: rights.version };
  });
}

/** The write itself, in the transaction of the caller, so one entry of a feed is stored completely or not at all. */
export async function writeSourceObservation(
  tx: Queryable,
  rawInput: unknown,
  now: Date,
  fence?: (tx: Queryable) => Promise<void>,
): Promise<{ observationId: string; rightsVersion: number; duplicate: boolean }> {
  const preliminary = sourceObservationInputSchema.parse(rawInput);
  await lockSourceRights(tx, [preliminary.sourceId]);
  const sourceClass = await assertSourceEnabled(tx, preliminary.sourceId);
  const policy = await currentSourceRights(tx, preliminary.sourceId);
  assertSourceDataClass(sourceClass, preliminary.dataClass);
  const observation = validateSourceObservation(preliminary, policy, now);
  await fence?.(tx);
  const inserted = await tx.query<{ observation_id: string }>(
    [
      'INSERT INTO intel_source_observations (',
      ' observation_id, source_id, rights_version, source_event_id, canonical_url, publisher, headline, excerpt,',
      ' content_sha256, language, observed_category, published_at, event_occurred_at, source_updated_at,',
      ' first_seen_at, ingested_at, data_class',
      ') VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)',
      ' ON CONFLICT DO NOTHING RETURNING observation_id::text',
    ].join('\n'),
    [
      randomUUID(),
      observation.sourceId,
      observation.rightsVersion,
      observation.sourceEventId,
      observation.canonicalUrl,
      observation.publisher,
      observation.headline,
      observation.excerpt,
      observation.contentSha256,
      observation.language,
      observation.observedCategory,
      observation.publishedAt,
      observation.eventOccurredAt,
      observation.sourceUpdatedAt,
      observation.firstSeenAt,
      observation.ingestedAt,
      observation.dataClass,
    ],
  );
  if (inserted.rows[0])
    return {
      observationId: inserted.rows[0].observation_id,
      rightsVersion: observation.rightsVersion,
      duplicate: false,
    };
  const existing = await tx.query<{ observation_id: string }>(
    [
      'SELECT observation_id::text FROM intel_source_observations',
      ' WHERE source_id = $1 AND source_event_id = $2',
      " AND COALESCE(source_updated_at, '-infinity'::timestamptz) = COALESCE($3::timestamptz, '-infinity'::timestamptz)",
      ' AND content_sha256 = $4',
    ].join('\n'),
    [
      observation.sourceId,
      observation.sourceEventId,
      observation.sourceUpdatedAt,
      observation.contentSha256,
    ],
  );
  if (!existing.rows[0])
    throw new FundamentalEventError(
      'OBSERVATION_CONFLICT',
      'Observation conflicted but could not be read back.',
    );
  return {
    observationId: existing.rows[0].observation_id,
    rightsVersion: observation.rightsVersion,
    duplicate: true,
  };
}

export async function recordSourceObservation(
  db: Db,
  rawInput: unknown,
  now: Date = new Date(),
  fence?: (tx: Queryable) => Promise<void>,
): ReturnType<typeof writeSourceObservation> {
  return withTransaction(db, (tx) => writeSourceObservation(tx, rawInput, now, fence));
}

const structuredFactSchema = z
  .object({
    factType: z.string().trim().min(1).max(80),
    subject: z.string().trim().min(1).max(160),
    valueText: z.string().trim().min(1).max(1000),
    observationId: z.string().regex(UUID),
  })
  .strict();

const eventInputSchema = z
  .object({
    category: z.enum(FUNDAMENTAL_EVENT_CATEGORIES),
    status: z.enum(EVENT_LIFECYCLE_STATES),
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN']),
    title: z.string().trim().min(1).max(500),
    summary: z.string().trim().max(4000).nullable().optional(),
    eventOccurredAt: nullableInstant,
    timePrecision: z.enum(['EXACT', 'DATE', 'ESTIMATED', 'UNKNOWN']),
    facts: z.array(structuredFactSchema).max(100).default([]),
    geographies: z.array(z.string().trim().min(2).max(120)).max(50).default([]),
    sourceObservations: z
      .array(
        z
          .object({
            observationId: z.string().regex(UUID),
            lineageType: z.enum(SOURCE_LINEAGE_TYPES),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    assetIdsForFingerprint: z.array(z.string().regex(ASSET_ID)).max(100).default([]),
  })
  .strict();
export type CanonicalEventInput = z.input<typeof eventInputSchema>;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + stableJson(record[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'null';
}
function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function canonicalEventFingerprint(input: {
  category: string;
  title: string;
  eventOccurredAt?: string | null;
  assetIds: readonly string[];
}): string | null {
  const title = input.title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!title || (!input.eventOccurredAt && input.assetIds.length === 0)) return null;
  const eventDay = input.eventOccurredAt
    ? new Date(parseInstant(input.eventOccurredAt, 'eventOccurredAt')).toISOString().slice(0, 10)
    : null;
  const assetIds = [...new Set(input.assetIds)].sort();
  return sha256(
    stableJson({ version: 'event-key-v1', category: input.category, title, eventDay, assetIds }),
  );
}

type EventSourceRow = { observation_id: string; source_id: string; source_class: string };
type EventLineageInput = {
  observationId: string;
  lineageType: (typeof SOURCE_LINEAGE_TYPES)[number];
};

function confidenceFromLineage(
  observations: EventSourceRow[],
  lineage: EventLineageInput[],
): 'UNVERIFIED' | 'SINGLE_SOURCE' | 'INDEPENDENTLY_CORROBORATED' | 'PRIMARY_CONFIRMED' {
  const byObservation = new Map(observations.map((item) => [item.observation_id, item]));
  const independent = new Set<string>();
  let primaryOrigin = false;
  for (const item of lineage) {
    const source = byObservation.get(item.observationId);
    if (!source)
      throw new FundamentalEventError(
        'SOURCE_OBSERVATION_MISSING',
        'Source observation is not available.',
      );
    if (item.lineageType === 'ORIGINATES' || item.lineageType === 'INDEPENDENT_CORROBORATION')
      independent.add(source.source_id);
    if (
      ['OFFICIAL_PRIMARY', 'MACRO_OFFICIAL', 'HAZARD_OFFICIAL'].includes(source.source_class) &&
      item.lineageType === 'ORIGINATES'
    )
      primaryOrigin = true;
  }
  if (primaryOrigin) return 'PRIMARY_CONFIRMED';
  if (independent.size >= 2) return 'INDEPENDENTLY_CORROBORATED';
  if (independent.size === 1) return 'SINGLE_SOURCE';
  return 'UNVERIFIED';
}

export async function writeCanonicalEvent(
  tx: Queryable,
  rawInput: CanonicalEventInput,
  now: Date,
  fence?: (tx: Queryable) => Promise<void>,
): Promise<{
  eventId: string;
  version: number;
  duplicateVersion: boolean;
  canonicalKey: string;
  sourceConfidence: string;
}> {
  const input = eventInputSchema.parse(rawInput);
  const sourceObservationIds = [
    ...new Set(input.sourceObservations.map((item) => item.observationId)),
  ];
  if (sourceObservationIds.length !== input.sourceObservations.length) {
    throw new FundamentalEventError(
      'DUPLICATE_EVENT_OBSERVATION',
      'Each source observation can be linked only once per event version.',
    );
  }
  const canonicalKey = canonicalEventFingerprint({
    category: input.category,
    title: input.title,
    eventOccurredAt: input.eventOccurredAt ?? null,
    assetIds: input.assetIdsForFingerprint,
  });
  if (!canonicalKey)
    throw new FundamentalEventError(
      'INSUFFICIENT_CANONICAL_IDENTITY',
      'A canonical event needs an event date or resolved asset identity.',
    );
  const factObservationIds = new Set(input.facts.map((fact) => fact.observationId));
  if ([...factObservationIds].some((id) => !sourceObservationIds.includes(id))) {
    throw new FundamentalEventError(
      'FACT_WITHOUT_SOURCE',
      'Every extracted fact must reference an observation linked to this event.',
    );
  }

  const observed = await tx.query<EventSourceRow>(
    [
      'SELECT o.observation_id::text, o.source_id, s.source_class',
      '  FROM intel_source_observations o',
      '  JOIN intel_content_sources s ON s.source_id = o.source_id',
      ' WHERE o.observation_id = ANY ($1::uuid[]) ORDER BY o.source_id, o.observation_id',
    ].join('\n'),
    [sourceObservationIds],
  );
  if (observed.rows.length !== sourceObservationIds.length) {
    throw new FundamentalEventError(
      'SOURCE_OBSERVATION_MISSING',
      'One or more source observations do not exist.',
    );
  }
  await lockSourceRights(
    tx,
    observed.rows.map((item) => item.source_id),
  );
  for (const sourceId of [...new Set(observed.rows.map((item) => item.source_id))]) {
    await assertSourceEnabled(tx, sourceId);
    assertRightsPolicyCurrent(await currentSourceRights(tx, sourceId), now, 'DERIVE');
  }
  const sourceConfidence = confidenceFromLineage(observed.rows, input.sourceObservations);
  if (
    input.status === 'CORROBORATED' &&
    !['INDEPENDENTLY_CORROBORATED', 'PRIMARY_CONFIRMED'].includes(sourceConfidence)
  ) {
    throw new FundamentalEventError(
      'CORROBORATION_NOT_INDEPENDENT',
      'A corroborated event requires independent sources or an official primary origin.',
    );
  }
  for (const assetId of input.assetIdsForFingerprint) {
    const asset = await tx.query<{ identity_status: string }>(
      'SELECT identity_status FROM intel_assets WHERE asset_id = $1',
      [assetId],
    );
    if (asset.rows[0]?.identity_status !== 'VERIFIED') {
      throw new FundamentalEventError(
        'ASSET_IDENTITY_UNVERIFIED',
        'Fingerprint assets must have verified identities.',
      );
    }
  }

  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('intel-event:' || $1, 0))", [
    canonicalKey,
  ]);
  await fence?.(tx);
  const candidateId = randomUUID();
  await tx.query(
    "INSERT INTO intel_events (event_id, canonical_key, canonical_key_version) VALUES ($1, $2, 'event-key-v1') ON CONFLICT (canonical_key_version, canonical_key) DO NOTHING",
    [candidateId, canonicalKey],
  );
  // Writers of one event are serialised by the advisory lock above; a row lock would need UPDATE.
  const found = await tx.query<{ event_id: string }>(
    "SELECT event_id::text FROM intel_events WHERE canonical_key_version = 'event-key-v1' AND canonical_key = $1",
    [canonicalKey],
  );
  const eventId = found.rows[0]?.event_id;
  if (!eventId)
    throw new FundamentalEventError(
      'EVENT_WRITE_FAILED',
      'Canonical event identity could not be created.',
    );

  const versionContent = {
    category: input.category,
    status: input.status,
    severity: input.severity,
    sourceConfidence,
    title: input.title,
    summary: input.summary ?? null,
    eventOccurredAt: input.eventOccurredAt ?? null,
    timePrecision: input.timePrecision,
    facts: input.facts,
    geographies: input.geographies,
  };
  const contentHash = sha256(stableJson(versionContent));
  const prior = await tx.query<{ version: number; content_sha256: string }>(
    'SELECT version, content_sha256 FROM intel_event_versions WHERE event_id = $1 ORDER BY version DESC LIMIT 1',
    [eventId],
  );
  let version = Number(prior.rows[0]?.version ?? 0);
  let duplicateVersion = false;
  if (prior.rows[0]?.content_sha256 === contentHash) {
    duplicateVersion = true;
  } else {
    version += 1;
    await tx.query(
      [
        'INSERT INTO intel_event_versions (event_id, version, category, status, severity, source_confidence, title, summary,',
        ' event_occurred_at, time_precision, facts, geographies, content_sha256)',
        ' VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13)',
      ].join('\n'),
      [
        eventId,
        version,
        input.category,
        input.status,
        input.severity,
        sourceConfidence,
        input.title,
        input.summary ?? null,
        input.eventOccurredAt ?? null,
        input.timePrecision,
        JSON.stringify(input.facts),
        JSON.stringify(input.geographies),
        contentHash,
      ],
    );
  }
  for (const item of input.sourceObservations) {
    await tx.query(
      'INSERT INTO intel_event_observations (event_id, event_version, observation_id, lineage_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [eventId, version, item.observationId, item.lineageType],
    );
  }
  return { eventId, version, duplicateVersion, canonicalKey, sourceConfidence };
}

export async function recordCanonicalEvent(
  db: Db,
  rawInput: CanonicalEventInput,
  now: Date = new Date(),
  fence?: (tx: Queryable) => Promise<void>,
): ReturnType<typeof writeCanonicalEvent> {
  return withTransaction(db, (tx) => writeCanonicalEvent(tx, rawInput, now, fence));
}

const eventAssetLinkSchema = z
  .object({
    eventId: z.string().regex(UUID),
    eventVersion: z.number().int().positive(),
    assetId: z.string().regex(ASSET_ID),
    relationship: z.enum(['DIRECT', 'INDIRECT', 'SPECULATIVE']),
    mechanism: z.string().trim().min(12).max(1200),
    confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
    evidenceObservationIds: z.array(z.string().regex(UUID)).min(1).max(100),
  })
  .strict();

export async function writeEventAssetLink(
  tx: Queryable,
  rawInput: unknown,
  now: Date,
  fence?: (tx: Queryable) => Promise<void>,
): Promise<{ linkId: string; duplicate: boolean }> {
  const input = eventAssetLinkSchema.parse(rawInput);
  const evidenceIds = [...new Set(input.evidenceObservationIds)];
  if (evidenceIds.length !== input.evidenceObservationIds.length) {
    throw new FundamentalEventError(
      'DUPLICATE_LINK_EVIDENCE',
      'Evidence observations must be unique.',
    );
  }
  const asset = await tx.query<{ identity_status: string }>(
    'SELECT identity_status FROM intel_assets WHERE asset_id = $1',
    [input.assetId],
  );
  if (asset.rows[0]?.identity_status !== 'VERIFIED') {
    throw new FundamentalEventError(
      'ASSET_IDENTITY_UNVERIFIED',
      'An event cannot be linked to an ambiguous or unverified coin identity.',
    );
  }
  const observations = await tx.query<{ observation_id: string; source_id: string }>(
    [
      'SELECT o.observation_id::text, o.source_id FROM intel_source_observations o',
      ' JOIN intel_event_observations eo ON eo.observation_id = o.observation_id',
      ' WHERE eo.event_id = $1 AND eo.event_version = $2 AND o.observation_id = ANY ($3::uuid[])',
      ' ORDER BY o.source_id, o.observation_id',
    ].join('\n'),
    [input.eventId, input.eventVersion, evidenceIds],
  );
  if (observations.rows.length !== evidenceIds.length) {
    throw new FundamentalEventError(
      'EVENT_LINK_EVIDENCE_MISMATCH',
      'Every link evidence item must support this event version.',
    );
  }
  await lockSourceRights(
    tx,
    observations.rows.map((item) => item.source_id),
  );
  for (const sourceId of [...new Set(observations.rows.map((item) => item.source_id))]) {
    await assertSourceEnabled(tx, sourceId);
    assertRightsPolicyCurrent(await currentSourceRights(tx, sourceId), now, 'DERIVE');
  }
  await fence?.(tx);
  const fingerprint = sha256(
    stableJson({
      eventId: input.eventId,
      eventVersion: input.eventVersion,
      assetId: input.assetId,
      relationship: input.relationship,
      mechanism: input.mechanism,
      confidence: input.confidence,
      evidenceIds: [...evidenceIds].sort(),
    }),
  );
  const linkId = randomUUID();
  const inserted = await tx.query<{ link_id: string }>(
    'INSERT INTO intel_event_asset_links (link_id, link_fingerprint, event_id, event_version, asset_id, relationship, mechanism, confidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (link_fingerprint) DO NOTHING RETURNING link_id::text',
    [
      linkId,
      fingerprint,
      input.eventId,
      input.eventVersion,
      input.assetId,
      input.relationship,
      input.mechanism,
      input.confidence,
    ],
  );
  if (!inserted.rows[0]) {
    const existing = await tx.query<{ link_id: string }>(
      'SELECT link_id::text FROM intel_event_asset_links WHERE link_fingerprint = $1',
      [fingerprint],
    );
    if (!existing.rows[0])
      throw new FundamentalEventError(
        'EVENT_LINK_CONFLICT',
        'Could not read back the existing asset link.',
      );
    return { linkId: existing.rows[0].link_id, duplicate: true };
  }
  for (const observationId of evidenceIds) {
    await tx.query(
      'INSERT INTO intel_event_asset_link_evidence (link_id, observation_id) VALUES ($1,$2)',
      [linkId, observationId],
    );
  }
  return { linkId, duplicate: false };
}

export async function recordEventAssetLink(
  db: Db,
  rawInput: unknown,
  now: Date = new Date(),
  fence?: (tx: Queryable) => Promise<void>,
): ReturnType<typeof writeEventAssetLink> {
  return withTransaction(db, (tx) => writeEventAssetLink(tx, rawInput, now, fence));
}

export function classifyCatalystTiming(input: {
  publishedAt: string | null;
  firstSeenAt: string | null;
  moveStartedAt: string;
}): 'PRE_MOVE_EVIDENCE' | 'POST_MOVE_CONTEXT_ONLY' | 'UNKNOWN_TIMING' {
  if (!input.publishedAt || !input.firstSeenAt) return 'UNKNOWN_TIMING';
  const published = parseInstant(input.publishedAt, 'publishedAt');
  const firstSeen = parseInstant(input.firstSeenAt, 'firstSeenAt');
  const moveStarted = parseInstant(input.moveStartedAt, 'moveStartedAt');
  if (published > firstSeen)
    throw new FundamentalEventError(
      'INVALID_TIMESTAMP_ORDER',
      'publishedAt cannot be later than firstSeenAt.',
    );
  return published <= moveStarted && firstSeen <= moveStarted
    ? 'PRE_MOVE_EVIDENCE'
    : 'POST_MOVE_CONTEXT_ONLY';
}
