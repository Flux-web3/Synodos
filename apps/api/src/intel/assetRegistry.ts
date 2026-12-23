import { z } from 'zod';
import type { Queryable } from '../db/pool';

export const ASSET_ALIAS_TYPES = [
  'TICKER',
  'NAME',
  'EXCHANGE_SYMBOL',
  'CONTRACT',
  'LEGACY_SYMBOL',
] as const;
const AliasType = z.enum(ASSET_ALIAS_TYPES);

const AliasLookup = z
  .object({
    alias: z.string().trim().min(1).max(160),
    aliasType: AliasType,
  })
  .strict();

export type AssetAliasResolution = {
  status: 'RESOLVED' | 'AMBIGUOUS' | 'NOT_FOUND';
  candidates: Array<{
    assetId: string;
    symbol: string;
    name: string;
    chainId: string | null;
    identityStatus: 'VERIFIED' | 'AMBIGUOUS' | 'UNVERIFIED';
  }>;
};

/** Resolve a canonical alias. Collisions and any unverified candidate produce ABSTAIN, never a guess. */
export async function resolveAssetAlias(
  db: Queryable,
  rawInput: unknown,
  asOf: Date = new Date(),
): Promise<AssetAliasResolution> {
  const input = AliasLookup.parse(rawInput);
  const { rows } = await db.query<{
    asset_id: string;
    symbol: string;
    name: string;
    chain_id: string | null;
    identity_status: 'VERIFIED' | 'AMBIGUOUS' | 'UNVERIFIED';
  }>(
    [
      'SELECT DISTINCT a.asset_id, a.symbol, a.name, a.chain_id, a.identity_status',
      '  FROM intel_asset_aliases aa',
      '  JOIN intel_assets a ON a.asset_id = aa.asset_id',
      ' WHERE lower(btrim(aa.alias)) = lower($1) AND aa.alias_type = $2',
      '   AND (aa.valid_from IS NULL OR aa.valid_from <= $3::timestamptz)',
      '   AND (aa.valid_to IS NULL OR aa.valid_to > $3::timestamptz)',
      '   AND NOT EXISTS (SELECT 1 FROM intel_asset_alias_retirements ar',
      '                    WHERE ar.alias_id = aa.alias_id AND ar.retired_at <= $3::timestamptz)',
      ' ORDER BY a.symbol, a.asset_id',
    ].join('\n'),
    [input.alias, input.aliasType, asOf.toISOString()],
  );
  const candidates = rows.map((row) => ({
    assetId: row.asset_id,
    symbol: row.symbol,
    name: row.name,
    chainId: row.chain_id,
    identityStatus: row.identity_status,
  }));
  if (candidates.length === 0) return { status: 'NOT_FOUND', candidates: [] };
  if (candidates.length === 1 && candidates[0]!.identityStatus === 'VERIFIED') {
    return { status: 'RESOLVED', candidates };
  }
  return { status: 'AMBIGUOUS', candidates };
}
