import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, type Db } from '../src/db/pool';
import {
  ForecastResearchError,
  forecastResearchFingerprint,
  persistForecastResearchEvaluation,
} from '../src/intel/forecastResearch';
import { makeApp, registeredClient, type TestContext } from './helpers';
import { isolatedUrl, TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL, testConfig } from './env';

const NOW = new Date('2026-12-12T16:30:00.000Z');
const uuid = () => randomUUID();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

type Fixture = {
  eventId: string;
  crosswalkId: string;
  assetId: string;
  instrumentId: string;
  eventSourceId: string;
  marketSourceId: string;
};

describe('Build 8 event-study execution (PostgreSQL + authenticated API)', () => {
  let ctx: TestContext | undefined;
  let owner: Db | undefined;
  let fixture: Fixture;
  let client: Awaited<ReturnType<typeof registeredClient>>['client'];
  let surgeCtx: TestContext | undefined;

  const runtimeUrl = isolatedUrl(TEST_DATABASE_URL, 'eventstudy');
  const ownerUrl = isolatedUrl(TEST_ADMIN_DATABASE_URL, 'eventstudy');
  const db = () => {
    if (!owner) throw new Error('Owner database unavailable');
    return owner;
  };
  const api = () => {
    if (!ctx) throw new Error('Test application unavailable');
    return ctx;
  };

  async function addEventRights(
    version: number,
    status: 'APPROVED' | 'SUSPENDED',
    evidence: string,
  ) {
    await db().query(
      `INSERT INTO intel_source_rights(
        source_id, version, status, effective_at, expires_at, revoked_at,
        can_ingest, can_store_metadata, can_store_headline, can_store_excerpt,
        can_derive, can_model_process, can_display_title, can_display_derived,
        can_display_excerpt, can_alert, can_export, can_retain_history,
        can_historical_replay, attribution_text, max_excerpt_chars,
        terms_reference, terms_evidence_sha256
      ) VALUES(
        $1, $2, $3, '2026-01-01T00:00:00Z', '2027-12-31T00:00:00Z', NULL,
        true, true, true, true, true, true, true, true,
        true, true, true, true, true, 'Synthetic test attribution',
        4000, 'https://example.org/terms', $4
      )`,
      [fixture.eventSourceId, version, status, evidence],
    );
  }

  async function addMarketPolicy(version: string, status: 'GRANTED' | 'UNKNOWN') {
    const policy = {
      sourceId: fixture.marketSourceId,
      version,
      dataClass: 'SYNTHETIC',
      status,
      purposes:
        status === 'GRANTED'
          ? ['INGESTION', 'STORAGE', 'FEATURE_CALCULATION', 'CUSTOMER_DISPLAY']
          : [],
      approvalReference: status === 'GRANTED' ? 'INTERNAL-SYNTHETIC-TEST' : null,
      expiresAt: status === 'GRANTED' ? '2027-12-31T00:00:00.000Z' : null,
      notes: 'Synthetic-only fixture',
    };
    await db().query(
      `INSERT INTO data_source_policies(source_id, version, status, policy)
       VALUES($1, $2, $3, $4)`,
      [fixture.marketSourceId, version, status, JSON.stringify(policy)],
    );
  }

  beforeAll(async () => {
    ctx = await makeApp({
      env: { DATABASE_URL: runtimeUrl, DATABASE_MIGRATION_URL: ownerUrl },
      now: () => NOW,
    });
    owner = createPool(
      testConfig({
        DATABASE_URL: ownerUrl,
        DATABASE_MIGRATION_URL: ownerUrl,
      }),
    );

    const suffix = uuid().replaceAll('-', '');
    const eventSourceId = 'event-study-source-' + suffix;
    const marketSourceId = 'event-study-market-' + suffix;
    const assetId = 'asset-event-study-' + suffix;
    const underlyingId = 'underlying-event-study-' + suffix;
    const instrumentId = 'event-study-spot-' + suffix;
    const eventId = uuid();
    const observationId = uuid();
    const linkId = uuid();
    const crosswalkId = uuid();

    fixture = { eventId, crosswalkId, assetId, instrumentId, eventSourceId, marketSourceId };

    await db().query(
      `INSERT INTO intel_content_sources(source_id, display_name, source_class, homepage_url, enabled)
       VALUES($1, 'Event study fixture', 'SYNTHETIC_FIXTURE', 'https://example.org', true)`,
      [eventSourceId],
    );
    await addEventRights(1, 'APPROVED', hash('a'));

    await db().query(
      `INSERT INTO intel_assets(
        asset_id, symbol, name, chain_id, contract_address, identity_status, identity_evidence
      ) VALUES($1, 'TST', 'Test Coin', 'eip155:1', $2, 'VERIFIED', 'Controlled synthetic fixture')`,
      ['asset-event-study-' + suffix, '0x' + suffix.slice(0, 40)],
    );
    await db().query(
      `INSERT INTO underlying_assets(asset_id, symbol, name, data_class)
       VALUES($1, 'TST', 'Test Underlying', 'SYNTHETIC')`,
      [underlyingId],
    );
    await db().query(
      `INSERT INTO instruments(
        instrument_id, asset_id, kind, exchange, price_unit, base_unit, quote_unit, source_id, data_class
      ) VALUES($1, $2, 'SPOT', 'Test Exchange', 'USD', 'TST', 'USD', $3, 'SYNTHETIC')`,
      [instrumentId, underlyingId, marketSourceId],
    );
    await addMarketPolicy('v1', 'GRANTED');

    await db().query(
      `INSERT INTO intel_source_observations(
        observation_id, source_id, rights_version, source_event_id, publisher, headline,
        content_sha256, language, observed_category, published_at, event_occurred_at,
        first_seen_at, ingested_at, data_class
      ) VALUES(
        $1, $2, 1, 'notice-1', 'Fixture Publisher', 'Fixture protocol upgrade',
        $3, 'en', 'PROTOCOL_UPGRADE', '2026-12-12T16:00:00Z',
        '2026-12-12T16:00:00Z', '2026-12-12T16:01:00Z',
        '2026-12-12T16:02:00Z', 'SYNTHETIC'
      )`,
      [observationId, eventSourceId, hash('b')],
    );
    await db().query(
      `INSERT INTO intel_events(event_id, canonical_key, canonical_key_version)
       VALUES($1, $2, 'event-key-v1')`,
      [eventId, hash('c')],
    );
    await db().query(
      `INSERT INTO intel_event_versions(
        event_id, version, category, status, severity, source_confidence,
        title, event_occurred_at, time_precision, content_sha256
      ) VALUES(
        $1, 1, 'PROTOCOL_UPGRADE', 'REPORTED_UNCONFIRMED', 'MEDIUM',
        'SINGLE_SOURCE', 'Test protocol upgrade', '2026-12-12T16:00:00Z', 'EXACT', $2
      )`,
      [eventId, hash('d')],
    );
    await db().query(
      `INSERT INTO intel_event_observations(event_id, event_version, observation_id, lineage_type)
       VALUES($1, 1, $2, 'ORIGINATES')`,
      [eventId, observationId],
    );
    await db().query(
      `INSERT INTO intel_event_asset_links(
        link_id, link_fingerprint, event_id, event_version, asset_id,
        relationship, mechanism, confidence
      ) VALUES($1, $2, $3, 1, $4, 'DIRECT', 'Protocol upgrade directly affects the asset', 'HIGH')`,
      [linkId, hash('e'), eventId, assetId],
    );
    await db().query(
      `INSERT INTO intel_event_asset_link_evidence(link_id, observation_id) VALUES($1, $2)`,
      [linkId, observationId],
    );
    await db().query(
      `INSERT INTO intel_asset_instrument_crosswalk(
        crosswalk_id, asset_id, instrument_id, relationship, verification_status,
        evidence_url, evidence_sha256, valid_from
      ) VALUES($1, $2, $3, 'SAME_ASSET_SPOT', 'VERIFIED',
        'https://example.org/identity', $4, '2026-01-01T00:00:00Z')`,
      [crosswalkId, assetId, instrumentId, hash('f')],
    );

    const prices = [100, 101, 102, 103, 105, 106];
    const times = ['15:50:00', '15:55:00', '16:00:00', '16:05:00', '16:10:00', '16:15:00'];
    for (let index = 0; index < times.length; index += 1) {
      const close = prices[index]!;
      const observedAt = '2026-12-12T' + times[index] + 'Z';
      await db().query(
        `INSERT INTO market_observations(
          instrument_id, timeframe_sec, observed_at, received_at, open, high, low, close,
          base_volume, quote_turnover, trade_count, units, source_id, data_class, transform_version
        ) VALUES($1, 300, $2, $3, $4, $5, $6, $4, 10, 1000, 10, $7, $8, 'SYNTHETIC', 'test-event-study-v1')`,
        [
          instrumentId,
          observedAt,
          new Date(Date.parse(observedAt) + 1_000).toISOString(),
          close,
          close * 1.01,
          close * 0.99,
          JSON.stringify({ price: 'USD', base: 'TST', quote: 'USD' }),
          marketSourceId,
        ],
      );
    }

    client = (await registeredClient(api().app)).client;
  });

  afterAll(async () => {
    await owner?.end();
    await surgeCtx?.close();
    await ctx?.close();
  });

  const request = (overrides: Record<string, unknown> = {}) =>
    client.post('/fundamental/event-studies', {
      eventId: fixture.eventId,
      eventVersion: 1,
      crosswalkId: fixture.crosswalkId,
      timeframeSec: 300,
      preBars: 3,
      postBars: 3,
      anchorBasis: 'FIRST_PUBLISHED',
      ...overrides,
    });

  it('requires an authenticated application session', async () => {
    const response = await api().app.inject({
      method: 'POST',
      url: '/fundamental/event-studies',
      headers: { 'x-synodos-csrf': '1', origin: 'http://localhost:3000' },
      payload: {
        eventId: fixture.eventId,
        eventVersion: 1,
        crosswalkId: fixture.crosswalkId,
        timeframeSec: 300,
        preBars: 3,
        postBars: 3,
        anchorBasis: 'FIRST_PUBLISHED',
      },
    });
    expect(response.statusCode).toBe(401);
  });

  it('computes a complete study and returns an idempotent result on retry', async () => {
    const first = await request();
    expect(first.statusCode).toBe(200);
    expect(first.json().idempotent).toBe(false);
    expect(first.json().dataClass).toBe('SYNTHETIC');
    expect(first.json().quality.postBarCount).toBe(3);

    const second = await request();
    expect(second.statusCode).toBe(200);
    expect(second.json().idempotent).toBe(true);
    expect(second.json().studyId).toBe(first.json().studyId);
    const count = await db().query(
      'SELECT count(*)::int AS n FROM intel_event_study_results WHERE study_id = $1',
      [first.json().studyId],
    );
    expect(count.rows[0].n).toBe(1);
  });

  it('abstains and persists nothing for an incomplete historical window', async () => {
    const before = await db().query('SELECT count(*)::int AS n FROM intel_event_study_runs');
    const response = await request({ preBars: 4 });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('CONFLICT');
    const after = await db().query('SELECT count(*)::int AS n FROM intel_event_study_runs');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('rejects a crosswalk that was not valid at the event anchor', async () => {
    const crosswalkId = uuid();
    await db().query(
      `INSERT INTO intel_asset_instrument_crosswalk(
        crosswalk_id, asset_id, instrument_id, relationship, verification_status,
        evidence_url, evidence_sha256, valid_from
      ) VALUES($1, $2, $3, 'SAME_ASSET_SPOT', 'VERIFIED',
        'https://example.org/identity', $4, '2026-12-13T00:00:00Z')`,
      [crosswalkId, fixture.assetId, fixture.instrumentId, hash('g')],
    );
    expect((await request({ crosswalkId })).statusCode).toBe(409);
  });

  it('rejects a retired crosswalk', async () => {
    const crosswalkId = uuid();
    await db().query(
      `INSERT INTO intel_asset_instrument_crosswalk(
        crosswalk_id, asset_id, instrument_id, relationship, verification_status,
        evidence_url, evidence_sha256, valid_from
      ) VALUES($1, $2, $3, 'SAME_ASSET_SPOT', 'VERIFIED',
        'https://example.org/identity', $4, '2026-02-01T00:00:00Z')`,
      [crosswalkId, fixture.assetId, fixture.instrumentId, hash('h')],
    );
    await db().query(
      `INSERT INTO intel_asset_instrument_crosswalk_retirements(
        retirement_id, crosswalk_id, reason, evidence_url, evidence_sha256
      ) VALUES($1, $2, 'Superseded mapping evidence', 'https://example.org/retirement', $3)`,
      [uuid(), crosswalkId, hash('i')],
    );
    expect((await request({ crosswalkId })).statusCode).toBe(404);
  });

  it('rejects market data when the latest source policy no longer grants study use', async () => {
    await addMarketPolicy('v2', 'UNKNOWN');
    const response = await request();
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('DATA_RIGHTS_DENIED');
    await addMarketPolicy('v3', 'GRANTED');
  });

  it('blocks an event source when its latest rights version is suspended', async () => {
    await addEventRights(2, 'SUSPENDED', hash('j'));
    const response = await request();
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('DATA_RIGHTS_DENIED');
    await addEventRights(3, 'APPROVED', hash('k'));
  });

  it('accepts a protected VIE surge handoff and returns the same immutable result on retry', async () => {
    const secret = 's'.repeat(48);
    surgeCtx = await makeApp({
      env: {
        DATABASE_URL: runtimeUrl,
        DATABASE_MIGRATION_URL: ownerUrl,
        CRON_SECRET: secret,
      },
      now: () => NOW,
    });
    const payload = {
      surgeId: uuid(),
      instrumentId: fixture.instrumentId,
      anomalyType: 'VOLUME_SURGE',
      moveStartedAt: '2026-12-12T16:00:00.000Z',
      observedAt: '2026-12-12T16:15:00.000Z',
      timeframeSec: 300,
      volumeRatio: 2.5,
      currentQuoteTurnover: 3_000,
      baselineQuoteTurnover: 1_000,
    };
    const headers = {
      authorization: 'Bearer ' + secret,
      'x-synodos-csrf': '1',
      origin: 'http://localhost:3000',
    };
    const first = await surgeCtx.app.inject({
      method: 'POST',
      url: '/internal/vie/surges',
      headers,
      payload,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().idempotent).toBe(false);
    expect(first.json().dataClass).toBe('SYNTHETIC');
    expect(first.json().attribution.causality).toBe('NOT_ESTABLISHED');
    expect(first.json().attribution.directionalImpact).toBe('NOT_INFERRED');

    const second = await surgeCtx.app.inject({
      method: 'POST',
      url: '/internal/vie/surges',
      headers,
      payload,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().idempotent).toBe(true);
    expect(second.json().runId).toBe(first.json().runId);
    const rows = await db().query(
      'SELECT count(*)::int AS n FROM intel_vie_surge_attributions WHERE surge_id = $1',
      [payload.surgeId],
    );
    expect(rows.rows[0].n).toBe(1);
  });

  it('does not replay a stored VIE attribution after the event rights change', async () => {
    const secret = 's'.repeat(48);
    const payload = {
      surgeId: uuid(),
      instrumentId: fixture.instrumentId,
      anomalyType: 'VOLUME_SURGE',
      moveStartedAt: '2026-12-12T16:00:00.000Z',
      observedAt: '2026-12-12T16:15:00.000Z',
      timeframeSec: 300,
      volumeRatio: 2.5,
    };
    const headers = {
      authorization: 'Bearer ' + secret,
      'x-synodos-csrf': '1',
      origin: 'http://localhost:3000',
    };
    const first = await surgeCtx!.app.inject({
      method: 'POST',
      url: '/internal/vie/surges',
      headers,
      payload,
    });
    expect(first.statusCode).toBe(200);

    await addEventRights(4, 'SUSPENDED', hash('l'));
    const retry = await surgeCtx!.app.inject({
      method: 'POST',
      url: '/internal/vie/surges',
      headers,
      payload,
    });
    expect(retry.statusCode).toBe(409);
    expect(retry.json().error.code).toBe('CONFLICT');
    await addEventRights(5, 'APPROVED', hash('m'));
  });

  it('persists rights-checked forecast research without releasing synthetic probabilities', async () => {
    const samples = (['UPSIDE', 'DOWNSIDE', 'VOLATILITY_EXPANSION'] as const).flatMap((target) =>
      Array.from({ length: 100 }, (_, index) => {
        const outcome = index % 2 === 0;
        return {
          sampleId: target + '-sample-' + index,
          assetId: target + '-asset-' + index,
          eventClusterId: 'forecast-event-' + (index % 30),
          sourceId: fixture.marketSourceId,
          sourcePolicyVersion: 'v3',
          dataClass: 'SYNTHETIC',
          target,
          probability: outcome ? 0.98 : 0.02,
          outcome,
          trainingCutoffAt: '2026-01-01T00:00:00.000Z',
          issuedAt: '2026-01-02T00:00:00.000Z',
          targetWindowStart: '2026-01-02T00:00:00.000Z',
          targetWindowEnd: '2026-01-03T00:00:00.000Z',
          labelAvailableAt: '2026-01-04T00:00:00.000Z',
        };
      }),
    );
    const input = {
      modelVersion: 'synthetic-evaluation-fixture-v1',
      methodologyVersion: 'oos-calibration-v1',
      samples,
    };
    const first = await persistForecastResearchEvaluation(api().db, input, NOW);
    expect(first.idempotent).toBe(false);
    expect(first.evaluation.releaseStatus).toBe('NOT_RELEASED');
    expect(first.evaluation.targets).toHaveLength(3);
    expect(
      first.evaluation.targets.every(
        (target) => target.reviewStatus === 'SYNTHETIC_ONLY_NOT_ELIGIBLE',
      ),
    ).toBe(true);

    const retry = await persistForecastResearchEvaluation(api().db, input, NOW);
    expect(retry.idempotent).toBe(true);
    expect(retry.runId).toBe(first.runId);
    const saved = await db().query(
      'SELECT count(*)::int AS n FROM intel_forecast_research_target_metrics WHERE run_id = $1',
      [first.runId],
    );
    expect(saved.rows[0].n).toBe(3);

    await addMarketPolicy('v4', 'UNKNOWN');
    await expect(persistForecastResearchEvaluation(api().db, input, NOW)).rejects.toThrow(
      ForecastResearchError,
    );
    await addMarketPolicy('v5', 'GRANTED');
  });

  it('stores the exact forecast scores, and shows a run of an earlier version as it was recorded', async () => {
    const forecast = (modelVersion: string) => ({
      modelVersion,
      methodologyVersion: 'oos-calibration-v1',
      samples: Array.from({ length: 10 }, (_, i) => ({
        sampleId: `${modelVersion}-${i}`,
        assetId: `asset-${i}`,
        eventClusterId: `cluster-${i}`,
        sourceId: fixture.marketSourceId,
        sourcePolicyVersion: 'v5',
        dataClass: 'SYNTHETIC' as const,
        target: 'UPSIDE' as const,
        probability: i < 3 ? 0.1 : 0.7,
        outcome: i >= 3,
        trainingCutoffAt: '2026-01-01T00:00:00.000Z',
        issuedAt: '2026-01-02T00:00:00.000Z',
        targetWindowStart: '2026-01-02T00:00:00.000Z',
        targetWindowEnd: '2026-01-03T00:00:00.000Z',
        labelAvailableAt: '2026-01-04T00:00:00.000Z',
      })),
    });
    const metrics = async (runId: string) =>
      (
        await db().query(
          `SELECT brier_score, log_loss, expected_calibration_error, brier_skill_score, roc_auc
             FROM intel_forecast_research_target_metrics WHERE run_id = $1 AND target = 'UPSIDE'`,
          [runId],
        )
      ).rows;
    const input = forecast('exact-model');
    const first = await persistForecastResearchEvaluation(api().db, input, NOW);
    expect(await metrics(first.runId)).toEqual([
      {
        brier_score: '0.066000000000',
        log_loss: '0.281280615454',
        expected_calibration_error: '0.240000000000',
        brier_skill_score: '0.685714285714',
        roc_auc: '1.000000000000',
      },
    ]);
    // The answer to a repeated request comes from the table and is the same one, digit for digit.
    const again = await persistForecastResearchEvaluation(api().db, input, NOW);
    expect(again).toEqual({ ...first, idempotent: true });

    // As the version before stored it: numbers of floating point, bins without exact values.
    const old = forecast('earlier-model');
    const runId = randomUUID();
    await db().query(
      `INSERT INTO intel_forecast_research_runs (run_id, fingerprint, model_version, methodology_version, data_class,
         evaluated_at, holdout_started_at, holdout_ended_at, sample_count, independent_event_clusters, source_policy_versions)
       VALUES ($1, $2, 'earlier-model', 'oos-calibration-v1', 'SYNTHETIC', $3, '2026-01-02', '2026-01-03', 10, 10, '[]')`,
      [
        runId,
        forecastResearchFingerprint(old, [
          { sourceId: fixture.marketSourceId, version: 'v5', dataClass: 'SYNTHETIC' },
        ]),
        NOW,
      ],
    );
    const bins = Array.from({ length: 10 }, (_, i) => ({
      lower: i / 10,
      upper: (i + 1) / 10,
      count: i === 1 ? 3 : i === 7 ? 7 : 0,
      meanPredictedProbability: i === 1 ? 0.10000000000000002 : i === 7 ? 0.7000000000000001 : null,
      observedFrequency: i === 1 ? 0 : i === 7 ? 1 : null,
    }));
    for (const target of ['UPSIDE', 'DOWNSIDE', 'VOLATILITY_EXPANSION'])
      await db().query(
        `INSERT INTO intel_forecast_research_target_metrics (run_id, target, sample_count, positives, negatives,
           independent_event_clusters, brier_score, calibration_bins, review_status)
         VALUES ($1, $2, 10, 7, 3, 10, 0.066000000001, $3, 'SYNTHETIC_ONLY_NOT_ELIGIBLE')`,
        [runId, target, JSON.stringify(bins)],
      );
    const shown = await persistForecastResearchEvaluation(api().db, old, NOW);
    expect(shown).toMatchObject({ runId, idempotent: true });
    // Not the value the present code calculates (0.066): the one on which a review may have been based.
    expect(shown.evaluation.targets[0]).toMatchObject({
      target: 'UPSIDE',
      brierScore: 0.066000000001,
      exact: { brierScore: '0.066000000001', logLoss: null },
      reviewStatus: 'SYNTHETIC_ONLY_NOT_ELIGIBLE',
    });
    expect(shown.evaluation.targets[0]!.calibrationBins).toEqual(
      bins.map((bin) => ({ ...bin, exact: null })),
    );
    expect(await metrics(runId)).toHaveLength(1); // nothing was added or changed
  });

  it('rechecks source enablement after acquiring the rights lock', async () => {
    await db().query('UPDATE intel_content_sources SET enabled = false WHERE source_id = $1', [
      fixture.eventSourceId,
    ]);
    const response = await request();
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('DATA_RIGHTS_DENIED');
  });
});
