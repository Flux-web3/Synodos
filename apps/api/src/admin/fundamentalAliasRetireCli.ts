import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadConfig } from '../config';
import { createPool, withTransaction } from '../db/pool';

const usage =
  'usage: fundamental:asset:alias:retire --alias-id <uuid> --reason <text> --evidence <https-url>';
let args;
try {
  args = parseArgs({
    options: {
      'alias-id': { type: 'string' },
      reason: { type: 'string' },
      evidence: { type: 'string' },
    },
  }).values;
} catch {
  console.error(usage);
  process.exit(2);
}
const parsed = z
  .object({
    aliasId: z.string().uuid(),
    reason: z.string().trim().min(8).max(500),
    evidence: z
      .string()
      .url()
      .refine((url) => url.startsWith('https://'), 'Evidence must use HTTPS.'),
  })
  .safeParse({ aliasId: args['alias-id'], reason: args.reason, evidence: args.evidence });
if (!parsed.success) {
  console.error(usage);
  console.error(parsed.error.issues.map((issue) => issue.message).join('; '));
  process.exit(2);
}
let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
  if (config.APP_ENV === 'production' && !config.DATABASE_MIGRATION_URL) {
    throw new Error(
      'DATABASE_MIGRATION_URL is required to retire owner-managed asset aliases in production.',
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
    const inserted = await tx.query(
      'INSERT INTO intel_asset_alias_retirements (alias_id, retired_at, reason, evidence_url) SELECT alias_id, now(), $2, $3 FROM intel_asset_aliases WHERE alias_id = $1 ON CONFLICT (alias_id) DO NOTHING RETURNING alias_id',
      [parsed.data.aliasId, parsed.data.reason, parsed.data.evidence],
    );
    if (inserted.rowCount !== 1) {
      const exists = await tx.query(
        'SELECT 1 FROM intel_asset_alias_retirements WHERE alias_id = $1',
        [parsed.data.aliasId],
      );
      if (exists.rowCount === 0) throw new Error('Alias ID does not exist.');
      throw new Error('Alias is already retired; retirement records are immutable.');
    }
  });
  process.stdout.write(
    'Alias retirement recorded. Historical alias evidence remains append-only.\n',
  );
} catch (err) {
  const message = err instanceof Error ? err.message : 'Unknown alias retirement error.';
  console.error('alias retirement failed; transaction rolled back: ' + message.slice(0, 300));
  process.exitCode = 1;
} finally {
  await db.end();
}
