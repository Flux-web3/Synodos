import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, type Db } from '../src/db/pool';
import {
  FundamentalEventError, assertRightsPolicyCurrent, canonicalEventFingerprint, classifyCatalystTiming,
  recordCanonicalEvent, recordEventAssetLink, recordSourceObservation, validateSourceObservation,
  type CanonicalEventInput, type SourceRightsPolicy,
} from '../src/intel/fundamentalEvents';
import { createFundamentalEventHandlers, type FundamentalEventAdapter } from '../src/intel/eventIngestion';
import type { JobContext, JobRow } from '../src/intel/jobs';
import { makeApp, type TestContext } from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';

const NOW = new Date('2026-12-12T12:00:00.000Z');
const NOW_ISO = NOW.toISOString();

function policy(sourceId: string, overrides: Partial<SourceRightsPolicy> = {}): SourceRightsPolicy {
  return {
    sourceId, version: 1, status: 'APPROVED',
    effectiveAt: '2026-01-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z',
    revokedAt: null, canIngest: true, canStoreMetadata: true, canStoreHeadline: true,
    canStoreExcerpt: true, canDerive: true, canModelProcess: true, canDisplayTitle: true,
    canDisplayExcerpt: true, canAlert: true, canExport: true, canRetainHistory: true,
    canHistoricalReplay: true, maxExcerptChars: 4000, ...overrides,
  };
}

function observationInput(sourceId: string, overrides: Record<string, unknown> = {}) {
  return {
    sourceId, sourceEventId: 'notice-1', canonicalUrl: 'https://example.org/notice/1',
    publisher: 'Example Foundation', headline: 'Example protocol release',
    contentSha256: 'b'.repeat(64), language: 'en', observedCategory: 'PROTOCOL_UPGRADE',
    publishedAt: '2026-12-12T11:58:00.000Z', eventOccurredAt: null,
    sourceUpdatedAt: null, firstSeenAt: NOW_ISO, dataClass: 'SYNTHETIC',
    ...overrides,
  };
}

function fixtureJob(payload: Record<string, unknown>, id: string): JobRow {
  return {
    id, kind: 'INGEST_FUNDAMENTAL_EVENTS', payload, attempts: 1, max_attempts: 5,
    lease_token: '00000000-0000-4000-8000-000000000001',
    queue: 'fundamental:fixture', priority: 12,
    correlation_id: 'fundamental-fixture', defer_count: 0,
  };
}

