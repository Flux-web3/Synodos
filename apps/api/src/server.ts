import { buildApp } from './app';
import { loadConfig } from './config';
import { migrate, resolveMigrationsDir } from './db/migrate';
import { createPool } from './db/pool';
import { syncReferenceData } from './trading/referenceData';

const config = loadConfig();
const db = createPool(config);

// Local/test apply migrations automatically; deployed environments run `db:migrate` as a release step.
if (config.APP_ENV === 'local' || config.APP_ENV === 'test')
  await migrate(db, resolveMigrationsDir());
await syncReferenceData(db);

const app = await buildApp({ config, db });

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  try {
    await app.close();
    await db.end();
  } finally {
    clearTimeout(force);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.HOST, port: config.PORT });
