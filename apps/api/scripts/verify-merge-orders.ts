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
 *   --data, --data-a     copies of databases with trades. Every row of every table must be unchanged, the
 *                        accounts must reconcile, and a report whose hash does not verify must be explained
 *
 * All must end with the same schema, the same access and no pending migration, and a second run must do
 * nothing. Needs DATABASE_MIGRATION_URL (a local owner connection that may create databases).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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
/** Tables that migrations and the application's start may change: no record of anything that happened. */
const NOT_HISTORY = ['schema_migrations'];
/** Every row by value, without tables and columns added since (`columns` is taken before the migrations). */
async function rowsOf(q: pg.Client, columns: Record<string, string[]>) {
  const out: Record<string, string> = {};
  for (const [t, cols] of Object.entries(columns)) {
    const { rows } = await q.query<{ h: string }>(
      `SELECT count(*) || ' ' || coalesce(md5(string_agg(h, '' ORDER BY h)), '-') AS h
         FROM (SELECT md5(x::text) COLLATE "C" AS h
                 FROM (SELECT ${cols.map(pg.escapeIdentifier).join(', ')} FROM ${pg.escapeIdentifier(t)}) x) y`,
    );
    out[t] = rows[0]!.h;
  }
  return out;
}

/**
 * What the accounts add up to, and where they do not. Exact decimals, as text. One API test ("a ledger that
 * does not reconcile is an error") adds 1 to the fees of one position: such a report counts as explained only
 * if everything about it reconciles once that 1 is taken away again.
 */
async function accounts(q: pg.Client) {
  const { rows } = await q.query<Record<string, string>>(`
    SELECT (SELECT count(*) FROM orders)::text AS orders,
           (SELECT count(*) FROM fills)::text AS fills,
           (SELECT count(*) FROM trade_reports)::text AS reports,
           (SELECT count(*) FROM market_settlements)::text AS settlements,
           (SELECT coalesce(sum(amount), 0) FROM ledger_entries)::text AS cash,
           (SELECT coalesce(-sum(amount) FILTER (WHERE entry_type = 'FEE'), 0) FROM ledger_entries)::text AS fees,
           (SELECT coalesce(sum(realized_pnl), 0) FROM ledger_entries)::text AS realized`);
  const { rows: wrong } = await q.query<{ what: string; tampered: boolean }>(`
    WITH l AS (SELECT report_id, sum(amount) AS amount, sum(realized_pnl) AS realized,
                      coalesce(-sum(amount) FILTER (WHERE entry_type = 'FEE'), 0) AS fees
                 FROM ledger_entries WHERE report_id IS NOT NULL GROUP BY 1),
         c AS (SELECT report_id, sum(realized_pnl_delta) AS v FROM market_settlements WHERE kind = 'CORRECTION' GROUP BY 1)
    SELECT 'order ' || o.id || ': filled quantity' AS what, false AS tampered
      FROM orders o LEFT JOIN fills f ON f.order_id = o.id
     GROUP BY o.id HAVING o.filled_quantity <> coalesce(sum(f.quantity), 0)
    UNION ALL
    SELECT 'report ' || p.report_id || ': position and ledger',
           l.realized = p.realized_pnl + coalesce(c.v, 0) AND l.fees = p.fees_paid - 1 AND l.amount = l.realized - p.cost_basis
      FROM positions p JOIN l USING (report_id) LEFT JOIN c USING (report_id)
     WHERE l.realized <> p.realized_pnl + coalesce(c.v, 0) OR l.fees <> p.fees_paid
        OR l.amount <> l.realized - p.cost_basis
    UNION ALL
    SELECT 'report ' || f.report_id || ': fees of fills and ledger', false
      FROM (SELECT report_id, sum(fee_total) AS fees FROM fills GROUP BY 1) f LEFT JOIN l USING (report_id)
     WHERE f.fees <> coalesce(l.fees, 0)
    UNION ALL
    SELECT 'report ' || r.id || ': order or snapshot missing', false
      FROM trade_reports r
     WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.report_id = r.id)
        OR NOT EXISTS (SELECT 1 FROM trade_report_versions v WHERE v.report_id = r.id)`);
  return {
    totals: rows[0]!,
    wrong: wrong.filter((r) => !r.tampered).map((r) => r.what),
    tampered: wrong.filter((r) => r.tampered).map((r) => `${r.what} (fees raised by 1)`),
  };
}

type Snapshot = Record<string, unknown> & { rationale?: Record<string, unknown> };
/**
 * One API test ("detects a tampered snapshot") alters two reports as the database owner. Nothing else may
 * fail. A failing report counts as explained only if undoing that alteration gives the recorded hash again:
 * the rest of it is then exactly what was recorded.
 */
