import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/pool';
import { GATE_ATTEMPT_LIMITS, GATE_ATTEMPT_PATH } from '../src/http/stagingGateRoutes';
import { adminPool, makeApp, type TestContext } from './helpers';

const PROXY = 'p'.repeat(40);
const ENV = { INTERNAL_PROXY_SECRET: PROXY, RATE_LIMIT_STORE: 'postgres' };

const attempt = (t: TestContext, ip?: string) =>
  t.app.inject({
    method: 'POST',
    url: GATE_ATTEMPT_PATH,
    payload: {},
    headers: {
      'x-synodos-csrf': '1',
      'x-synodos-proxy-auth': PROXY,
      ...(ip ? { 'x-synodos-client-ip': ip } : {}),
    },
  });

/** The slot a gate bucket hashes to (same derivation as hitBucket). */
function slotOf(scope: string, key: string): number {
  return createHash('sha256').update(`${scope}|${key}`).digest().readUInt16BE(0);
}

let admin: Db;
let a: TestContext;
let b: TestContext;
beforeAll(async () => {
  admin = adminPool();
  // Two independent API instances on one database: the serverless shape (several warm instances).
  a = await makeApp({ env: ENV });
  b = await makeApp({ env: ENV });
});
afterAll(async () => {
  await a.close();
  await b.close();
  await admin.end();
});
// The global bucket is shared by design, so every test starts from an empty one.
beforeEach(async () => {
  await admin.query('DELETE FROM rate_limit_slots WHERE slot = ANY($1)', [
    [slotOf('staging-gate|global', 'all'), slotOf('staging-gate|client', 'shared')],
  ]);
});

const uniqueIp = () =>
  `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

describe('staging gate: shared (cross-instance) attempt counter', () => {
  it('allows 5 attempts per client across BOTH instances, then refuses with a bounded wait', async () => {
    const ip = uniqueIp();
    const results = [];
    for (const t of [a, b, a, b, a, b, a]) results.push((await attempt(t, ip)).json());
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, true, true, false, false]);
    const wait = results[5].retryAfterSeconds;
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(GATE_ATTEMPT_LIMITS.windowMs / 1000);
    // The answer carries no counts or key material.
    expect(Object.keys(results[0]).sort()).toEqual(['allowed', 'retryAfterSeconds']);
  });

  it('caps all clients together at 20 per window (an attacker rotating IPs gains nothing)', async () => {
    const allowed = [];
    for (let i = 0; i < 22; i += 1)
      allowed.push((await attempt(i % 2 ? a : b, uniqueIp())).json().allowed);
    expect(allowed.filter(Boolean)).toHaveLength(20);
    expect(allowed.slice(20)).toEqual([false, false]);
  });

  it('without a trusted client IP every caller shares one client bucket (stricter, never weaker)', async () => {
    const allowed = [];
    for (let i = 0; i < 6; i += 1) allowed.push((await attempt(i % 2 ? a : b)).json().allowed);
    expect(allowed).toEqual([true, true, true, true, true, false]);
  });

  it('a client IP is honoured only on proxy-authenticated requests', async () => {
    const res = await a.app.inject({
      method: 'POST',
      url: GATE_ATTEMPT_PATH,
      payload: {},
      headers: { 'x-synodos-csrf': '1', 'x-synodos-client-ip': uniqueIp() },
    });
    expect(res.statusCode).toBe(403);
  });

  it('requires the CSRF header like every other state-changing route', async () => {
    const res = await a.app.inject({
      method: 'POST',
      url: GATE_ATTEMPT_PATH,
      payload: {},
      headers: { 'x-synodos-proxy-auth': PROXY },
    });
    expect(res.statusCode).toBe(403);
  });

  it('fails closed: a database error is a 5xx, never an "allowed"', async () => {
    const broken = await makeApp({
      env: ENV,
      db: { query: () => Promise.reject(new Error('database down')) } as unknown as Db,
    });
    try {
      const res = await attempt(broken, uniqueIp());
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
      expect(res.body).not.toContain('"allowed":true');
    } finally {
      await broken.close();
    }
  });
});
