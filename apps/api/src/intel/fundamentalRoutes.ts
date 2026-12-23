import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/pool';
import { withSnapshot } from '../db/pool';
import { authOf, requireAuth } from '../http/security';
import { AppError } from '../errors';
import { decodeCursor, encodeCursor, filterHash, PageQuery } from './cursor';
import { FUNDAMENTAL_EVENT_CATEGORIES, EVENT_LIFECYCLE_STATES } from './fundamentalEvents';
import { FundamentalAttributionError, queryFundamentalAttribution } from './fundamentalAttribution';

const EventQuery = PageQuery.extend({
  category: z.enum(FUNDAMENTAL_EVENT_CATEGORIES).optional(),
  status: z.enum(EVENT_LIFECYCLE_STATES).optional(),
  assetId: z.string().min(1).max(160).optional(),
});

type EventRow = {
  event_id: string;
  version: number;
  category: string;
  status: string;
  severity: string;
  source_confidence: string;
  title: string;
  event_occurred_at: Date | null;
  time_precision: string;
  recorded_at: Date;
  recorded_us: string;
  source_count: number;
};

type SourceRow = {
  event_id: string;
  source_id: string;
  display_name: string;
  source_class: string;
  attribution_text: string;
  first_seen_at: Date;
};

type AssetRow = {
  event_id: string;
  asset_id: string;
  symbol: string;
  name: string;
  chain_id: string | null;
  relationship: string;
  mechanism: string;
  confidence: string;
};