async function hashes(q: pg.Client) {
  const { rows } = await q.query<{
    id: string;
    user_id: string;
    snapshot: Snapshot;
    a: string;
    b: string;
  }>(
    `SELECT r.id, r.user_id, v.snapshot, r.snapshot_hash AS a, v.snapshot_hash AS b
       FROM trade_report_versions v JOIN trade_reports r ON r.id = v.report_id ORDER BY r.id`,
  );
  const verifies = (s: unknown, r: { a: string; b: string }) =>
    verifySnapshotIntegrity(s, r.a, r.b).status === 'VERIFIED';
  const failing = rows.filter((r) => !verifies(r.snapshot, r));
  const tampered: string[] = [];
  const unexplained: string[] = [];
  for (const r of failing) {
    const { injected, ...rest } = r.snapshot;
    const summaries = rows
      .filter((o) => o.user_id === r.user_id && !failing.includes(o))
      .map((o) => o.snapshot.rationale?.summary);
    if (injected === 'added later' && verifies(rest, r))
      tampered.push(`${r.id} (injected field; verifies without it)`);
    else if (
      r.snapshot.rationale?.summary === 'rewritten after the fact' &&
      summaries.some((summary) =>
        verifies({ ...r.snapshot, rationale: { ...r.snapshot.rationale, summary } }, r),
      )
    )
      tampered.push(`${r.id} (rewritten summary; verifies with the original one)`);
    else unexplained.push(r.id);
  }
  return { verified: rows.length - failing.length, of: rows.length, tampered, unexplained };
}

/** Everything that no migration may change. */
const evidence = async (q: pg.Client, columns: Record<string, string[]>) => ({
  rows: await rowsOf(q, columns),
  accounts: await accounts(q),
  hashes: await hashes(q),
});
type Evidence = Awaited<ReturnType<typeof evidence>>;
const recorded = new Map<string, Evidence>();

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
    let before: Evidence | undefined;
    if (p.template) {
      const { rows } = await q.query<{ t: string; cols: string[] }>(
        `SELECT c.relname::text AS t, array_agg(a.attname::text ORDER BY a.attnum) AS cols
           FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relname <> ALL ($1)
          GROUP BY 1`,
        [NOT_HISTORY],
      );
      for (const r of rows) columns[r.t] = r.cols;
      before = await evidence(q, columns);
      recorded.set(p.template, before);
      const { accounts: a, hashes: h } = before;
      if (a.wrong.length) throw new Error(`does not reconcile: ${a.wrong.slice(0, 5).join('; ')}`);
      if (h.unexplained.length)
        throw new Error(
          `hash failures without explanation: ${h.unexplained.slice(0, 5).join(', ')}`,
        );
    }
    for (const d of p.dirs) {
      const ran = await migrate(pool, d);
      const again = await migrate(pool, d);
      const status = await migrationStatus(pool, d);
      if (again.applied.length > 0 || !status.upToDate)
        throw new Error('a second run was not empty');
      notes.push(`${ran.applied.length}`);
      if (!before) continue;
      const after = await evidence(q, columns);
      if (!isDeepStrictEqual(after, before)) {
        const tables = Object.keys(before.rows).filter((k) => after.rows[k] !== before.rows[k]);
        throw new Error(`recorded data changed: ${tables.join(', ') || 'accounts or hashes'}`);
      }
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
      ? `, ${Object.keys(columns).length} tables, ${before.accounts.totals.fills} fills and ${before.hashes.of} reports unchanged`
      : '';
    say(`PASS  ${p.name}  (applied ${notes.join(' + ')}${kept})`);
  } catch (e) {
    failed += 1;
    say(`FAIL  ${p.name}  ${(e as Error).message}`);
  } finally {
    pool.on('error', () => undefined); // a connection that is still closing when its database is dropped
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
const total = { fills: 0, reports: 0, verified: 0, tampered: 0, unexplained: 0 };
for (const [db, { accounts: a, hashes: h }] of [...recorded].sort()) {
  const t = a.totals;
  say(
    `DATA  ${db}: ${t.orders} orders, ${t.fills} fills, ${t.settlements} settlements, ${t.reports} reports; ` +
      `ledger ${t.cash}, fees ${t.fees}, realized ${t.realized}; ${h.verified} of ${h.of} hashes verify`,
  );
  for (const x of [...h.tampered, ...a.tampered]) say(`      altered on purpose by a test: ${x}`);
  total.fills += Number(t.fills);
  total.reports += h.of;
  total.verified += h.verified;
  total.tampered += h.tampered.length;
  total.unexplained += h.unexplained.length;
}
if (recorded.size) say(`DATA  ${recorded.size} databases: ${JSON.stringify(total)}`);
if (failed === 0) rmSync(tmp, { recursive: true });
say(`${paths.length - failed} of ${paths.length} paths agree`);
process.exit(failed ? 1 : 0);
