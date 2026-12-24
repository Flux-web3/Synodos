import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, type Db } from '../src/db/pool';
import {
  FundamentalEventError,
  assertRightsPolicyCurrent,
  canonicalEventFingerprint,
  classifyCatalystTiming,
  recordCanonicalEvent,
  recordEventAssetLink,
  recordSourceObservation,
  validateSourceObservation,
  type CanonicalEventInput,
  type SourceRightsPolicy,
} from '../src/intel/fundamentalEvents';
import {
  createFundamentalEventHandlers,
  enqueueFundamentalSource,
  type FundamentalEventAdapter,
} from '../src/intel/eventIngestion';
import { resolveAssetAlias } from '../src/intel/assetRegistry';
import {
  classifyAttributionTiming,
  hasPreMoveConfidenceEvidence,
  type AttributionEvidenceTimestamps,
} from '../src/intel/fundamentalAttribution';
import type { JobContext, JobRow } from '../src/intel/jobs';
import {
  createPublicOfficialFundamentalAdapters,
  parseBlsCalendarEvents,
  parseFederalReserveMonetaryRss,
  parseUsgsSignificantEarthquakes,
  PUBLIC_OFFICIAL_FEEDS,
} from '../src/intel/publicOfficialAdapters';
import { count, makeApp, registeredClient, type TestContext } from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';

const NOW = new Date('2026-12-12T12:00:00.000Z');
const NOW_ISO = NOW.toISOString();

function policy(sourceId: string, overrides: Partial<SourceRightsPolicy> = {}): SourceRightsPolicy {
  return {
    sourceId,
    version: 1,
    status: 'APPROVED',
    effectiveAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z',
    revokedAt: null,
    canIngest: true,
    canStoreMetadata: true,
    canStoreHeadline: true,
    canStoreExcerpt: true,
    canDerive: true,
    canModelProcess: true,
    canDisplayTitle: true,
    canDisplayDerived: true,
    canDisplayExcerpt: true,
    canAlert: true,
    canExport: true,
    canRetainHistory: true,
    canHistoricalReplay: true,
    maxExcerptChars: 4000,
    ...overrides,
  };
}

function observationInput(sourceId: string, overrides: Record<string, unknown> = {}) {
  return {
    sourceId,
    sourceEventId: 'notice-1',
    canonicalUrl: 'https://example.org/notice/1',
    publisher: 'Example Foundation',
    headline: 'Example protocol release',
    contentSha256: 'b'.repeat(64),
    language: 'en',
    observedCategory: 'PROTOCOL_UPGRADE',
    publishedAt: '2026-12-12T11:58:00.000Z',
    eventOccurredAt: null,
    sourceUpdatedAt: null,
    firstSeenAt: NOW_ISO,
    dataClass: 'SYNTHETIC',
    ...overrides,
  };
}

function fixtureJob(payload: Record<string, unknown>, id: string): JobRow {
  return {
    id,
    kind: 'INGEST_FUNDAMENTAL_EVENTS',
    payload,
    attempts: 1,
    max_attempts: 5,
    lease_token: '00000000-0000-4000-8000-000000000001',
    queue: 'fundamental:fixture',
    priority: 12,
    correlation_id: 'fundamental-fixture',
    defer_count: 0,
  };
}

describe('fundamental event contracts', () => {
  it('fails closed for suspended, expired and purpose-incomplete rights', () => {
    expect(() =>
      assertRightsPolicyCurrent(policy('feed-a', { status: 'SUSPENDED' }), NOW, 'INGEST'),
    ).toThrow(FundamentalEventError);
    expect(() =>
      assertRightsPolicyCurrent(
        policy('feed-a', { expiresAt: '2026-12-12T11:59:59.000Z' }),
        NOW,
        'INGEST',
      ),
    ).toThrowError(/not effective/);
    expect(() =>
      assertRightsPolicyCurrent(policy('feed-a', { canModelProcess: false }), NOW, 'MODEL'),
    ).toThrowError(/does not permit model/);
    expect(() =>
      assertRightsPolicyCurrent(policy('feed-a', { canDisplayTitle: false }), NOW, 'DISPLAY'),
    ).toThrowError(/does not permit display/);
    expect(() =>
      assertRightsPolicyCurrent(
        policy('feed-a', { canDisplayDerived: false }),
        NOW,
        'DISPLAY_DERIVED',
      ),
    ).toThrowError(/does not permit display_derived/);
  });

  it('rejects headline/excerpt storage without permission and rejects unzoned timestamps', () => {
    expect(() =>
      validateSourceObservation(
        observationInput('feed-a'),
        policy('feed-a', { canStoreHeadline: false }),
        NOW,
      ),
    ).toThrowError(/Headline storage/);
    expect(() =>
      validateSourceObservation(
        observationInput('feed-a', { firstSeenAt: '2026-12-12T12:00:00' }),
        policy('feed-a'),
        NOW,
      ),
    ).toThrowError(/firstSeenAt/);
    expect(() =>
      validateSourceObservation(
        { ...observationInput('feed-a'), rawArticleBody: 'must not be accepted' },
        policy('feed-a'),
        NOW,
      ),
    ).toThrow();
    expect(() =>
      validateSourceObservation(
        observationInput('feed-a', { dataClass: 'REPLAY' }),
        policy('feed-a', { canHistoricalReplay: false }),
        NOW,
      ),
    ).toThrowError(/does not permit history/);
    expect(() =>
      validateSourceObservation(
        observationInput('feed-a'),
        policy('feed-a', { canRetainHistory: false }),
        NOW,
      ),
    ).toThrowError(/does not permit retaining/);
  });

  it('builds deterministic canonical event keys and abstains without identity anchors', () => {
    const first = canonicalEventFingerprint({
      category: 'CEX_LISTING',
      title: '  Example   Token — Listing! ',
      eventOccurredAt: '2026-12-12T02:00:00.000Z',
      assetIds: ['asset-b', 'asset-a'],
    });
    const second = canonicalEventFingerprint({
      category: 'CEX_LISTING',
      title: 'example token listing',
      eventOccurredAt: '2026-12-12T22:00:00.000Z',
      assetIds: ['asset-a', 'asset-b'],
    });
    expect(first).toBe(second);
    expect(
      canonicalEventFingerprint({ category: 'OTHER', title: 'Unknown story', assetIds: [] }),
    ).toBeNull();
  });

  it('does not use post-move reporting as evidence for the initial impulse', () => {
    expect(
      classifyCatalystTiming({
        publishedAt: '2026-12-12T11:00:00.000Z',
        firstSeenAt: '2026-12-12T11:01:00.000Z',
        moveStartedAt: '2026-12-12T11:02:00.000Z',
      }),
    ).toBe('PRE_MOVE_EVIDENCE');
    expect(
      classifyCatalystTiming({
        publishedAt: '2026-12-12T11:05:00.000Z',
        firstSeenAt: '2026-12-12T11:06:00.000Z',
        moveStartedAt: '2026-12-12T11:02:00.000Z',
      }),
    ).toBe('POST_MOVE_CONTEXT_ONLY');
    expect(
      classifyCatalystTiming({
        publishedAt: null,
        firstSeenAt: null,
        moveStartedAt: '2026-12-12T11:02:00.000Z',
      }),
    ).toBe('UNKNOWN_TIMING');
  });
});