describe('fundamental event contracts', () => {
  it('fails closed for suspended, expired and purpose-incomplete rights', () => {
    expect(() => assertRightsPolicyCurrent(policy('feed-a', { status: 'SUSPENDED' }), NOW, 'INGEST'))
      .toThrow(FundamentalEventError);
    expect(() => assertRightsPolicyCurrent(policy('feed-a', { expiresAt: '2026-12-12T11:59:59.000Z' }), NOW, 'INGEST'))
      .toThrowError(/not effective/);
    expect(() => assertRightsPolicyCurrent(policy('feed-a', { canModelProcess: false }), NOW, 'MODEL'))
      .toThrowError(/does not permit model/);
    expect(() => assertRightsPolicyCurrent(policy('feed-a', { canDisplayTitle: false }), NOW, 'DISPLAY'))
      .toThrowError(/does not permit display/);
  });

  it('rejects headline/excerpt storage without permission and rejects unzoned timestamps', () => {
    expect(() => validateSourceObservation(
      observationInput('feed-a'), policy('feed-a', { canStoreHeadline: false }), NOW,
    )).toThrowError(/Headline storage/);
    expect(() => validateSourceObservation(
      observationInput('feed-a', { firstSeenAt: '2026-12-12T12:00:00' }), policy('feed-a'), NOW,
    )).toThrowError(/explicit timezone/);
    expect(() => validateSourceObservation(
      { ...observationInput('feed-a'), rawArticleBody: 'must not be accepted' }, policy('feed-a'), NOW,
    )).toThrow();
    expect(() => validateSourceObservation(
      observationInput('feed-a', { dataClass: 'REPLAY' }),
      policy('feed-a', { canHistoricalReplay: false }), NOW,
    )).toThrowError(/does not permit history/);
  });

  it('builds deterministic canonical event keys and abstains without identity anchors', () => {
    const first = canonicalEventFingerprint({
      category: 'CEX_LISTING', title: '  Example   Token — Listing! ',
      eventOccurredAt: '2026-12-12T02:00:00.000Z', assetIds: ['asset-b', 'asset-a'],
    });
    const second = canonicalEventFingerprint({
      category: 'CEX_LISTING', title: 'example token listing',
      eventOccurredAt: '2026-12-12T22:00:00.000Z', assetIds: ['asset-a', 'asset-b'],
    });
    expect(first).toBe(second);
    expect(canonicalEventFingerprint({ category: 'OTHER', title: 'Unknown story', assetIds: [] })).toBeNull();
  });

  it('does not use post-move reporting as evidence for the initial impulse', () => {
    expect(classifyCatalystTiming({
      publishedAt: '2026-12-12T11:00:00.000Z', firstSeenAt: '2026-12-12T11:01:00.000Z',
      moveStartedAt: '2026-12-12T11:02:00.000Z',
    })).toBe('PRE_MOVE_EVIDENCE');
    expect(classifyCatalystTiming({
      publishedAt: '2026-12-12T11:05:00.000Z', firstSeenAt: '2026-12-12T11:06:00.000Z',
      moveStartedAt: '2026-12-12T11:02:00.000Z',
    })).toBe('POST_MOVE_CONTEXT_ONLY');
    expect(classifyCatalystTiming({
      publishedAt: null, firstSeenAt: null, moveStartedAt: '2026-12-12T11:02:00.000Z',
    })).toBe('UNKNOWN_TIMING');
  });
});

