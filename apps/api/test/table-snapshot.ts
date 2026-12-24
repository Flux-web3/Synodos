import type { Db } from '../src/db/pool';

/** Number of rows and a hash of the content of every table of the application. */
export async function tableSnapshot(db: Db): Promise<Map<string, string>> {
  const { rows: tables } = await db.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1`,
  );
  const out = new Map<string, string>();
  for (const { name } of tables) {
    const { rows } = await db.query<{ s: string }>(
      `SELECT count(*) || ' ' || md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS s
         FROM "${name}" t`,
    );
    out.set(name, rows[0]!.s);
  }
  return out;
}

/** Tables whose rows are not exactly the same in both snapshots. */
export const changedTables = (a: Map<string, string>, b: Map<string, string>): string[] =>
  [...new Set([...a.keys(), ...b.keys()])].filter((t) => a.get(t) !== b.get(t)).sort();