describe('point-in-time fundamental attribution timing', () => {
  const base: AttributionEvidenceTimestamps = {
    publishedAt: '2026-12-12T11:00:00.000Z',
    firstSeenAt: '2026-12-12T11:01:00.000Z',
    ingestedAt: '2026-12-12T11:02:00.000Z',
    sourceUpdatedAt: null,
    eventVersionRecordedAt: '2026-12-12T11:03:00.000Z',
    assetLinkRecordedAt: '2026-12-12T11:04:00.000Z',
  };

  it('requires the full scanner pipeline to be ready before the move', () => {
    expect(classifyAttributionTiming(base, '2026-12-12T11:05:00.000Z')).toBe(
      'SCANNER_KNOWN_BEFORE_MOVE',
    );
    expect(
      classifyAttributionTiming(
        {
          ...base,
          assetLinkRecordedAt: '2026-12-12T11:06:00.000Z',
        },
        '2026-12-12T11:05:00.000Z',
      ),
    ).toBe('PUBLISHED_PRE_MOVE_NOT_READY');
    expect(
      classifyAttributionTiming(
        {
          ...base,
          sourceUpdatedAt: '2026-12-12T11:06:00.000Z',
        },
        '2026-12-12T11:05:00.000Z',
      ),
    ).toBe('PUBLISHED_PRE_MOVE_NOT_READY');
    expect(
      classifyAttributionTiming(
        {
          ...base,
          publishedAt: '2026-12-12T11:06:00.000Z',
        },
        '2026-12-12T11:05:00.000Z',
      ),
    ).toBe('PUBLISHED_AFTER_MOVE');
    expect(
      classifyAttributionTiming(
        {
          ...base,
          publishedAt: null,
        },
        '2026-12-12T11:05:00.000Z',
      ),
    ).toBe('PUBLICATION_TIME_UNKNOWN');
  });

  it('requires qualifying primary or independent source evidence itself to be scanner-known before the move', () => {
    expect(
      hasPreMoveConfidenceEvidence('PRIMARY_CONFIRMED', [
        {
          sourceId: 'official',
          sourceClass: 'OFFICIAL_PRIMARY',
          lineageType: 'ORIGINATES',
          timing: 'SCANNER_KNOWN_BEFORE_MOVE',
        },
      ]),
    ).toBe(true);
    expect(
      hasPreMoveConfidenceEvidence('PRIMARY_CONFIRMED', [
        {
          sourceId: 'wire',
          sourceClass: 'LICENSED_NEWS',
          lineageType: 'SYNDICATED_COPY',
          timing: 'SCANNER_KNOWN_BEFORE_MOVE',
        },
        {
          sourceId: 'official',
          sourceClass: 'OFFICIAL_PRIMARY',
          lineageType: 'ORIGINATES',
          timing: 'PUBLISHED_PRE_MOVE_NOT_READY',
        },
      ]),
    ).toBe(false);
    expect(
      hasPreMoveConfidenceEvidence('INDEPENDENTLY_CORROBORATED', [
        {
          sourceId: 'a',
          sourceClass: 'LICENSED_NEWS',
          lineageType: 'ORIGINATES',
          timing: 'SCANNER_KNOWN_BEFORE_MOVE',
        },
        {
          sourceId: 'b',
          sourceClass: 'LICENSED_NEWS',
          lineageType: 'INDEPENDENT_CORROBORATION',
          timing: 'SCANNER_KNOWN_BEFORE_MOVE',
        },
      ]),
    ).toBe(true);
    expect(
      hasPreMoveConfidenceEvidence('INDEPENDENTLY_CORROBORATED', [
        {
          sourceId: 'a',
          sourceClass: 'LICENSED_NEWS',
          lineageType: 'ORIGINATES',
          timing: 'SCANNER_KNOWN_BEFORE_MOVE',
        },
        {
          sourceId: 'a',
          sourceClass: 'LICENSED_NEWS',
          lineageType: 'INDEPENDENT_CORROBORATION',
          timing: 'SCANNER_KNOWN_BEFORE_MOVE',
        },
      ]),
    ).toBe(false);
  });
});

