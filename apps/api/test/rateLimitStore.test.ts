import { createHash } from 'node:crypto';
import type { FastifyRateLimitStore } from '@fastify/rate-limit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPgRateLimitStore, hitBucket } from '../src/db/rateLimitStore';
import { adminPool, count, makeApp, type TestContext } from './helpers';

const login = (app: TestContext['app'], ip: string) =>
  app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { email: 'nobody@example.com', password: 'whatever long pw' },
    headers: {
      'x-synodos-csrf': '1',
      'x-synodos-proxy-auth': 'k'.repeat(40),
      'x-synodos-client-ip': ip,
    },
  });
const env = (store: 'memory' | 'postgres') => ({
  AUTH_RATE_LIMIT_PER_MINUTE: '3',
  INTERNAL_PROXY_SECRET: 'k'.repeat(40),
  RATE_LIMIT_STORE: store,
});

function incr(store: FastifyRateLimitStore, key: string, windowMs: number) {
  return new Promise<{ current: number; ttl: number }>((resolve, reject) =>
    store.incr(key, (err, res) => (err ? reject(err) : resolve(res!)), windowMs, 0),
  );
}

let t: TestContext;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());
// Any slot can hold hits of an earlier test or file, so every test starts from empty counters.
beforeEach(async () => {
  const admin = adminPool();
  await admin.query('DELETE FROM rate_limit_slots').finally(() => admin.end());
});

/** A store bound to a unique route so tests never share buckets with each other or the app. */
function store(name: string) {
  const Store = createPgRateLimitStore(t.db);
  return new Store({} as never).child({
    routeInfo: { method: 'TEST', url: `/${name}-${Date.now()}-${Math.random()}` },
  } as never);
}

describe('shared (PostgreSQL) rate-limit store', () => {
  it('two API instances share one budget; the in-memory store does not (why serverless needs it)', async () => {
    const ip = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
    const [a, b] = [
      await makeApp({ env: env('postgres') }),
      await makeApp({ env: env('postgres') }),
    ];
    try {
      const codes = [];
      for (const app of [a, b, a, b, a]) codes.push((await login(app.app, ip)).statusCode);
      expect(codes).toEqual([401, 401, 401, 429, 429]); // limit 3 across BOTH instances
    } finally {
      await a.close();
      await b.close();
    }
    const [m1, m2] = [await makeApp({ env: env('memory') }), await makeApp({ env: env('memory') })];
    try {
      const codes = [];
      for (const app of [m1, m2, m1, m2, m1, m2]) codes.push((await login(app.app, ip)).statusCode);
      expect(codes).toEqual([401, 401, 401, 401, 401, 401]); // 6 attempts, no limit hit: per-instance counters
    } finally {
      await m1.close();
      await m2.close();
    }
  });

  it('increments are atomic under concurrency: N parallel hits yield exactly 1..N', async () => {
    const s = store('atomic');
    const results = await Promise.all(
      Array.from({ length: 25 }, () => incr(s, '203.0.113.1', 60_000)),
    );
    expect(results.map((r) => r.current).sort((x, y) => x - y)).toEqual(
      Array.from({ length: 25 }, (_, i) => i + 1),
    );
    expect(results.every((r) => r.ttl > 0 && r.ttl <= 60_000)).toBe(true);
  });

  it('a window expires on the database clock and restarts at 1', async () => {
    const s = store('window');
    expect((await incr(s, '203.0.113.2', 300)).current).toBe(1);
    expect((await incr(s, '203.0.113.2', 300)).current).toBe(2);
    await new Promise((r) => setTimeout(r, 400));
    expect((await incr(s, '203.0.113.2', 300)).current).toBe(1);
  });

  it('stores only a bucket hash, never the raw client key', async () => {
    const s = store('privacy');
    await incr(s, '203.0.113.77', 60_000);
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM rate_limit_slots WHERE bucket_key LIKE '%203.0.113.77%'`,
      ),
    ).toBe(0);
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM rate_limit_slots WHERE bucket_key !~ '^[0-9a-f]{64}$'`,
      ),
    ).toBe(0);
  });

  it('a slot collision during a live window shares the counter (stricter, never weaker)', async () => {
    const route = `TEST /collision-${Date.now()}`;
    const slotOf = (key: string) =>
      createHash('sha256').update(`${route}|${key}`).digest().readUInt16BE(0);
    const first = 'collide-0';
    let second = '';
    for (let i = 1; !second; i += 1)
      if (slotOf(`collide-${i}`) === slotOf(first)) second = `collide-${i}`;
    const Store = createPgRateLimitStore(t.db);
    const s = new Store({} as never).child({
      routeInfo: { method: 'TEST', url: route.slice(5) },
    } as never);
    await incr(s, first, 60_000);
    await incr(s, first, 60_000);
    expect((await incr(s, second, 60_000)).current).toBe(3);
  });

  it('a database failure is reported as an error (the plugin rejects the request), never as "allowed"', async () => {
    const { createPool } = await import('../src/db/pool');
    const { testConfig } = await import('./env');
    const dead = createPool(testConfig());
    await dead.end();
    const Store = createPgRateLimitStore(dead);
    const s = new Store({} as never).child({
      routeInfo: { method: 'TEST', url: '/dead' },
    } as never);
    await expect(incr(s, '203.0.113.3', 60_000)).rejects.toThrow();
  });

  it('the runtime role can count but cannot delete, truncate or re-key slots', async () => {
    const denied = (sql: string) => expect(t.db.query(sql)).rejects.toThrow(/permission denied/);
    await denied('DELETE FROM rate_limit_slots WHERE false');
    await denied('TRUNCATE rate_limit_slots');
    await denied('UPDATE rate_limit_slots SET slot = slot WHERE false');
    const admin = adminPool();
    try {
      await expect(
        admin.query(`INSERT INTO rate_limit_slots VALUES (65536, repeat('a', 64), 1, now())`),
      ).rejects.toThrow(/check constraint/); // bounded slot range, enforced by the database
    } finally {
      await admin.end();
    }
  });
});

