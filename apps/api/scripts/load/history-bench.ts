/**
 * Time of the pages that read a whole portfolio: breakdown, first history page and complete export.
 *
 *   TEST_DATABASE_URL=… TEST_ADMIN_DATABASE_URL=… tsx scripts/load/history-bench.ts [samples] > result.json
 *
 * Needs the database that `vitest run test/history.test.ts` leaves behind (portfolios of 1,000 to 2,500
 * reports). It is copied, every report gets two fills by different simulator versions, as after an upgrade,
 * and the copy is dropped at the end. Requests run one at a time, in process, without a network. SYNTHETIC data
 * on one machine: a baseline to compare versions with, not a capacity.
 */
import { execFileSync } from 'node:child_process';
import { cpus } from 'node:os';
import pg from 'pg';
import { TEST_ADMIN_DATABASE_URL, TEST_DATABASE_URL } from '../../test/env';
import { Client, FIXED_NOW, makeApp, PASSWORD } from '../../test/helpers';

const samples = Number(process.argv[2] ?? 40);
const named = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = u.pathname.replace(/_test$/, `_${name}_test`);
  if (!['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('local databases only');
  return u.toString();
};
const id = (url: string) => pg.escapeIdentifier(new URL(url).pathname.slice(1));
const maint = new URL(TEST_ADMIN_DATABASE_URL);
maint.pathname = '/postgres';
const m = new pg.Client({ connectionString: maint.toString() });
await m.connect();
const copy = named(TEST_ADMIN_DATABASE_URL, 'historybench');
await m.query(`DROP DATABASE IF EXISTS ${id(copy)} WITH (FORCE)`);
await m.query(
  `CREATE DATABASE ${id(copy)} TEMPLATE ${id(named(TEST_ADMIN_DATABASE_URL, 'history'))}`,
);
await m.query(
  `GRANT CONNECT ON DATABASE ${id(copy)} TO ${pg.escapeIdentifier(new URL(TEST_DATABASE_URL).username)}`,
);

const q = new pg.Client({ connectionString: copy });
await q.connect();
await q.query('SET session_replication_role = replica'); // these fills belong to no order
await q.query(
  `INSERT INTO fills (order_id, report_id, user_id, sequence, side, price, quantity, liquidity, fees, fee_total,
                      simulated, fill_model_version, book_snapshot_id)
   SELECT gen_random_uuid(), r.id, r.user_id, 50 + k, 'BUY', 0.5, 0.0000000001, 'TAKER', '[]', 0, true,
          'paper-book-walk-v' || (1 + k), 'bench'
     FROM trade_reports r, generate_series(1, 2) k`,
);
await q.query('ANALYZE');
const { rows: users } = await q.query<{ email: string; reports: number }>(
  `SELECT u.email, count(*)::int AS reports FROM users u JOIN trade_reports r ON r.user_id = u.id
    GROUP BY u.id HAVING count(*) >= 1000 ORDER BY 2`,
);
const { rows: size } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM fills');

const t = await makeApp({
  now: () => FIXED_NOW,
  env: { DATABASE_URL: named(TEST_DATABASE_URL, 'historybench') },
});
const results: Record<string, Record<string, { p50: number; p95: number }>> = {};
for (const u of [users[0]!, users.at(-1)!]) {
  const c = new Client(t.app);
  const login = await c.post('/auth/login', { email: u.email, password: PASSWORD });
  if (login.statusCode !== 200) throw new Error(login.body);
  const times: Record<string, number[]> = {};
  for (let i = -3; i < samples; i += 1)
    for (const url of ['/portfolio?breakdown=true', '/reports?limit=50', '/reports/export.csv']) {
      const start = performance.now();
      const r = await c.get(url);
      if (r.statusCode !== 200) throw new Error(`${url}: ${r.body.slice(0, 200)}`);
      if (i >= 0) (times[url] ??= []).push(performance.now() - start);
    }
  results[u.reports] = Object.fromEntries(
    Object.entries(times).map(([url, ts]) => {
      ts.sort((a, b) => a - b);
      const at = (p: number) => Math.round(ts[Math.ceil(p * ts.length) - 1]! * 10) / 10;
      return [url, { p50: at(0.5), p95: at(0.95) }];
    }),
  );
}
await t.close();
await q.end();
await m.query(`DROP DATABASE IF EXISTS ${id(copy)} WITH (FORCE)`);
await m.end();
process.stdout.write(
  `${JSON.stringify(
    {
      commit: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(),
      dataClass: 'SYNTHETIC',
      machine: { node: process.version, cpus: cpus().length },
      samples,
      fillsInDatabase: size[0]!.n,
      msByReports: results,
    },
    null,
    2,
  )}\n`,
);