describe('public official adapter parsing (offline fixtures only)', () => {
  it('parses BLS calendar dates in Eastern time and emits scheduled macro facts only', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:cpi-2027-02',
      'DTSTAMP:20261201T160000Z',
      'DTSTART;TZID=America/New_York:20270210T083000',
      'SUMMARY:Consumer Price Index',
      'URL:https://www.bls.gov/news.release/cpi.htm',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const [item] = parseBlsCalendarEvents(ics, NOW) as Array<{
      observation: Record<string, unknown>;
      event: Record<string, unknown>;
    }>;
    expect(item!.observation.sourceId).toBe('bls-release-calendar');
    expect(item!.observation.dataClass).toBe('PUBLIC_EXTERNAL');
    expect(item!.observation.publishedAt).toBeNull();
    expect(item!.observation.eventOccurredAt).toBe('2027-02-10T13:30:00.000Z');
    expect(item!.event.status).toBe('SCHEDULED');
    expect(item!.event.severity).toBe('UNKNOWN');
    expect(item!.event.assetIdsForFingerprint).toEqual([]);
  });

  it('parses only the Federal Reserve RSS title, URL and publication timestamp', () => {
    const rss = `<?xml version="1.0"?><rss><channel><item>
      <title><![CDATA[Federal Reserve issues FOMC statement]]></title>
      <link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm</link>
      <guid>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm</guid>
      <pubDate>Wed, 09 Dec 2026 19:00:00 GMT</pubDate>
      <description>Do not store this summary text.</description>
    </item></channel></rss>`;
    const [item] = parseFederalReserveMonetaryRss(rss, NOW) as Array<{
      observation: Record<string, unknown>;
      event: Record<string, unknown>;
    }>;
    expect(item!.observation.headline).toBe('Federal Reserve issues FOMC statement');
    expect(item!.observation.publishedAt).toBe('2026-12-09T19:00:00.000Z');
    expect(item!.observation.eventOccurredAt).toBe(item!.observation.publishedAt);
    expect(item!.observation.excerpt).toBeUndefined();
    expect(item!.observation.sourceId).toBe('fed-board-monetary-policy');
  });

  it('parses USGS origin/update times and measurements without inferring a coin impact', () => {
    const body = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'us7000abcd',
          properties: {
            mag: 6.2,
            place: '12 km NW of Example City',
            time: 1790000000000,
            updated: 1790000600000,
            url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd',
            title: 'M 6.2 - 12 km NW of Example City',
            alert: 'orange',
            status: 'reviewed',
            tsunami: 0,
            sig: 590,
            felt: 22,
          },
          geometry: { type: 'Point', coordinates: [12.5, 34.6, 10.2] },
        },
      ],
    });
    const [item] = parseUsgsSignificantEarthquakes(body, NOW) as Array<{
      observation: Record<string, unknown>;
      event: Record<string, unknown>;
    }>;
    expect(item!.observation.publishedAt).toBeNull();
    expect(item!.observation.eventOccurredAt).toBe(new Date(1790000000000).toISOString());
    expect(item!.observation.sourceUpdatedAt).toBe(new Date(1790000600000).toISOString());
    expect(item!.event.category).toBe('NATURAL_HAZARD');
    expect(item!.event.assetLinks).toBeUndefined();
    expect(item!.event.severity).toBe('UNKNOWN');
  });

  it('constructs official source adapters without fetching', () => {
    let calls = 0;
    const adapters = createPublicOfficialFundamentalAdapters({
      fetchImpl: async () => {
        calls += 1;
        throw new Error('unexpected fetch');
      },
    });
    expect(adapters.map((adapter) => adapter.sourceId).sort()).toEqual([
      'bls-release-calendar',
      'fed-board-monetary-policy',
      'usgs-significant-earthquakes',
    ]);
    expect(PUBLIC_OFFICIAL_FEEDS.usgsSignificantEarthquakes).toContain('geojson');
    expect(calls).toBe(0);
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
    ctx = await makeApp({
      env: { DATABASE_URL: runtimeUrl, DATABASE_MIGRATION_URL: ownerUrl },
      now: () => new Date(Date.now() + 120_000),
    });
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
      [
        sourceId,
        'Test source',
        options.sourceClass ?? 'SYNTHETIC_FIXTURE',
        'https://example.org',
        options.enabled ?? true,
      ],
    );
    await ownerDb().query(
      [
        'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, revoked_at, can_ingest, can_store_metadata,',
        ' can_store_headline, can_store_excerpt, can_derive, can_model_process, can_display_title, can_display_derived, can_display_excerpt,',
        ' can_alert, can_export, can_retain_history, can_historical_replay, attribution_text, max_excerpt_chars, terms_reference, terms_evidence_sha256)',
        ' VALUES ($1,1,$2,$3,$4,NULL,true,true,true,true,true,true,true,true,true,true,true,true,true,$5,4000,$6,$7)',
      ].join('\n'),
      [
        sourceId,
        'APPROVED',
        '2026-01-01T00:00:00Z',
        '2027-01-01T00:00:00Z',
        'Example test attribution',
        'https://example.org/terms',
        'a'.repeat(64),
      ],
    );
    return sourceId;
  }

  async function createAsset(identityStatus: 'VERIFIED' | 'AMBIGUOUS' = 'VERIFIED') {
    const assetId = 'asset-' + randomUUID();
    const contract = '0x' + randomUUID().replaceAll('-', '');
    await ownerDb().query(
      'INSERT INTO intel_assets (asset_id, symbol, name, chain_id, contract_address, identity_status, identity_evidence) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        assetId,
        'EXM',
        'Example Coin',
        'test-chain',
        contract,
        identityStatus,
        identityStatus === 'VERIFIED'
          ? 'Test fixture with controlled chain and contract identity.'
          : 'Ticker collision remains unresolved.',
      ],
    );
    return assetId;
  }

  it('resolves a unique verified alias and abstains on ticker collisions', async () => {
    const first = await createAsset('VERIFIED');
    const second = await createAsset('VERIFIED');
    await ownerDb().query(
      'INSERT INTO intel_asset_aliases (alias_id, asset_id, alias, alias_type, valid_from) VALUES ($1,$2,$3,$4,$5),($6,$7,$3,$4,$5)',
      [randomUUID(), first, 'EXM-COLLISION', 'TICKER', NOW.toISOString(), randomUUID(), second],
    );
    const collided = await resolveAssetAlias(
      runtimeDb(),
      { alias: 'EXM-COLLISION', aliasType: 'TICKER' },
      NOW,
    );
    expect(collided.status).toBe('AMBIGUOUS');
    expect(collided.candidates).toHaveLength(2);

    const unique = await ownerDb().query(
      'INSERT INTO intel_asset_aliases (alias_id, asset_id, alias, alias_type, valid_from) VALUES ($1,$2,$3,$4,$5) RETURNING alias_id',
      [randomUUID(), first, 'EXM-UNIQUE', 'TICKER', NOW.toISOString()],
    );
    const resolved = await resolveAssetAlias(
      runtimeDb(),
      { alias: 'EXM-UNIQUE', aliasType: 'TICKER' },
      NOW,
    );
    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.candidates[0]!.assetId).toBe(first);

    await ownerDb().query(
      'INSERT INTO intel_asset_alias_retirements (alias_id, retired_at, reason, evidence_url) VALUES ($1,$2,$3,$4)',
      [
        unique.rows[0]!.alias_id,
        NOW.toISOString(),
        'Superseded alias evidence',
        'https://example.org/retirement',
      ],
    );
    const retired = await resolveAssetAlias(
      runtimeDb(),
      { alias: 'EXM-UNIQUE', aliasType: 'TICKER' },
      NOW,
    );
    expect(retired.status).toBe('NOT_FOUND');
  });

  it('does not resolve aliases pointing to ambiguous canonical identities', async () => {
    const ambiguous = await createAsset('AMBIGUOUS');
    await ownerDb().query(
      'INSERT INTO intel_asset_aliases (alias_id, asset_id, alias, alias_type, valid_from) VALUES ($1,$2,$3,$4,$5)',
      [randomUUID(), ambiguous, 'EXM-UNCERTAIN', 'TICKER', NOW.toISOString()],
    );
    const result = await resolveAssetAlias(
      runtimeDb(),
      { alias: 'EXM-UNCERTAIN', aliasType: 'TICKER' },
      NOW,
    );
    expect(result.status).toBe('AMBIGUOUS');
  });

  it('lists only verified coin identities and supports alias search', async () => {
    const verified = await createAsset('VERIFIED');
    const ambiguous = await createAsset('AMBIGUOUS');
    await ownerDb().query(
      'INSERT INTO intel_asset_aliases (alias_id, asset_id, alias, alias_type, valid_from) VALUES ($1,$2,$3,$4,$5),($6,$7,$3,$4,$5)',
      [
        randomUUID(),
        verified,
        'FILTER-ME',
        'EXCHANGE_SYMBOL',
        NOW.toISOString(),
        randomUUID(),
        ambiguous,
      ],
    );
    const { client } = await registeredClient(ctx!.app);
    const response = await client.get('/fundamental/assets?q=FILTER-ME');
    expect(response.statusCode).toBe(200);
    expect(response.json().items.map((asset: { assetId: string }) => asset.assetId)).toEqual([
      verified,
    ]);
    expect(response.json().items[0].identityEvidence).toBeUndefined();
  });

  it('serves rights-approved event titles with attribution but withholds summaries and raw facts', async () => {
    const sourceId = await createSource({ sourceClass: 'MACRO_OFFICIAL' });
    const observation = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, {
        dataClass: 'PUBLIC_EXTERNAL',
        sourceEventId: 'bls-cpi-2027-02',
        eventOccurredAt: '2027-02-10T13:30:00.000Z',
      }),
      NOW,
    );
    const saved = await recordCanonicalEvent(
      runtimeDb(),
      {
        category: 'MACRO',
        status: 'SCHEDULED',
        severity: 'UNKNOWN',
        title: 'Consumer Price Index release scheduled',
        summary: 'This derived summary must not be exposed by the read API.',
        eventOccurredAt: '2027-02-10T13:30:00.000Z',
        timePrecision: 'EXACT',
        facts: [
          {
            factType: 'SCHEDULED_RELEASE',
            subject: 'BLS',
            valueText: 'Private fixture fact',
            observationId: observation.observationId,
          },
        ],
        geographies: ['United States'],
        sourceObservations: [
          { observationId: observation.observationId, lineageType: 'ORIGINATES' },
        ],
        assetIdsForFingerprint: [],
      },
      NOW,
    );
    const { client } = await registeredClient(ctx!.app);
    const response = await client.get('/fundamental/events');
    expect(response.statusCode).toBe(200);
    const item = response
      .json()
      .items.find((entry: { eventId: string }) => entry.eventId === saved.eventId);
    expect(item.title).toBe('Consumer Price Index release scheduled');
    expect(item.sources[0].name).toBe('Test source');
    expect(item.sources[0].attribution).toBe('Example test attribution');
    expect(item.summary).toBeUndefined();
    expect(item.facts).toBeUndefined();
  });

  it('returns a strict potential-catalyst candidate only when the complete evidence chain predates the move', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const assetId = await createAsset('VERIFIED');
    const observation = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, {
        dataClass: 'LICENSED_EXTERNAL',
        sourceEventId: 'official-listing-candidate',
        headline: 'Example Coin listing announcement',
      }),
      NOW,
    );
    const saved = await recordCanonicalEvent(
      runtimeDb(),
      {
        category: 'CEX_LISTING',
        status: 'CORROBORATED',
        severity: 'HIGH',
        title: 'Example Coin exchange listing announced',
        eventOccurredAt: '2026-12-12T12:30:00.000Z',
        timePrecision: 'EXACT',
        facts: [],
        geographies: [],
        sourceObservations: [
          { observationId: observation.observationId, lineageType: 'ORIGINATES' },
        ],
        assetIdsForFingerprint: [assetId],
      },
      NOW,
    );
    await recordEventAssetLink(
      runtimeDb(),
      {
        eventId: saved.eventId,
        eventVersion: saved.version,
        assetId,
        relationship: 'DIRECT',
        mechanism: 'The official listing announcement explicitly identifies this verified asset.',
        confidence: 'HIGH',
        evidenceObservationIds: [observation.observationId],
      },
      NOW,
    );

    const { client } = await registeredClient(ctx!.app);
    const params = new URLSearchParams({
      assetId,
      moveStartedAt: new Date(Date.now() + 60_000).toISOString(),
      limit: '25',
    });
    const response = await client.get('/fundamental/attribution?' + params.toString());
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.causality).toBe('NOT_ESTABLISHED');
    expect(body.directionalImpact).toBe('NOT_INFERRED');
    const item = body.items.find((entry: { eventId: string }) => entry.eventId === saved.eventId);
    expect(item.tier).toBe('POTENTIAL_CATALYST');
    expect(item.links[0].timing).toBe('SCANNER_KNOWN_BEFORE_MOVE');
    expect(item.links[0].evidence[0].sourceName).toBe('Test source');
    expect(item.facts).toBeUndefined();
    expect(item.summary).toBeUndefined();
  });

  it('does not treat pre-move publication as scanner knowledge when normalization/linking completed later', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const assetId = await createAsset('VERIFIED');
    const observation = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, {
        dataClass: 'LICENSED_EXTERNAL',
        sourceEventId: 'late-processed-listing',
        publishedAt: '2026-12-12T11:30:00.000Z',
        firstSeenAt: '2026-12-12T12:00:00.000Z',
      }),
      NOW,
    );
    const moveStartedAt = new Date(Date.now() - 60_000).toISOString();
    const saved = await recordCanonicalEvent(
      runtimeDb(),
      {
        category: 'CEX_LISTING',
        status: 'CORROBORATED',
        severity: 'HIGH',
        title: 'Late processed listing announcement',
        eventOccurredAt: '2026-12-12T12:30:00.000Z',
        timePrecision: 'EXACT',
        facts: [],
        geographies: [],
        sourceObservations: [
          { observationId: observation.observationId, lineageType: 'ORIGINATES' },
        ],
        assetIdsForFingerprint: [assetId],
      },
      NOW,
    );
    await recordEventAssetLink(
      runtimeDb(),
      {
        eventId: saved.eventId,
        eventVersion: saved.version,
        assetId,
        relationship: 'DIRECT',
        mechanism: 'The official announcement explicitly identifies this verified asset.',
        confidence: 'HIGH',
        evidenceObservationIds: [observation.observationId],
      },
      NOW,
    );

    const { client } = await registeredClient(ctx!.app);
    const params = new URLSearchParams({ assetId, moveStartedAt, limit: '25' });
    const response = await client.get('/fundamental/attribution?' + params.toString());
    expect(response.statusCode).toBe(200);
    const item = response
      .json()
      .items.find((entry: { eventId: string }) => entry.eventId === saved.eventId);
    expect(item.tier).toBe('PUBLISHED_PRE_MOVE_NOT_READY');
    expect(item.links[0].timing).toBe('PUBLISHED_PRE_MOVE_NOT_READY');
  });

  it('withholds attribution for an unknown, ambiguous or unverified coin identity', async () => {
    const ambiguous = await createAsset('AMBIGUOUS');
    const { client } = await registeredClient(ctx!.app);
    const params = new URLSearchParams({
      assetId: ambiguous,
      moveStartedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const response = await client.get('/fundamental/attribution?' + params.toString());
    expect(response.statusCode).toBe(404);
  });

  it('rejects future move-start times because this endpoint is retrospective context only', async () => {
    const assetId = await createAsset('VERIFIED');
    const { client } = await registeredClient(ctx!.app);
    const params = new URLSearchParams({
      assetId,
      moveStartedAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    });
    const response = await client.get('/fundamental/attribution?' + params.toString());
    expect(response.statusCode).toBe(400);
  });

  it('withholds attribution when current rights are suspended after the evidence was recorded', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const assetId = await createAsset('VERIFIED');
    const observation = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, {
        dataClass: 'LICENSED_EXTERNAL',
        sourceEventId: 'rights-revoked-after-capture',
      }),
      NOW,
    );
    const saved = await recordCanonicalEvent(
      runtimeDb(),
      {
        category: 'CEX_LISTING',
        status: 'CORROBORATED',
        severity: 'HIGH',
        title: 'Listing announcement before rights suspension',
        eventOccurredAt: '2026-12-12T12:30:00.000Z',
        timePrecision: 'EXACT',
        facts: [],
        geographies: [],
        sourceObservations: [
          { observationId: observation.observationId, lineageType: 'ORIGINATES' },
        ],
        assetIdsForFingerprint: [assetId],
      },
      NOW,
    );
    await recordEventAssetLink(
      runtimeDb(),
      {
        eventId: saved.eventId,
        eventVersion: saved.version,
        assetId,
        relationship: 'DIRECT',
        mechanism: 'The official announcement explicitly identifies this verified asset.',
        confidence: 'HIGH',
        evidenceObservationIds: [observation.observationId],
      },
      NOW,
    );
    await ownerDb().query(
      'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, revoked_at, can_ingest, can_store_metadata, can_store_headline, can_store_excerpt, can_derive, can_model_process, can_display_title, can_display_derived, can_display_excerpt, can_alert, can_export, can_retain_history, can_historical_replay, attribution_text, max_excerpt_chars, terms_reference, terms_evidence_sha256) VALUES ($1,2,$2,$3,$4,NULL,true,true,true,true,true,true,true,true,true,true,true,true,true,$5,4000,$6,$7)',
      [
        sourceId,
        'SUSPENDED',
        '2026-01-01T00:00:00Z',
        '2027-01-01T00:00:00Z',
        'Suspended attribution',
        'https://example.org/terms',
        'e'.repeat(64),
      ],
    );

    const { client } = await registeredClient(ctx!.app);
    const params = new URLSearchParams({
      assetId,
      moveStartedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const response = await client.get('/fundamental/attribution?' + params.toString());
    expect(response.statusCode).toBe(200);
    expect(
      response.json().items.some((entry: { eventId: string }) => entry.eventId === saved.eventId),
    ).toBe(false);
  });

  it('withholds event-to-asset context unless the current grant allows derived display', async () => {
    const sourceId = await createSource({ sourceClass: 'MACRO_OFFICIAL' });
    const observation = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, { dataClass: 'PUBLIC_EXTERNAL' }),
      NOW,
    );
    const saved = await recordCanonicalEvent(
      runtimeDb(),
      {
        category: 'MACRO',
        status: 'CORROBORATED',
        severity: 'UNKNOWN',
        title: 'Official macro event',
        eventOccurredAt: '2026-12-12T12:00:00.000Z',
        timePrecision: 'EXACT',
        facts: [],
        geographies: [],
        sourceObservations: [
          { observationId: observation.observationId, lineageType: 'ORIGINATES' },
        ],
        assetIdsForFingerprint: [],
      },
      NOW,
    );
    await ownerDb().query(
      'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, revoked_at, can_ingest, can_store_metadata, can_store_headline, can_store_excerpt, can_derive, can_model_process, can_display_title, can_display_derived, can_display_excerpt, can_alert, can_export, can_retain_history, can_historical_replay, attribution_text, max_excerpt_chars, terms_reference, terms_evidence_sha256) VALUES ($1,2,$2,$3,$4,NULL,true,true,true,true,true,true,true,false,true,true,true,true,true,$5,4000,$6,$7)',
      [
        sourceId,
        'APPROVED',
        '2026-01-01T00:00:00Z',
        '2027-01-01T00:00:00Z',
        'No derived display permission',
        'https://example.org/terms',
        'd'.repeat(64),
      ],
    );
    const { client } = await registeredClient(ctx!.app);
    const response = await client.get('/fundamental/events');
    expect(response.statusCode).toBe(200);
    expect(
      response.json().items.some((entry: { eventId: string }) => entry.eventId === saved.eventId),
    ).toBe(false);
  });

  it('withholds events when current source rights are suspended', async () => {
    const sourceId = await createSource({ sourceClass: 'MACRO_OFFICIAL' });
    const observation = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, { dataClass: 'PUBLIC_EXTERNAL' }),
      NOW,
    );
    const saved = await recordCanonicalEvent(
      runtimeDb(),
      {
        category: 'MACRO',
        status: 'CORROBORATED',
        severity: 'UNKNOWN',
        title: 'Federal Reserve statement',
        eventOccurredAt: '2026-12-12T12:00:00.000Z',
        timePrecision: 'EXACT',
        facts: [],
        geographies: [],
        sourceObservations: [
          { observationId: observation.observationId, lineageType: 'ORIGINATES' },
        ],
        assetIdsForFingerprint: [],
      },
      NOW,
    );
    await ownerDb().query(
      'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, revoked_at, can_ingest, can_store_metadata, can_store_headline, can_store_excerpt, can_derive, can_model_process, can_display_title, can_display_derived, can_display_excerpt, can_alert, can_export, can_retain_history, can_historical_replay, attribution_text, max_excerpt_chars, terms_reference, terms_evidence_sha256) VALUES ($1,2,$2,$3,$4,NULL,true,true,true,true,true,true,true,true,false,true,true,true,true,$5,4000,$6,$7)',
      [
        sourceId,
        'SUSPENDED',
        '2026-01-01T00:00:00Z',
        '2027-01-01T00:00:00Z',
        'Suspended attribution',
        'https://example.org/terms',
        'c'.repeat(64),
      ],
    );
    const { client } = await registeredClient(ctx!.app);
    const response = await client.get('/fundamental/events');
    expect(response.statusCode).toBe(200);
    expect(
      response.json().items.some((entry: { eventId: string }) => entry.eventId === saved.eventId),
    ).toBe(false);
  });

  it('accepts public external observations only for an official public source class', async () => {
    const sourceId = await createSource({ sourceClass: 'MACRO_OFFICIAL' });
    const stored = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, { dataClass: 'PUBLIC_EXTERNAL' }),
      NOW,
    );
    expect(stored.duplicate).toBe(false);
  });

  it('does not fetch a public source while its seeded descriptor remains disabled', async () => {
    let fetched = false;
    const adapter = createPublicOfficialFundamentalAdapters({
      fetchImpl: async () => {
        fetched = true;
        throw new Error('feed must not be requested');
      },
    }).find((candidate) => candidate.sourceId === 'bls-release-calendar')!;
    const handler = createFundamentalEventHandlers(runtimeDb(), [
      adapter,
    ]).INGEST_FUNDAMENTAL_EVENTS!;
    const job = fixtureJob(
      { sourceId: 'bls-release-calendar', cursor: null, batchSize: 5, scanId: 'blocked' },
      '2001',
    );
    const ctx: JobContext = {
      job,
      workerId: 'fixture-test',
      now: () => NOW,
      signal: new AbortController().signal,
      fence: async () => undefined,
      complete: async () => undefined,
    };
    await expect(handler(job, ctx)).rejects.toMatchObject({ code: 'SOURCE_DISABLED' });
    expect(fetched).toBe(false);
  });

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
    await expect(
      recordSourceObservation(runtimeDb(), observationInput(sourceId), NOW),
    ).rejects.toMatchObject({ code: 'SOURCE_DISABLED' });
  });

  it('keeps source registry and rights administration outside the runtime role', async () => {
    const sourceId = await createSource();
    await expect(
      runtimeDb().query(
        'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, terms_reference, terms_evidence_sha256) VALUES ($1,2,$2,$3,$4,$5,$6)',
        [sourceId, 'SUSPENDED', NOW_ISO, '2027-01-01T00:00:00Z', 'owner-only', 'c'.repeat(64)],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('creates immutable event versions, derives primary confirmation and links only verified assets', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const assetId = await createAsset('VERIFIED');
    const stored = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' }),
      NOW,
    );
    const event: CanonicalEventInput = {
      category: 'PROTOCOL_UPGRADE',
      status: 'CORROBORATED',
      severity: 'HIGH',
      title: 'Example chain mainnet upgrade',
      summary: 'The official team announced a scheduled mainnet upgrade.',
      eventOccurredAt: '2026-12-13T00:00:00.000Z',
      timePrecision: 'EXACT',
      facts: [
        {
          factType: 'UPGRADE_TIME',
          subject: 'Example chain',
          valueText: '2026-12-13T00:00:00Z',
          observationId: stored.observationId,
        },
      ],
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

    const updated = await recordCanonicalEvent(
      runtimeDb(),
      { ...event, status: 'UPDATED', summary: 'Official upgrade date reconfirmed.' },
      NOW,
    );
    expect(updated.version).toBe(2);

    const link = {
      eventId: first.eventId,
      eventVersion: 2,
      assetId,
      relationship: 'DIRECT',
      mechanism: 'The upgrade changes the chain runtime used by this asset.',
      confidence: 'HIGH',
      evidenceObservationIds: [stored.observationId],
    };
    const link1 = await recordEventAssetLink(runtimeDb(), link, NOW);
    const link2 = await recordEventAssetLink(runtimeDb(), link, NOW);
    expect(link1.duplicate).toBe(false);
    expect(link2.duplicate).toBe(true);
    expect(link2.linkId).toBe(link1.linkId);
  });

  it('rechecks the current grant at derivation time after an observation was collected', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const stored = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' }),
      NOW,
    );
    await ownerDb().query(
      [
        'INSERT INTO intel_source_rights (source_id, version, status, effective_at, expires_at, revoked_at,',
        ' can_ingest, can_store_metadata, can_store_headline, can_store_excerpt, can_derive, can_model_process,',
        ' can_display_title, can_display_excerpt, can_alert, can_export, can_retain_history, can_historical_replay,',
        ' attribution_text, max_excerpt_chars, terms_reference, terms_evidence_sha256)',
        ' VALUES ($1,2,$2,$3,$4,NULL,true,true,true,true,true,true,true,true,true,true,true,true,$5,4000,$6,$7)',
      ].join('\n'),
      [
        sourceId,
        'SUSPENDED',
        '2026-01-01T00:00:00Z',
        '2027-01-01T00:00:00Z',
        'Suspended by owner test',
        'https://example.org/terms',
        'd'.repeat(64),
      ],
    );
    await expect(
      recordCanonicalEvent(
        runtimeDb(),
        {
          category: 'PROTOCOL_UPGRADE',
          status: 'REPORTED_UNCONFIRMED',
          severity: 'MEDIUM',
          title: 'A possible protocol upgrade',
          eventOccurredAt: '2026-12-13T00:00:00Z',
          timePrecision: 'EXACT',
          facts: [],
          sourceObservations: [{ observationId: stored.observationId, lineageType: 'ORIGINATES' }],
          assetIdsForFingerprint: [],
        },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_RIGHTS_NOT_APPROVED' });
  });

  /** Waits until a session of this database is blocked by the given one. */
  async function untilWaitingFor(pid: number) {
    for (let i = 0; i < 200; i += 1) {
      const n = await count(
        ownerDb(),
        'SELECT COUNT(*) AS n FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))',
        [pid],
      );
      if (n > 0) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('nothing waits');
  }
  const revoke = (q: { query: Db['query'] }, sourceId: string) =>
    q.query(
      `INSERT INTO intel_source_rights SELECT (jsonb_populate_record(r, '{"version":2,"status":"SUSPENDED"}')).*
         FROM intel_source_rights r WHERE source_id = $1 AND version = 1`,
      [sourceId],
    );
  const plainEvent = (observationId: string, title: string): CanonicalEventInput => ({
    category: 'PROTOCOL_UPGRADE',
    status: 'REPORTED_UNCONFIRMED',
    severity: 'MEDIUM',
    title,
    eventOccurredAt: '2026-12-13T00:00:00Z',
    timePrecision: 'EXACT',
    facts: [],
    geographies: [],
    sourceObservations: [{ observationId, lineageType: 'ORIGINATES' }],
    assetIdsForFingerprint: [],
  });

  it.each(['observation', 'event'])(
    'a right withdrawn while an %s is being written stops that write',
    async (kind) => {
      const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
      const input = observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' });
      const { observationId } = await recordSourceObservation(runtimeDb(), input, NOW);
      const c = await ownerDb().connect();
      try {
        await c.query('BEGIN');
        const { rows } = await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await revoke(c, sourceId); // not committed yet
        const write =
          kind === 'event'
            ? recordCanonicalEvent(
                runtimeDb(),
                plainEvent(observationId, 'Withdrawn ' + sourceId),
                NOW,
              )
            : recordSourceObservation(runtimeDb(), { ...input, sourceEventId: 'notice-2' }, NOW);
        const outcome = write.then(
          () => 'written',
          (e: { code?: string }) => e.code,
        );
        await Promise.race([untilWaitingFor(rows[0]!.pid), outcome]);
        await c.query('COMMIT');
        expect(await outcome).toBe('SOURCE_RIGHTS_NOT_APPROVED');
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
      const n = (table: string) =>
        count(
          ownerDb(),
          `SELECT COUNT(*) AS n FROM ${table} WHERE observation_id IN
             (SELECT observation_id FROM intel_source_observations WHERE source_id = $1)`,
          [sourceId],
        );
      expect([await n('intel_source_observations'), await n('intel_event_observations')]).toEqual([
        1, 0,
      ]);
    },
  );

  it('the same event reported by several sources at once is one event, and one new version', async () => {
    // A source of its own for every writer: writers of one source already wait for its rights.
    const observations = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
        const input = observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' });
        return (await recordSourceObservation(runtimeDb(), input, NOW)).observationId;
      }),
    );
    const title = 'Reported at once ' + randomUUID();
    // First as a new event, then as a new version of an event that exists: only the lock orders the second.
    for (const [version, summary] of ['Reported.', 'Confirmed.'].entries()) {
      const all = await Promise.all(
        observations.map((id) =>
          recordCanonicalEvent(runtimeDb(), { ...plainEvent(id, title), summary }, NOW),
        ),
      );
      expect(new Set(all.map((x) => x.eventId)).size).toBe(1);
      expect(all.filter((x) => !x.duplicateVersion)).toHaveLength(1);
      expect(all.map((x) => x.version)).toEqual(Array(6).fill(version + 1));
    }
  });

  it('deduplicates within one scan but allows a later scan', async () => {
    const sourceId = await createSource({ sourceClass: 'SYNTHETIC_FIXTURE' });
    expect(await enqueueFundamentalSource(runtimeDb(), sourceId, NOW, { scanId: 'scan-a' })).toBe(
      true,
    );
    expect(await enqueueFundamentalSource(runtimeDb(), sourceId, NOW, { scanId: 'scan-a' })).toBe(
      false,
    );
    expect(await enqueueFundamentalSource(runtimeDb(), sourceId, NOW, { scanId: 'scan-b' })).toBe(
      true,
    );
    expect(
      await count(
        runtimeDb(),
        "SELECT COUNT(*) AS n FROM jobs WHERE kind = 'INGEST_FUNDAMENTAL_EVENTS' AND payload->>'sourceId' = $1",
        [sourceId],
      ),
    ).toBe(2);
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
      pollIntervalMs: 60_000,
      async fetchBatch({ cursor }) {
        calls += 1;
        return cursor === null
          ? { items: [makeEnvelope('one', '2026-12-14T00:00:00.000Z')], nextCursor: 'page-two' }
          : { items: [makeEnvelope('two', '2026-12-15T00:00:00.000Z')], nextCursor: null };
      },
    };
    const handler = createFundamentalEventHandlers(runtimeDb(), [
      adapter,
    ]).INGEST_FUNDAMENTAL_EVENTS!;
    const firstJob = fixtureJob(
      { sourceId, cursor: null, batchSize: 5, scanId: 'scan-fixture' },
      '1001',
    );
    // Only what this source produced: the database is shared with the other tests of this file.
    const stored = () =>
      Promise.all(
        [
          'SELECT COUNT(*) AS n FROM intel_source_observations WHERE source_id = $1',
          `SELECT COUNT(DISTINCT l.event_id) AS n FROM intel_event_observations l
             JOIN intel_source_observations o USING (observation_id) WHERE o.source_id = $1`,
          `SELECT COUNT(DISTINCT (l.event_id, l.event_version)) AS n FROM intel_event_observations l
             JOIN intel_source_observations o USING (observation_id) WHERE o.source_id = $1`,
        ].map((q) => count(runtimeDb(), q, [sourceId])),
      );
    let fencedWrites = 0;
    const firstCtx: JobContext = {
      job: firstJob,
      workerId: 'fixture-test',
      now: () => NOW,
      signal: new AbortController().signal,
      fence: async () => {
        fencedWrites += 1;
      },
      complete: async () => undefined,
    };
    await handler(firstJob, firstCtx);

    const { rows: queued } = await runtimeDb().query(
      "SELECT payload FROM jobs WHERE kind = 'INGEST_FUNDAMENTAL_EVENTS' AND status = 'QUEUED' AND payload->>'sourceId' = $1",
      [sourceId],
    );
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload.cursor).toBe('page-two');
    expect(queued[0]!.payload.scanId).toBe('scan-fixture');

    const secondJob = fixtureJob(queued[0]!.payload, '1002');
    const secondCtx: JobContext = {
      job: secondJob,
      workerId: 'fixture-test',
      now: () => NOW,
      signal: new AbortController().signal,
      fence: async () => undefined,
      complete: async () => undefined,
    };
    await handler(secondJob, secondCtx);
    expect(calls).toBe(2);
    expect(fencedWrites).toBeGreaterThanOrEqual(2);
    const { rows: scheduled } = await runtimeDb().query(
      "SELECT payload, run_after FROM jobs WHERE kind = 'INGEST_FUNDAMENTAL_EVENTS' AND status = 'QUEUED' AND payload->>'sourceId' = $1 AND payload->>'cursor' IS NULL",
      [sourceId],
    );
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]!.payload.scanId).toBe(new Date(NOW.getTime() + 60_000).toISOString());
    expect(new Date(scheduled[0]!.run_after).toISOString()).toBe(
      new Date(NOW.getTime() + 60_000).toISOString(),
    );
    expect(await stored()).toEqual([2, 2, 2]);

    // Replaying the first page is idempotent: no duplicate observation or event version is added.
    await handler(firstJob, firstCtx);
    expect(await stored()).toEqual([2, 2, 2]);
  });

  it('does not invoke a fixture adapter for a source in the wrong registry class', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    let fetched = false;
    const adapter: FundamentalEventAdapter = {
      sourceId,
      mode: 'SYNTHETIC_FIXTURE',
      async fetchBatch() {
        fetched = true;
        return { items: [], nextCursor: null };
      },
    };
    const handler = createFundamentalEventHandlers(runtimeDb(), [
      adapter,
    ]).INGEST_FUNDAMENTAL_EVENTS!;
    const job = fixtureJob({ sourceId, cursor: null, batchSize: 5 }, '1003');
    const ctx: JobContext = {
      job,
      workerId: 'fixture-test',
      now: () => NOW,
      signal: new AbortController().signal,
      fence: async () => undefined,
      complete: async () => undefined,
    };
    await expect(handler(job, ctx)).rejects.toMatchObject({ code: 'SOURCE_CLASS_MISMATCH' });
    expect(fetched).toBe(false);
  });

  it('an entry with a link that is refused, or without the agreed form, is left out as a whole', async () => {
    const sourceId = await createSource({ sourceClass: 'SYNTHETIC_FIXTURE' });
    const verified = await createAsset('VERIFIED');
    const ambiguous = await createAsset('AMBIGUOUS');
    const entry = (name: string, assets: string[]) => ({
      observation: observationInput(sourceId, {
        sourceEventId: name,
        headline: 'Fixture ' + name,
        contentSha256: createHash('sha256').update(name).digest('hex'),
      }),
      event: {
        category: 'OTHER',
        status: 'REPORTED_UNCONFIRMED',
        severity: 'LOW',
        title: `Fixture ${name} ${sourceId}`,
        eventOccurredAt: '2026-12-14T00:00:00.000Z',
        timePrecision: 'EXACT',
        assetLinks: assets.map((assetId) => ({
          assetId,
          relationship: 'DIRECT',
          mechanism: 'A controlled synthetic mechanism.',
          confidence: 'LOW',
        })),
      },
    });
    const adapter: FundamentalEventAdapter = {
      sourceId,
      mode: 'SYNTHETIC_FIXTURE',
      fetchBatch: async () => ({
        items: [
          entry('two-links', [verified, ambiguous]), // the second link fails after everything else was written
          null,
          { ...entry('extra', []), unexpected: true },
          entry('one-link', [verified]),
        ],
      }),
    };
    const job = fixtureJob({ sourceId, cursor: null, batchSize: 5, scanId: 'scan-links' }, '1005');
    await createFundamentalEventHandlers(runtimeDb(), [adapter]).INGEST_FUNDAMENTAL_EVENTS!(job, {
      job,
      workerId: 'fixture-test',
      now: () => NOW,
      signal: new AbortController().signal,
      fence: async () => undefined,
      complete: async () => undefined,
    });
    const { rows } = await runtimeDb().query(
      `SELECT o.source_event_id, v.title, l.asset_id FROM intel_source_observations o
         LEFT JOIN intel_event_observations eo USING (observation_id)
         LEFT JOIN intel_event_versions v ON v.event_id = eo.event_id AND v.version = eo.event_version
         LEFT JOIN intel_event_asset_links l ON l.event_id = eo.event_id
        WHERE o.source_id = $1`,
      [sourceId],
    );
    expect(rows).toEqual([
      { source_event_id: 'one-link', title: `Fixture one-link ${sourceId}`, asset_id: verified },
    ]);
    const kept = await runtimeDb().query(
      'SELECT details FROM pipeline_checkpoints WHERE name = $1',
      [`fundamental:${sourceId}`],
    );
    expect(kept.rows[0]!.details).toMatchObject({
      outcome: 'PARTIAL',
      stored: 1,
      rejected: 3,
      rejectedEntries: [
        { entry: 'item 1: two-links', reason: 'ASSET_IDENTITY_UNVERIFIED' },
        { entry: 'item 2', reason: 'INVALID_FIELD' },
        { entry: 'item 3: extra', reason: 'INVALID_FIELD' },
      ],
    });
  });

  it('blocks event-to-asset links for ambiguous identities', async () => {
    const sourceId = await createSource({ sourceClass: 'OFFICIAL_PRIMARY' });
    const assetId = await createAsset('VERIFIED');
    const ambiguousId = await createAsset('AMBIGUOUS');
    const stored = await recordSourceObservation(
      runtimeDb(),
      observationInput(sourceId, { dataClass: 'LICENSED_EXTERNAL' }),
      NOW,
    );
    const event = await recordCanonicalEvent(
      runtimeDb(),
      {
        category: 'TOKEN_UNLOCK',
        status: 'REPORTED_UNCONFIRMED',
        severity: 'MEDIUM',
        title: 'Example token unlock schedule',
        eventOccurredAt: '2026-12-20T00:00:00Z',
        timePrecision: 'EXACT',
        facts: [],
        sourceObservations: [{ observationId: stored.observationId, lineageType: 'ORIGINATES' }],
        assetIdsForFingerprint: [assetId],
      },
      NOW,
    );
    await expect(
      recordEventAssetLink(
        runtimeDb(),
        {
          eventId: event.eventId,
          eventVersion: event.version,
          assetId: ambiguousId,
          relationship: 'SPECULATIVE',
          mechanism: 'Only a ticker appears in the article and its identity is ambiguous.',
          confidence: 'LOW',
          evidenceObservationIds: [stored.observationId],
        },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'ASSET_IDENTITY_UNVERIFIED' });
  });
});
