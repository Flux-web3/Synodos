import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/pool';
import {
  GATE_ATTEMPT_LIMITS,
  GATE_ATTEMPT_PATH,
  resetGateAttempts,
} from '../src/http/stagingGateRoutes';
import { adminPool, count, makeApp, type TestContext } from './helpers';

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
// The global bucket is shared by design, and any slot can hold hits of an earlier test or file, so every
// test starts from empty counters (test files run one after another).
beforeEach(async () => {
  await admin.query('DELETE FROM rate_limit_slots');
});

/**
 * A client that shares its slot with no other bucket of this file. Two clients in one slot share the
 * counter by design (stricter, never weaker), and a random address met such a slot by chance.
 */
const usedSlots = new Set([
  slotOf('staging-gate|global', 'all'),
  slotOf('staging-gate|client', 'shared'),
]);
let nextIp = 0;
const uniqueIp = (): string => {
  for (;;) {
    const ip = `198.18.${nextIp >> 8}.${nextIp & 255}`;
    nextIp += 1;
    const slot = slotOf('staging-gate|client', ip);
    if (usedSlots.has(slot)) continue;
    usedSlots.add(slot);
    return ip;
  }
};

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

  it('one client over its own limit cannot drain the global budget for everyone else', async () => {
    const noisy = uniqueIp();
    for (let i = 0; i < 30; i += 1) await attempt(i % 2 ? a : b, noisy);
    // Only its first 5 attempts counted globally, so 15 other clients still get in.
    const others = [];
    for (let i = 0; i < 15; i += 1)
      others.push((await attempt(i % 2 ? a : b, uniqueIp())).json().allowed);
    expect(others.every(Boolean)).toBe(true);
    expect((await attempt(a, uniqueIp())).json().allowed).toBe(false); // the 21st counted attempt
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

  it('concurrent attempts across instances never exceed the per-client limit (atomic upsert)', async () => {
    const ip = uniqueIp();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => attempt(i % 2 ? a : b, ip).then((r) => r.json())),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(GATE_ATTEMPT_LIMITS.perClient);
  });

  it('operator reset ends the live windows (global, shared and named clients) and is audited', async () => {
    const ip = uniqueIp();
    for (let i = 0; i < 6; i += 1) await attempt(a, ip);
    expect((await attempt(b, ip)).json().allowed).toBe(false);
    const before = await count(
      admin,
      "SELECT count(*) AS n FROM audit_events WHERE action = 'staging_gate.attempts_reset_by_operator'",
    );
    // Runs as the RUNTIME role (the CLI's credential), using only its existing grants.
    const { windowsEnded } = await resetGateAttempts(a.db, [ip]);
    expect(windowsEnded).toBeGreaterThanOrEqual(2); // global + this client
    expect((await attempt(b, ip)).json().allowed).toBe(true);
    const rows = await admin.query<{ metadata: Record<string, unknown>; actor_type: string }>(
      `SELECT metadata, actor_type FROM audit_events
        WHERE action = 'staging_gate.attempts_reset_by_operator' ORDER BY id DESC LIMIT 1`,
    );
    expect(
      await count(
        admin,
        "SELECT count(*) AS n FROM audit_events WHERE action = 'staging_gate.attempts_reset_by_operator'",
      ),
    ).toBe(before + 1);
    expect(rows.rows[0]!.actor_type).toBe('SYSTEM');
    // Counts only: the client IP is not stored in the audit trail.
    expect(JSON.stringify(rows.rows[0]!.metadata)).not.toContain(ip);
    expect(rows.rows[0]!.metadata).toMatchObject({ clientIpsGiven: 1 });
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
