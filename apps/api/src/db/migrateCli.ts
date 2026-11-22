import { loadConfig } from '../config';
import { migrate, resolveMigrationsDir } from './migrate';
import { createPool } from './pool';

const config = loadConfig();
const db = createPool(config);
try {
  const r = await migrate(db, resolveMigrationsDir());
  console.log(JSON.stringify({ applied: r.applied, alreadyApplied: r.alreadyApplied.length }));
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