describe('fundamental event persistence (least-privilege runtime)', () => {
  let ctx: TestContext | undefined;
  let owner: Db | undefined;

  const runtimeUrl = isolatedUrl(TEST_DATABASE_URL, 'fundamental');
  const ownerUrl = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'fundamental');
  const runtimeDb = () => {
    if (!ctx) throw new Error('Test application is not ready.');
    return ctx.db;
  };
  const ownerDb = () => {
    if (!owner) throw new Error('Owner database is not ready.');
    return owner;
  };

  beforeAll(async () => {
    ctx = await makeApp({ env: { DATABASE_URL: runtimeUrl, DATABASE_MIGRATION_URL: ownerUrl } });
    owner = createPool(testConfig({ DATABASE_URL: ownerUrl, DATABASE_MIGRATION_URL: ownerUrl }));
  });

  afterAll(async () => {
    await owner?.end();
    await ctx?.close();
  });

  async function createSource(options: { sourceClass?: string; enabled?: boolean } = {}) {
    const sourceId = 'test-' + randomUUID();
    await ownerDb().query(
      'INSERT INTO intel_content_sources (source_id, display_name, source_class, homepage_url, enabled) VALUES ($1,$2,$3,$4,$5)',
      [sourceId, 'Test source', options.sourceClass ?? 'SYNTHETIC_FIXTURE', 'https://example.org', options.enabled ?? true],
    );
    await ownerDb().query(
      [
        'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, revoked_at, can_ingest, can_store_metadata,',
        ' can_store_headline, can_store_excerpt, can_derive, can_model_process, can_display_title, can_display_excerpt,',
        ' can_alert, can_export, can_retain_history, can_historical_replay, attribution_text, max_excerpt_chars, terms_reference, terms_evidence_sha256)',
        ' VALUES ($1,1,$2,$3,$4,NULL,true,true,true,true,true,true,true,true,true,true,true,true,$5,4000,$6,$7)',
      ].join('\n'),
      [sourceId, 'APPROVED', '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z',
        'Example test attribution', 'https://example.org/terms', 'a'.repeat(64)],
    );
    return sourceId;
  }

  async function createAsset(identityStatus: 'VERIFIED' | 'AMBIGUOUS' = 'VERIFIED') {
    const assetId = 'asset-' + randomUUID();
    const contract = '0x' + randomUUID().replaceAll('-', '');
    await ownerDb().query(
      'INSERT INTO intel_assets (asset_id, symbol, name, chain_id, contract_address, identity_status, identity_evidence) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [assetId, 'EXM', 'Example Coin', 'test-chain', contract, identityStatus,
        identityStatus === 'VERIFIED' ? 'Test fixture with controlled chain and contract identity.' : 'Ticker collision remains unresolved.'],
    );
    return assetId;
  }

  it('stores source observations idempotently and preserves the four distinct timestamps', async () => {
    const sourceId = await createSource();
    const input = observationInput(sourceId);
    const first = await recordSourceObservation(runtimeDb(), input, NOW);
    const second = await recordSourceObservation(runtimeDb(), input, NOW);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.observationId).toBe(first.observationId);
    const { rows } = await runtimeDb().query(
      'SELECT published_at, first_seen_at, ingested_at FROM intel_source_observations WHERE observation_id = $1',
      [first.observationId],
    );
    expect(new Date(rows[0]!.published_at).toISOString()).toBe('2026-12-12T11:58:00.000Z');
    expect(new Date(rows[0]!.first_seen_at).toISOString()).toBe(NOW_ISO);
    expect(new Date(rows[0]!.ingested_at).toISOString()).toBe(NOW_ISO);
  });

  it('refuses ingestion from a disabled source even when its rights record is approved', async () => {
    const sourceId = await createSource({ enabled: false });
    await expect(recordSourceObservation(runtimeDb(), observationInput(sourceId), NOW))
      .rejects.toMatchObject({ code: 'SOURCE_DISABLED' });
  });

  it('keeps source registry and rights administration outside the runtime role', async () => {
    const sourceId = await createSource();
    await expect(runtimeDb().query(
      'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, terms_reference, terms_evidence_sha256) VALUES ($1,2,$2,$3,$4,$5,$6)',
      [sourceId, 'SUSPENDED', NOW_ISO, '2027-01-01T00:00:00Z', 'owner-only', 'c'.repeat(64)],
    )).rejects.toMatchObject({ code: '42501' });
  });

  it('creates immutable event versions, derives primary confirmation and links only verified assets', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const assetId = await createAsset('VERIFIED');
    const stored = await recordSourceObservation(runtimeDb(), observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' }), NOW);
    const event: CanonicalEventInput = {
      category: 'PROTOCOL_UPGRADE',
      status: 'CORROBORATED',
      severity: 'HIGH',
      title: 'Example chain mainnet upgrade',
      summary: 'The official team announced a scheduled mainnet upgrade.',
      eventOccurredAt: '2026-12-13T00:00:00.000Z',
      timePrecision: 'EXACT',
      facts: [{ factType: 'UPGRADE_TIME', subject: 'Example chain', valueText: '2026-12-13T00:00:00Z', observationId: stored.observationId }],
      geographies: [],
      sourceObservations: [{ observationId: stored.observationId, lineageType: 'ORIGINATES' }],
      assetIdsForFingerprint: [assetId],
    };
    const first = await recordCanonicalEvent(runtimeDb(), event, NOW);
    const second = await recordCanonicalEvent(runtimeDb(), event, NOW);
    expect(first.sourceConfidence).toBe('PRIMARY_CONFIRMED');
    expect(first.version).toBe(1);
    expect(second.duplicateVersion).toBe(true);
    expect(second.eventId).toBe(first.eventId);

    const updated = await recordCanonicalEvent(runtimeDb(), { ...event, status: 'UPDATED', summary: 'Official upgrade date reconfirmed.' }, NOW);
    expect(updated.version).toBe(2);

    const link = {
      eventId: first.eventId, eventVersion: 2, assetId, relationship: 'DIRECT',
      mechanism: 'The upgrade changes the chain runtime used by this asset.',
      confidence: 'HIGH', evidenceObservationIds: [stored.observationId],
    };
    const link1 = await recordEventAssetLink(runtimeDb(), link, NOW);
    const link2 = await recordEventAssetLink(runtimeDb(), link, NOW);
    expect(link1.duplicate).toBe(false);
    expect(link2.duplicate).toBe(true);
    expect(link2.linkId).toBe(link1.linkId);
  });

  it('rechecks the current grant at derivation time after an observation was collected', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const stored = await recordSourceObservation(runtimeDb(), observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' }), NOW);
    await ownerDb().query(
      [
        'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, revoked_at,',
        ' can_ingest, can_store_metadata, can_store_headline, can_store_excerpt, can_derive, can_model_process,',
        ' can_display_title, can_display_excerpt, can_alert, can_export, can_retain_history, can_historical_replay,',
        ' attribution_text, max_excerpt_chars, terms_reference, terms_evidence_sha256)',
        ' VALUES ($1,2,$2,$3,$4,NULL,true,true,true,true,true,true,true,true,true,true,true,true,$5,4000,$6,$7)',
      ].join('\n'),
      [sourceId, 'SUSPENDED', '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z',
        'Suspended by owner test', 'https://example.org/terms', 'd'.repeat(64)],
    );
    await expect(recordCanonicalEvent(runtimeDb(), {
      category: 'PROTOCOL_UPGRADE', status: 'REPORTED_UNCONFIRMED', severity: 'MEDIUM',
      title: 'A possible protocol upgrade', eventOccurredAt: '2026-12-13T00:00:00Z',
      timePrecision: 'EXACT', facts: [],
      sourceObservations: [{ observationId: stored.observationId, lineageType: 'ORIGINATES' }],
      assetIdsForFingerprint: [],
    }, NOW)).rejects.toMatchObject({ code: 'SOURCE_RIGHTS_NOT_APPROVED' });
  });

  it('ingests fixture events through bounded, paginated, idempotent jobs', async () => {
    const sourceId = await createSource({ sourceClass: 'SYNTHETIC_FIXTURE' });
    const makeEnvelope = (suffix: string, eventDate: string) => ({
      observation: observationInput(sourceId, {
        sourceEventId: 'fixture-' + suffix,
        headline: 'Synthetic fixture event ' + suffix,
        contentSha256: suffix === 'one' ? '1'.repeat(64) : '2'.repeat(64),
        eventOccurredAt: eventDate,
      }),
      event: {
        category: 'CEX_LISTING',
        status: 'REPORTED_UNCONFIRMED',
        severity: 'MEDIUM',
        title: 'Fixture exchange listing ' + suffix,
        summary: 'A controlled synthetic fixture for event pipeline validation.',
        eventOccurredAt: eventDate,
        timePrecision: 'EXACT',
        facts: [{ factType: 'LISTING_STATUS', subject: 'EXM', valueText: 'ANNOUNCED' }],
        geographies: [],
        assetIdsForFingerprint: [],
      },
    });
    let calls = 0;
    const adapter: FundamentalEventAdapter = {
      sourceId,
      mode: 'SYNTHETIC_FIXTURE',
      async fetchBatch({ cursor }) {
        calls += 1;
        return cursor === null
          ? { items: [makeEnvelope('one', '2026-12-14T00:00:00.000Z')], nextCursor: 'page-two' }
          : { items: [makeEnvelope('two', '2026-12-15T00:00:00.000Z')], nextCursor: null };
      },
    };
    const handler = createFundamentalEventHandlers(runtimeDb(), [adapter]).INGEST_FUNDAMENTAL_EVENTS!;
    const firstJob = fixtureJob({ sourceId, cursor: null, batchSize: 5 }, '1001');
    let fencedWrites = 0;
    const firstCtx: JobContext = {
      job: firstJob, workerId: 'fixture-test', now: () => NOW, signal: new AbortController().signal,
      fence: async () => { fencedWrites += 1; }, complete: async () => undefined,
    };
    await handler(firstJob, firstCtx);

    const { rows: queued } = await runtimeDb().query(
      "SELECT payload FROM jobs WHERE kind = 'INGEST_FUNDAMENTAL_EVENTS' AND status = 'QUEUED' AND payload->>'sourceId' = $1",
      [sourceId],
    );
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload.cursor).toBe('page-two');

    const secondJob = fixtureJob(queued[0]!.payload, '1002');
    const secondCtx: JobContext = {
      job: secondJob, workerId: 'fixture-test', now: () => NOW, signal: new AbortController().signal,
      fence: async () => undefined, complete: async () => undefined,
    };
    await handler(secondJob, secondCtx);
    expect(calls).toBe(2);
    expect(fencedWrites).toBeGreaterThanOrEqual(2);
    expect(await count(runtimeDb(), 'SELECT COUNT(*) AS n FROM intel_events')).toBe(2);
    expect(await count(runtimeDb(), 'SELECT COUNT(*) AS n FROM intel_source_observations')).toBe(2);

    // Replaying the first page is idempotent: no duplicate observation or event version is added.
    await handler(firstJob, firstCtx);
    expect(await count(runtimeDb(), 'SELECT COUNT(*) AS n FROM intel_events')).toBe(2);
    expect(await count(runtimeDb(), 'SELECT COUNT(*) AS n FROM intel_source_observations')).toBe(2);
  });

  it('does not invoke a fixture adapter for a source in the wrong registry class', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    let fetched = false;
    const adapter: FundamentalEventAdapter = {
      sourceId, mode: 'SYNTHETIC_FIXTURE',
      async fetchBatch() { fetched = true; return { items: [], nextCursor: null }; },
    };
    const handler = createFundamentalEventHandlers(runtimeDb(), [adapter]).INGEST_FUNDAMENTAL_EVENTS!;
    const job = fixtureJob({ sourceId, cursor: null, batchSize: 5 }, '1003');
    const ctx: JobContext = {
      job, workerId: 'fixture-test', now: () => NOW, signal: new AbortController().signal,
      fence: async () => undefined, complete: async () => undefined,
    };
    await expect(handler(job, ctx)).rejects.toMatchObject({ code: 'SOURCE_CLASS_MISMATCH' });
    expect(fetched).toBe(false);
  });

  it('blocks event-to-asset links for ambiguous identities', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const assetId = await createAsset('VERIFIED');
    const ambiguousId = await createAsset('AMBIGUOUS');
    const stored = await recordSourceObservation(runtimeDb(), observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' }), NOW);
    const event = await recordCanonicalEvent(runtimeDb(), {
      category: 'TOKEN_UNLOCK', status: 'REPORTED_UNCONFIRMED', severity: 'MEDIUM',
      title: 'Example token unlock schedule', eventOccurredAt: '2026-12-20T00:00:00Z',
      timePrecision: 'EXACT', facts: [],
      sourceObservations: [{ observationId: stored.observationId, lineageType: 'ORIGINATES' }],
      assetIdsForFingerprint: [assetId],
    }, NOW);
    await expect(recordEventAssetLink(runtimeDb(), {
      eventId: event.eventId, eventVersion: event.version, assetId: ambiguousId,
      relationship: 'SPECULATIVE', mechanism: 'Only a ticker appears in the article and its identity is ambiguous.',
      confidence: 'LOW', evidenceObservationIds: [stored.observationId],
    }, NOW)).rejects.toMatchObject({ code: 'ASSET_IDENTITY_UNVERIFIED' });
  });
});
