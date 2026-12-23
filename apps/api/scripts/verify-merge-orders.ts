/**
 * Proves that two branches with migrations of their own can be merged in either order.
 *
 *   tsx scripts/verify-merge-orders.ts <base ref> <ref A> <ref B> [--data <database at base>]... [--data-a <database at A>]...
 *
 * The files come from the commits themselves (git show), never from a working copy. For every path below the
 * repository's own runner is used, on databases created and dropped here (synodos_orders_*_test):
 *
 *   new database         → A and B together
 *   base                 → A → A and B          base → B → A and B          base → A and B
 *   every earlier state of A (its migrations up to N) → A and B; the same for B
 *   --data, --data-a     copies of databases with trades; every row that existed must be unchanged
 *
 * All must end with the same schema, the same access and no pending migration, and a second run must do
 * nothing. Needs DATABASE_MIGRATION_URL (a local owner connection that may create databases).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { verifySnapshotIntegrity } from '@synodos/domain';
import { migrate, migrationStatus } from '../src/db/migrate';

const DIR = 'apps/api/migrations';
const url = new URL(process.env.DATABASE_MIGRATION_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('local databases only');
const refs: string[] = [];
const data: { db: string; at: 'base' | 'A' }[] = [];
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i]!;
  if (a.startsWith('--data'))
    data.push({ db: process.argv[(i += 1)]!, at: a === '--data' ? 'base' : 'A' });
  else refs.push(a);
}
const [base, a, b] = refs;
if (!base || !a || !b) throw new Error('usage: verify-merge-orders.ts <base> <A> <B> [--data db]');

type Files = Map<string, string>;
const git = (...args: string[]) => execFileSync('git', args, { maxBuffer: 1e8 }).toString();
const root = git('rev-parse', '--show-toplevel').trim();
const read = (ref: string): Files =>
  new Map(
    git('-C', root, 'ls-tree', '--name-only', `${ref}:${DIR}`)
      .split('\n')
      .filter((f) => f.endsWith('.sql'))
      .map((f) => [f, git('-C', root, 'show', `${ref}:${DIR}/${f}`)]),
  );
const only = { base: read(base), A: read(a), B: read(b) };
const both: Files = new Map(only.A);
for (const [f, sql] of only.B) {
  if (both.has(f) && both.get(f) !== sql) throw new Error(`${f} differs between the branches`);
  both.set(f, sql);
}
const numbers = [...both.keys()].map((f) => f.slice(0, 4));
if (new Set(numbers).size !== numbers.length) throw new Error('duplicate migration numbers');

const tmp = mkdtempSync(join(tmpdir(), 'merge-orders-'));
const dirOf = (name: string, files: Files) => {
  const d = join(tmp, name);
  mkdirSync(d);
  for (const [f, sql] of files) writeFileSync(join(d, f), sql);
  return d;
};
const all = dirOf('both', both);
const [baseDir, aDir, bDir] = [dirOf('base', only.base), dirOf('a', only.A), dirOf('b', only.B)];
/** Every state a database could have been left in by the migrations of one branch. */
const prefixes = (name: string, files: Files) => {
  const own = [...files.keys()].filter((f) => !only.base.has(f)).sort();
  return own.map((f, i) => ({
    name: `${name} up to ${f.slice(0, 4)}`,
    dir: dirOf(`${name}${i}`, new Map([...files].filter(([x]) => only.base.has(x) || x <= f))),
  }));
};
interface Path {
  name: string;
  template?: string;
  dirs: string[];
}
const paths: Path[] = [
  { name: 'new database → A+B', dirs: [all] },
  { name: 'base → A+B', dirs: [baseDir, all] },
  { name: 'base → A → A+B', dirs: [baseDir, aDir, all] },
  { name: 'base → B → A+B', dirs: [baseDir, bDir, all] },
  ...[...prefixes('A', only.A), ...prefixes('B', only.B)].map((p) => ({
    name: `${p.name} → A+B`,
    dirs: [baseDir, p.dir, all],
  })),
  ...data.flatMap(({ db, at }) =>
    at === 'A'
      ? [{ name: `${db} (at A) → A+B`, template: db, dirs: [all] }]
      : [
          { name: `${db} → A → A+B`, template: db, dirs: [aDir, all] },
          { name: `${db} → B → A+B`, template: db, dirs: [bDir, all] },
        ],
  ),
];

