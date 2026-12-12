import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { enqueueFundamentalSource } from '../intel/eventIngestion';
import { assertSourceAdapterEligible } from '../intel/fundamentalEvents';
import { createPublicOfficialFundamentalAdapters } from '../intel/publicOfficialAdapters';

const [sourceId, batchSizeRaw] = process.argv.slice(2);
const batchSize = batchSizeRaw === undefined ? 50 : Number(batchSizeRaw);
if (!sourceId || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
  console.error('usage: fundamental:scan <source-id> [batch-size 1-50]');
  process.exit(2);
}

const config = loadConfig();
const db = createPool(config);
try {
  const adapter = createPublicOfficialFundamentalAdapters().find(
    (candidate) => candidate.sourceId === sourceId,
  );
  if (!adapter) throw new Error('Unknown public official fundamental source ID.');
  const eligible = await assertSourceAdapterEligible(db, sourceId, adapter.mode, new Date());
  const scanId = new Date().toISOString();
  const enqueued = await enqueueFundamentalSource(db, sourceId, new Date(), {
    scanId,
    batchSize,
    correlationId: 'fundamental-manual:' + sourceId,
  });
  process.stdout.write(
    JSON.stringify({
      sourceId,
      sourceClass: eligible.sourceClass,
      rightsVersion: eligible.rightsVersion,
      enqueued,
      scanId,
      batchSize,
      message: enqueued
        ? 'Initial scan queued; subsequent scans follow the adapter poll interval.'
        : 'This scan is already queued.',
    }) + '\n',
  );
} catch (err) {
  const message = err instanceof Error ? err.message : 'Unknown fundamental scan error.';
  console.error('fundamental scan was not queued: ' + message);
  process.exitCode = 1;
} finally {
  await db.end();
}