export function registerFundamentalRoutes(app: FastifyInstance, db: Db, now: () => Date): void {
  app.get('/fundamental/events', { preHandler: requireAuth }, async (req) => {
    const userId = authOf(req).user.id;
    if (!userId) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
    const q = EventQuery.parse(req.query);
    const filters = {
      category: q.category ?? null,
      status: q.status ?? null,
      assetId: q.assetId ?? null,
    };
    const fh = filterHash('fundamental-events', filters);
    const after = decodeCursor(q.cursor, fh);
    if (
      after &&
      (after.length !== 2 || typeof after[0] !== 'string' || typeof after[1] !== 'string')
    ) {
      throw new AppError('VALIDATION_FAILED', 400, 'Invalid fundamental-event cursor');
    }

    return withSnapshot(db, async (tx) => {
      const at = now();
      const params: unknown[] = [at.toISOString()];
      const bind = (value: unknown) => {
        params.push(value);
        return '$' + params.length;
      };
      const clauses: string[] = [];
      if (q.category) clauses.push('v.category = ' + bind(q.category));
      if (q.status) clauses.push('v.status = ' + bind(q.status));
      if (q.assetId) {
        const asset = bind(q.assetId);
        clauses.push(
          "EXISTS (SELECT 1 FROM intel_event_asset_links al JOIN intel_assets a ON a.asset_id = al.asset_id AND a.identity_status = 'VERIFIED' WHERE al.event_id = v.event_id AND al.event_version = v.version AND a.asset_id = " +
            asset +
            ')',
        );
      }
      if (after) {
        const recordedAt = bind(after[0]);
        const eventId = bind(after[1]);
        clauses.push(
          '(v.recorded_at, v.event_id) < (' + recordedAt + '::timestamptz, ' + eventId + '::uuid)',
        );
      }
      const where = clauses.length ? 'AND ' + clauses.join(' AND ') : '';
      const limit = bind(q.limit + 1);
      const sql = [
        'WITH latest_versions AS (',
        '  SELECT DISTINCT ON (event_id) event_id, version, category, status, severity, source_confidence,',
        '         title, event_occurred_at, time_precision, recorded_at',
        '    FROM intel_event_versions ORDER BY event_id, version DESC',
        '), visibility AS (',
        '  SELECT eo.event_id, eo.event_version, count(*)::int AS source_count,',
        "         count(*) FILTER (WHERE s.enabled = true AND r.status = 'APPROVED'",
        '           AND r.effective_at <= $1::timestamptz AND r.expires_at > $1::timestamptz',
        '           AND (r.revoked_at IS NULL OR r.revoked_at > $1::timestamptz)',
        '           AND r.can_derive = true AND r.can_display_title = true AND r.can_display_derived = true AND r.can_retain_history = true)::int AS eligible_count',
        '    FROM intel_event_observations eo',
        '    JOIN intel_source_observations o ON o.observation_id = eo.observation_id',
        '    JOIN intel_content_sources s ON s.source_id = o.source_id',
        '    LEFT JOIN LATERAL (',
        '      SELECT status, effective_at, expires_at, revoked_at, can_derive, can_display_title, can_display_derived, can_retain_history',
        '        FROM intel_source_rights sr WHERE sr.source_id = o.source_id ORDER BY version DESC LIMIT 1',
        '    ) r ON true',
        '   GROUP BY eo.event_id, eo.event_version',
        ')',
        'SELECT v.event_id::text, v.version, v.category, v.status, v.severity, v.source_confidence,',
        '       v.title, v.event_occurred_at, v.time_precision, v.recorded_at,',
        '       to_char(v.recorded_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') AS recorded_us,',
        '       x.source_count',
        '  FROM latest_versions v JOIN visibility x ON x.event_id = v.event_id AND x.event_version = v.version',
        ' WHERE x.source_count > 0 AND x.source_count = x.eligible_count ' + where,
        ' ORDER BY v.recorded_at DESC, v.event_id DESC',
        ' LIMIT ' + limit,
      ].join('\n');
      const result = await tx.query<EventRow>(sql, params);
      const rows = result.rows;
      const page = rows.slice(0, q.limit);
      const ids = page.map((item) => item.event_id);
      if (!ids.length)
        return { items: [], nextCursor: null, label: 'FUNDAMENTAL / RIGHTS-CHECKED' };

      const sourceResult = await tx.query<SourceRow>(
        [
          'SELECT eo.event_id::text, o.source_id, s.display_name, s.source_class, r.attribution_text, o.first_seen_at',
          '  FROM intel_event_observations eo',
          '  JOIN intel_source_observations o ON o.observation_id = eo.observation_id',
          '  JOIN intel_content_sources s ON s.source_id = o.source_id',
          '  JOIN LATERAL (',
          '    SELECT status, effective_at, expires_at, revoked_at, can_derive, can_display_title, can_display_derived, can_retain_history, attribution_text',
          '      FROM intel_source_rights sr WHERE sr.source_id = o.source_id ORDER BY version DESC LIMIT 1',
          '  ) r ON true',
          " WHERE eo.event_id = ANY($1::uuid[]) AND s.enabled = true AND r.status = 'APPROVED'",
          '   AND eo.event_version = (SELECT max(v3.version) FROM intel_event_versions v3 WHERE v3.event_id = eo.event_id)',
          '   AND r.effective_at <= $2::timestamptz AND r.expires_at > $2::timestamptz',
          '   AND (r.revoked_at IS NULL OR r.revoked_at > $2::timestamptz)',
          '   AND r.can_derive = true AND r.can_display_title = true AND r.can_display_derived = true AND r.can_retain_history = true',
          ' ORDER BY eo.event_id, s.display_name, o.first_seen_at',
        ].join('\n'),
        [ids, at.toISOString()],
      );
      const assetResult = await tx.query<AssetRow>(
        [
          'SELECT al.event_id::text, a.asset_id, a.symbol, a.name, a.chain_id,',
          '       al.relationship, al.mechanism, al.confidence',
          '  FROM intel_event_asset_links al',
          "  JOIN intel_assets a ON a.asset_id = al.asset_id AND a.identity_status = 'VERIFIED'",
          ' WHERE al.event_id = ANY($1::uuid[])',
          '   AND al.event_version = (SELECT max(v2.version) FROM intel_event_versions v2 WHERE v2.event_id = al.event_id)',
          ' ORDER BY al.event_id, a.symbol',
        ].join('\n'),
        [ids],
      );
      const byEventSources = new Map<string, SourceRow[]>();
      for (const source of sourceResult.rows) {
        const items = byEventSources.get(source.event_id) ?? [];
        items.push(source);
        byEventSources.set(source.event_id, items);
      }
      const byEventAssets = new Map<string, AssetRow[]>();
      for (const asset of assetResult.rows) {
        const items = byEventAssets.get(asset.event_id) ?? [];
        items.push(asset);
        byEventAssets.set(asset.event_id, items);
      }
      return {
        label: 'FUNDAMENTAL / RIGHTS-CHECKED',
        items: page.map((v) => ({
          eventId: v.event_id,
          version: v.version,
          category: v.category,
          status: v.status,
          severity: v.severity,
          sourceConfidence: v.source_confidence,
          title: v.title,
          eventOccurredAt: v.event_occurred_at,
          timePrecision: v.time_precision,
          recordedAt: v.recorded_at,
          sources: (byEventSources.get(v.event_id) ?? []).map((s) => ({
            sourceId: s.source_id,
            name: s.display_name,
            sourceClass: s.source_class,
            attribution: s.attribution_text,
            firstSeenAt: s.first_seen_at,
          })),
          assets: (byEventAssets.get(v.event_id) ?? []).map((a) => ({
            assetId: a.asset_id,
            symbol: a.symbol,
            name: a.name,
            chainId: a.chain_id,
            relationship: a.relationship,
            mechanism: a.mechanism,
            confidence: a.confidence,
          })),
        })),
        nextCursor:
          rows.length > q.limit && page.length
            ? encodeCursor(
                [page[page.length - 1]!.recorded_us, page[page.length - 1]!.event_id],
                fh,
              )
            : null,
      };
    });
  });

  const AttributionQuery = z
    .object({
      assetId: z.string().trim().min(2).max(160),
      moveStartedAt: z
        .string()
        .min(20)
        .max(40)
        .regex(/(?:Z|[+-]\d{2}:\d{2})$/u),
      limit: z.coerce.number().int().min(1).max(50).optional(),
    })
    .strict();

  app.get('/fundamental/attribution', { preHandler: requireAuth }, async (req) => {
    const userId = authOf(req).user.id;
    if (!userId) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
    const q = AttributionQuery.parse(req.query);
    try {
      return await queryFundamentalAttribution(
        db,
        {
          assetId: q.assetId,
          moveStartedAt: q.moveStartedAt,
          limit: q.limit,
        },
        now(),
      );
    } catch (error) {
      if (error instanceof FundamentalAttributionError) {
        if (error.code === 'VERIFIED_ASSET_NOT_FOUND') {
          throw new AppError('NOT_FOUND', 404, 'Verified asset not found');
        }
        throw new AppError('VALIDATION_FAILED', 400, error.message);
      }
      throw error;
    }
  });

  const AssetQuery = PageQuery.extend({
    q: z.string().trim().min(1).max(100).optional(),
  });

  app.get('/fundamental/assets', { preHandler: requireAuth }, async (req) => {
    const userId = authOf(req).user.id;
    if (!userId) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
    const q = AssetQuery.parse(req.query);
    const filters = { q: q.q ?? null };
    const fh = filterHash('fundamental-assets', filters);
    const after = decodeCursor(q.cursor, fh);
    if (
      after &&
      (after.length !== 2 || typeof after[0] !== 'string' || typeof after[1] !== 'string')
    ) {
      throw new AppError('VALIDATION_FAILED', 400, 'Invalid fundamental-asset cursor');
    }

    return withSnapshot(db, async (tx) => {
      const params: unknown[] = [];
      const bind = (value: unknown) => {
        params.push(value);
        return '$' + params.length;
      };
      const clauses = ["a.identity_status = 'VERIFIED'"];
      if (q.q) {
        const needle = bind(q.q.toLowerCase());
        clauses.push(
          '(position(' +
            needle +
            ' in lower(a.symbol)) > 0 OR ' +
            'position(' +
            needle +
            ' in lower(a.name)) > 0 OR ' +
            'position(' +
            needle +
            " in lower(coalesce(a.chain_id, ''))) > 0 OR " +
            'position(' +
            needle +
            " in lower(coalesce(a.contract_address, ''))) > 0 OR EXISTS (" +
            'SELECT 1 FROM intel_asset_aliases aa ' +
            'WHERE aa.asset_id = a.asset_id AND position(' +
            needle +
            ' in lower(aa.alias)) > 0 ' +
            'AND (aa.valid_from IS NULL OR aa.valid_from <= now()) ' +
            'AND (aa.valid_to IS NULL OR aa.valid_to > now()) ' +
            'AND NOT EXISTS (SELECT 1 FROM intel_asset_alias_retirements ar WHERE ar.alias_id = aa.alias_id AND ar.retired_at <= now())' +
            '))',
        );
      }
      if (after) {
        const symbol = bind(after[0]);
        const assetId = bind(after[1]);
        clauses.push('(a.symbol, a.asset_id) > (' + symbol + ', ' + assetId + ')');
      }
      const limit = bind(q.limit + 1);
      const sql = [
        'SELECT a.asset_id, a.symbol, a.name, a.chain_id, a.contract_address',
        '  FROM intel_assets a',
        ' WHERE ' + clauses.join(' AND '),
        ' ORDER BY a.symbol ASC, a.asset_id ASC',
        ' LIMIT ' + limit,
      ].join('\n');
      const { rows } = await tx.query<{
        asset_id: string;
        symbol: string;
        name: string;
        chain_id: string | null;
        contract_address: string | null;
      }>(sql, params);
      const page = rows.slice(0, q.limit);
      return {
        label: 'VERIFIED ASSET IDENTITIES',
        items: page.map((asset) => ({
          assetId: asset.asset_id,
          symbol: asset.symbol,
          name: asset.name,
          chainId: asset.chain_id,
          contractAddress: asset.contract_address,
        })),
        nextCursor:
          rows.length > q.limit && page.length
            ? encodeCursor([page[page.length - 1]!.symbol, page[page.length - 1]!.asset_id], fh)
            : null,
      };
    });
  });
}