describe('slot collisions between buckets with different windows', () => {
  /** Finds a key whose bucket shares a slot with (`scope`, `key`): ~65k hashes, a few ms. */
  function collidingKey(scope: string, key: string, otherScope: string): string {
    const slotOf = (sc: string, k: string) =>
      createHash('sha256').update(`${sc}|${k}`).digest().readUInt16BE(0);
    const target = slotOf(scope, key);
    for (let i = 0; i < 5_000_000; i += 1)
      if (slotOf(otherScope, `k${i}`) === target) return `k${i}`;
    throw new Error('no collision found');
  }

  it('a long-window bucket colliding with a short-window bucket keeps its count for its own window', async () => {
    const run = `${Date.now()}-${Math.random()}`;
    const longScope = `test-long-${run}`;
    const shortScope = `test-short-${run}`;
    const shortKey = collidingKey(longScope, 'victim', shortScope);
    const admin = adminPool();
    try {
      const slot = createHash('sha256').update(`${longScope}|victim`).digest().readUInt16BE(0);
      await admin.query('DELETE FROM rate_limit_slots WHERE slot = $1', [slot]);
      // The short bucket opens the slot with a 300 ms window …
      expect((await hitBucket(t.db, shortScope, shortKey, 300)).current).toBe(1);
      // … then the long bucket (60 s window) counts into it, extending the window to its own length.
      expect((await hitBucket(t.db, longScope, 'victim', 60_000)).current).toBe(2);
      const third = await hitBucket(t.db, longScope, 'victim', 60_000);
      expect(third.current).toBe(3);
      expect(third.ttlMs).toBeGreaterThan(55_000);
      await new Promise((r) => setTimeout(r, 450));
      // After the short window would have ended, the long bucket's count is still there (not reset).
      const later = await hitBucket(t.db, longScope, 'victim', 60_000);
      expect(later.current).toBe(4);
      expect(later.ttlMs).toBeGreaterThan(55_000);
    } finally {
      await admin.end();
    }
  });
});
