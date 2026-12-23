import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { PoolClient } from 'pg';
import { buildApp, type AppDeps } from '../src/app';
import { createPool, type Db } from '../src/db/pool';
import { MemoryMailer } from '../src/mail/mailer';
import { TEST_ADMIN_DATABASE_URL, testConfig } from './env';

export const FIXED_NOW = new Date('2026-11-22T12:00:30Z');

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  mailer: MemoryMailer;
  close: () => Promise<void>;
}

export async function makeApp(
  overrides: Partial<AppDeps> & { env?: Record<string, string> } = {},
): Promise<TestContext> {
  const config = testConfig(overrides.env);
  const db = createPool(config);
  const mailer = new MemoryMailer();
  const app = await buildApp({ config, db, mailer, now: () => FIXED_NOW, ...overrides });
  await app.ready();
  return {
    app,
    db,
    mailer,
    close: async () => {
      await app.close();
      await db.end();
    },
  };
}

/** Minimal browser-like client: keeps the session cookie and sends the CSRF header. */
export class Client {
  cookie: string | null = null;
  constructor(private readonly app: FastifyInstance) {}

  async req(
    method: InjectOptions['method'],
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) {
    const headers: Record<string, string> = {
      'x-synodos-csrf': '1',
      origin: 'http://localhost:3000',
      ...extraHeaders,
    };
    if (this.cookie) headers.cookie = this.cookie;
    const res = await this.app.inject({
      method,
      url,
      payload: body as InjectOptions['payload'],
      headers,
    });
    const set = res.headers['set-cookie'];
    const first = Array.isArray(set) ? set[0] : set;
    if (first) {
      const pair = first.split(';')[0]!;
      this.cookie = pair.endsWith('=') ? null : pair;
    }
    return res;
  }
  get(url: string) {
    return this.req('GET', url);
  }
  post(url: string, body?: unknown, h?: Record<string, string>) {
    return this.req('POST', url, body ?? {}, h);
  }
  put(url: string, body?: unknown) {
    return this.req('PUT', url, body ?? {});
  }
}

export const PASSWORD = 'correct horse battery staple';

export async function registeredClient(
  app: FastifyInstance,
): Promise<{ client: Client; userId: string; email: string }> {
  const client = new Client(app);
  const email = `user-${randomUUID()}@example.com`;
  const res = await client.post('/auth/register', { email, password: PASSWORD });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.body}`);
  return { client, userId: res.json().user.id, email };
}

export function probabilityEntry(overrides: Record<string, unknown> = {}) {
  return {
    engine: 'PROBABILITY',
    tradeType: 'PROBABILITY_VALUE',
    marketId: 'mock-arvenia-election-2027',
    outcomeId: 'yes',
    quantity: '100',
    limitPrice: '0.50',
    timeInForce: 'IOC',
    idempotencyKey: randomUUID(),
    probability: {
      value: '0.60',
      source: 'USER_ESTIMATE',
      uncertaintyLow: '0.50',
      uncertaintyHigh: '0.70',
    },
    scalp: null,
    rationale: {
      summary: 'Coalition instability raises snap-election odds.',
      reasonsFor: ['Coalition partner threatened exit'],
      reasonsAgainst: ['Government retains majority'],
      assumptions: ['Fictional scenario'],
      uncertainties: ['Timing of any vote'],
      confidence: 'MEDIUM',
      entryConditions: 'Net edge ≥ 0.01 per contract after fees',
      exitConditions: 'Exit if the coalition agreement is reaffirmed',
      stopConditions: 'Exit if price falls below 0.30',
      evidence: [
        {
          title: 'Fictional gazette report',
          url: 'https://example.com/gazette',
          publisher: 'Gazette',
          publishedAt: null,
          retrievedAt: '2026-11-22T10:00:00Z',
          stance: 'SUPPORTS',
          note: 'Coalition tension',
        },
      ],
    },
    ...overrides,
  };
}

export function exitRequest(overrides: Record<string, unknown> = {}) {
  return {
    reason: 'USER_ACTION',
    quantity: null,
    limitPrice: '0.01',
    timeInForce: 'IOC',
    idempotencyKey: randomUUID(),
    note: 'test exit',
    ...overrides,
  };
}

/**
 * Fixture only: write rows as an older version left them, with the append-only and allocation guards of these
 * tables off, in one transaction. Uses what the owner of a table may do. `session_replication_role` would need
 * a superuser, which managed providers do not give (and CI tests with owners like theirs).
 */
export async function withoutGuards(
  db: Db,
  tables: string[],
  write: (c: PoolClient) => Promise<unknown>,
): Promise<void> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    for (const t of tables) await c.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
    await write(c);
    for (const t of tables) await c.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export async function count(db: Db, sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await db.query<{ n: string }>(sql, params);
  return Number(rows[0]!.n);
}

/** Owner-privileged pool for fixtures that deliberately exceed runtime privileges (tamper tests). */
export function adminPool(): Db {
  return createPool(testConfig({ DATABASE_URL: TEST_ADMIN_DATABASE_URL }));
}
