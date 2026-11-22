import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './pool';

const MIGRATION_LOCK_ID = 727_001; // arbitrary, stable advisory-lock key
const NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

/**
 * Apply ordered SQL migrations. Each file runs in its own transaction and is recorded with its SHA-256.
 * An already-applied migration whose content changed aborts the run: history is never silently edited.
 */
export async function migrate(db: Db, dir: string): Promise<MigrationResult> {
  const files = (await readdir(dir)).filter((f) => NAME.test(f)).sort();
  const client = await db.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations',
    );
    const known = new Map(rows.map((r) => [r.name, r.checksum]));
    for (const name of known.keys()) {
      if (!files.includes(name))
        throw new Error(`Applied migration ${name} is missing from ${dir}`);
    }
    const result: MigrationResult = { applied: [], alreadyApplied: [] };
    for (const file of files) {
      const sql = await readFile(join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const prior = known.get(file);
      if (prior) {
        if (prior !== checksum)
          throw new Error(`Migration ${file} was modified after being applied (checksum mismatch)`);
        result.alreadyApplied.push(file);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          file,
          checksum,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
      result.applied.push(file);
    }
    // Re-apply runtime-role grants every run (idempotent) so new tables and late-created roles are covered.
    const { rows: fn } = await client.query<{ f: string | null }>(
      `SELECT to_regproc('apply_app_grants') AS f`,
    );
    if (fn[0]?.f) await client.query('SELECT apply_app_grants()');
    return result;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => undefined);
    client.release();
  }
}

/** Locate apps/api/migrations from either src/db (tsx) or dist (bundled build). */
export function resolveMigrationsDir(): string {
  if (process.env.MIGRATIONS_DIR) return process.env.MIGRATIONS_DIR;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i += 1) {
    const candidate = join(dir, 'migrations');
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  throw new Error('migrations directory not found; set MIGRATIONS_DIR');
}

export interface MigrationStatus {
  upToDate: boolean;
  pending: string[];
  modified: string[];
  unknownApplied: string[];
}

/**
 * Read-only comparison of the migration files shipped with this build against the database. Used by
 * startup and readiness checks so a deployment whose migrations failed or did not run is never
 * reported healthy. Requires only SELECT on schema_migrations.
 */
export async function migrationStatus(db: Db, dir: string): Promise<MigrationStatus> {
  const files = (await readdir(dir)).filter((f) => NAME.test(f)).sort();
  let applied: { name: string; checksum: string }[] = [];
  try {
    ({ rows: applied } = await db.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations',
    ));
  } catch {
    applied = [];
  }
  const known = new Map(applied.map((r) => [r.name, r.checksum]));
  const pending: string[] = [];
  const modified: string[] = [];
  for (const file of files) {
    const sum = createHash('sha256')
      .update(await readFile(join(dir, file), 'utf8'))
      .digest('hex');
    const prior = known.get(file);
    if (!prior) pending.push(file);
    else if (prior !== sum) modified.push(file);
  }
  const unknownApplied = [...known.keys()].filter((n) => !files.includes(n));
  return {
    upToDate: !pending.length && !modified.length && !unknownApplied.length,
    pending,
    modified,
    unknownApplied,
  };
}