const at = (db: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
};
const HISTORY = [
  'trade_decisions', 'trade_reports', 'trade_report_versions', 'trade_report_events', 'orders', 'order_events',
  'fills', 'positions', 'ledger_entries', 'market_settlements', 'market_snapshots', 'user_forecasts',
]; // prettier-ignore
/** Every row by value, without columns added since (`columns` is taken before the migrations). */
async function history(q: pg.Client, columns: Record<string, string[]>) {
  const out: Record<string, string> = {};
  for (const t of HISTORY) {
    const { rows } = await q.query<{ h: string }>(
      `SELECT count(*) || ' ' || coalesce(md5(string_agg(x::text, '|' ORDER BY x::text COLLATE "C")), '-') AS h
         FROM (SELECT ${columns[t]!.map(pg.escapeIdentifier).join(', ')} FROM ${t}) x`,
    );
    out[t] = rows[0]!.h;
  }
  const { rows } = await q.query<{ snapshot: unknown; a: string; b: string }>(
    `SELECT v.snapshot, r.snapshot_hash AS a, v.snapshot_hash AS b
       FROM trade_report_versions v JOIN trade_reports r ON r.id = v.report_id`,
  );
  // Not all need to verify (a test tampers with one on purpose), but none may change its answer.
  const ok = rows.filter(
    (r) => verifySnapshotIntegrity(r.snapshot, r.a, r.b).status === 'VERIFIED',
  );
  out.verified = `${ok.length} of ${rows.length}`;
  return out;
}

const say = (line: string) => process.stdout.write(`${line}\n`);
const maint = new pg.Pool({ connectionString: at('postgres'), max: 1 });
let expected: string | undefined;
let failed = 0;
const run = async (i: number, p: Path) => {
  const db = `synodos_orders_${i}_test`;
  const id = pg.escapeIdentifier;
  await maint.query(`DROP DATABASE IF EXISTS ${id(db)} WITH (FORCE)`);
  await maint.query(`CREATE DATABASE ${id(db)}${p.template ? ` TEMPLATE ${id(p.template)}` : ''}`);
  const pool = new pg.Pool({ connectionString: at(db), max: 2 });
  const q = new pg.Client({ connectionString: at(db) });
  await q.connect();
  const notes: string[] = [];
  try {
    const columns: Record<string, string[]> = {};
    let before: Record<string, string> | undefined;
    if (p.template) {
      for (const t of HISTORY)
        columns[t] = (
          await q.query<{ c: string }>(
            `SELECT attname::text AS c FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
            [t],
          )
        ).rows.map((r) => r.c);
      before = await history(q, columns);
    }
    for (const d of p.dirs) {
      const ran = await migrate(pool, d);
      const again = await migrate(pool, d);
      const status = await migrationStatus(pool, d);
      if (again.applied.length > 0 || !status.upToDate)
        throw new Error('a second run was not empty');
      notes.push(`${ran.applied.length}`);
      if (before && JSON.stringify(await history(q, columns)) !== JSON.stringify(before))
        throw new Error('recorded trades changed');
    }
    // Structure and access. Column order inside a table is part of it.
    const dump = execFileSync('pg_dump', ['--schema-only', '--no-comments', at(db)], {
      maxBuffer: 1e8,
    })
      .toString()
      .replace(/^\\(un)?restrict .*$/gm, '');
    expected ??= dump;
    if (dump !== expected) {
      writeFileSync(join(tmp, 'expected.sql'), expected);
      writeFileSync(join(tmp, 'actual.sql'), dump);
      throw new Error(`schema or access differs: ${tmp}/expected.sql and actual.sql`);
    }
    const kept = before
      ? `, ${before.fills!.split(' ')[0]} fills and ${before.verified} report hashes unchanged`
      : '';
    say(`PASS  ${p.name}  (applied ${notes.join(' + ')}${kept})`);
  } catch (e) {
    failed += 1;
    say(`FAIL  ${p.name}  ${(e as Error).message}`);
  } finally {
    await q.end();
    await pool.end();
    await maint.query(`DROP DATABASE IF EXISTS ${id(db)} WITH (FORCE)`);
  }
};
await run(0, paths[0]!); // the schema that all others are compared with
const queue = [...paths.entries()].slice(1);
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await run(...next);
  }),
);
await maint.end();
if (failed === 0) rmSync(tmp, { recursive: true });
say(`${paths.length - failed} of ${paths.length} paths agree`);
process.exit(failed ? 1 : 0);
