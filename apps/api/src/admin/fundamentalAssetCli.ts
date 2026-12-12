import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadConfig } from '../config';
import { createPool, withTransaction } from '../db/pool';
import { ASSET_ALIAS_TYPES } from '../intel/assetRegistry';

const Alias = z.enum(ASSET_ALIAS_TYPES);
const usage =
  'usage: fundamental:asset:register --id <canonical-id> --symbol <ticker> --name <name> --evidence <https-url> --chain <chain-id> [--contract <address>] [--alias TYPE=value ...] [--source-id <source-id>]';
let args;
try {
  args = parseArgs({
    options: {
      id: { type: 'string' },
      symbol: { type: 'string' },
      name: { type: 'string' },
      evidence: { type: 'string' },
      chain: { type: 'string' },
      contract: { type: 'string' },
      alias: { type: 'string', multiple: true },
      'source-id': { type: 'string' },
    },
  }).values;
} catch {
  console.error(usage);
  process.exit(2);
}

const parsed = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u),
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[A-Za-z0-9._-]+$/u),
    name: z.string().trim().min(1).max(160),
    evidence: z
      .string()
      .url()
      .refine((url) => url.startsWith('https://'), 'Evidence must use HTTPS.'),
    chain: z.string().trim().min(1).max(80),
    contract: z.string().trim().min(1).max(160).optional(),
    aliases: z.array(z.string().trim().min(3).max(240)).max(100).default([]),
    sourceId: z.string().trim().min(2).max(80).optional(),
  })
  .safeParse({
    id: args.id,
    symbol: args.symbol,
    name: args.name,
    evidence: args.evidence,
    chain: args.chain,
    contract: args.contract,
    aliases: args.alias ?? [],
    sourceId: args['source-id'],
  });
if (!parsed.success) {
  console.error(usage);
  console.error(parsed.error.issues.map((issue) => issue.message).join('; '));
  process.exit(2);
}
const input = parsed.data;
const aliasInputs = [
  'TICKER=' + input.symbol,
  'NAME=' + input.name,
  ...(input.contract ? ['CONTRACT=' + input.contract] : []),
  ...input.aliases,
].map((item) => {
  const eq = item.indexOf('=');
  if (eq < 1) throw new Error('Each --alias must be TYPE=value.');
  return { type: Alias.parse(item.slice(0, eq)), value: item.slice(eq + 1).trim() };
});
const dedupedAliases = [
  ...new Map(
    aliasInputs.map((alias) => [alias.type + ':' + alias.value.toLowerCase(), alias]),
  ).values(),
];
if (dedupedAliases.some((alias) => alias.value.length < 1 || alias.value.length > 160)) {
  console.error('Alias values must be between 1 and 160 characters.');
  process.exit(2);
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
  if (config.APP_ENV === 'production' && !config.DATABASE_MIGRATION_URL) {
    throw new Error(
      'DATABASE_MIGRATION_URL is required to register owner-managed asset identities in production.',
    );
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Configuration failed.');
  process.exit(2);
}
const db = createPool({
  ...config,
  DATABASE_URL: config.DATABASE_MIGRATION_URL ?? config.DATABASE_URL,
});
try {
  await withTransaction(db, async (tx) => {
    await tx.query(
      'INSERT INTO intel_assets (asset_id, symbol, name, chain_id, contract_address, identity_status, identity_evidence) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        input.id,
        input.symbol.toUpperCase(),
        input.name,
        input.chain,
        input.contract ?? null,
        'VERIFIED',
        input.evidence,
      ],
    );
    for (const alias of dedupedAliases) {
      await tx.query(
        'INSERT INTO intel_asset_aliases (alias_id, asset_id, alias, alias_type, source_id, valid_from) VALUES ($1,$2,$3,$4,$5,now())',
        [randomUUID(), input.id, alias.value, alias.type, input.sourceId ?? null],
      );
    }
  });
  process.stdout.write(
    JSON.stringify({
      assetId: input.id,
      symbol: input.symbol.toUpperCase(),
      name: input.name,
      chainId: input.chain,
      contractAddress: input.contract ?? null,
      identityStatus: 'VERIFIED',
      aliasesCreated: dedupedAliases.length,
      message:
        'Verified identity recorded. Alias resolution still abstains when an alias maps to multiple canonical assets.',
    }) + '\n',
  );
} catch (err) {
  const message = err instanceof Error ? err.message : 'Unknown asset registration error.';
  console.error('asset registration failed; transaction rolled back: ' + message.slice(0, 300));
  process.exitCode = 1;
} finally {
  await db.end();
}
