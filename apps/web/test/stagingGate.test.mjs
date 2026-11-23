// Unit tests for the staging access gate (node --test; Node strips the TypeScript types).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  accessCookieHeader,
  createAttemptLimiter,
  gateConfig,
  isForwardableApiPath,
  isGateExempt,
  issueAccessToken,
  OVERFLOW_KEY,
  secretMatches,
  sharedAttemptVerdict,
  STAGING_ACCESS_COOKIE,
  STAGING_ACCESS_TTL_SECONDS,
  stripAccessCookie,
  verifyAccessToken,
} from '../src/lib/stagingGate.ts';

// Test keys are generated per run (never committed literals).
const SECRET = randomBytes(32).toString('base64url');
const OTHER = randomBytes(32).toString('base64url');
const ENV = { APP_ENV: 'staging', STAGING_ACCESS_SECRET: SECRET, WEB_ORIGIN: 'https://s.example' };
const NOW = 1_800_000_000;

test('the gate is off outside staging, on with valid config, and fails closed otherwise', () => {
  for (const env of ['local', 'test', 'production', undefined])
    assert.equal(gateConfig({ APP_ENV: env }).mode, 'off');
  assert.equal(gateConfig(ENV).mode, 'on');
  for (const bad of [
    { ...ENV, STAGING_ACCESS_SECRET: undefined },
    { ...ENV, STAGING_ACCESS_SECRET: 'short' },
    { ...ENV, STAGING_ACCESS_SECRET: 'ab'.repeat(30) },
    { ...ENV, INTERNAL_PROXY_SECRET: SECRET },
    { ...ENV, WEB_ORIGIN: undefined },
    { ...ENV, WEB_ORIGIN: 'not a url' },
  ])
    assert.equal(gateConfig(bad).mode, 'misconfigured');
  // A misconfiguration report never contains the secret value.
  const m = gateConfig({ ...ENV, INTERNAL_PROXY_SECRET: SECRET });
  assert.ok(!JSON.stringify(m).includes(SECRET));
});

test('only the access page, its form target, the readiness probe and the bearer-authenticated trigger are exempt', () => {
  for (const p of [
    '/staging-access',
    '/staging-access/session',
    '/api/health/ready',
    '/api/internal/reconcile',
  ])
    assert.equal(isGateExempt(p), true, p);
  for (const p of [
    '/',
    '/login',
    '/register',
    '/forgot-password',
    '/reset-password',
    '/dashboard',
    '/api/health',
    '/api/auth/register',
    '/api/health/ready/',
    '/staging-access/../login',
    '/staging-access/other',
  ])
    assert.equal(isGateExempt(p), false, p);
});

test('a token issued with the secret verifies until it expires', async () => {
  const t = await issueAccessToken(SECRET, NOW);
  assert.equal(await verifyAccessToken(SECRET, t, NOW), true);
  assert.equal(await verifyAccessToken(SECRET, t, NOW + STAGING_ACCESS_TTL_SECONDS - 1), true);
  assert.equal(await verifyAccessToken(SECRET, t, NOW + STAGING_ACCESS_TTL_SECONDS), false); // expired
});

test('tampered, foreign, malformed and over-long-lived tokens are rejected', async () => {
  const t = await issueAccessToken(SECRET, NOW);
  const [v, exp, nonce, mac] = t.split('.');
  const flip = (s) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  const cases = [
    `${v}.${exp}.${nonce}.${flip(mac)}`, // MAC altered
    `${v}.${Number(exp) + 60}.${nonce}.${mac}`, // expiry extended without re-signing
    `${v}.${exp}.${flip(nonce)}.${mac}`, // nonce altered
    `v2.${exp}.${nonce}.${mac}`,
    `${v}.${exp}.${nonce}`,
    `${v}.-1.${nonce}.${mac}`,
    `${v}.${exp}.${nonce}.${mac}.extra`,
    '',
    'garbage',
    'v1.' + 'x'.repeat(300),
  ];
  for (const c of cases) assert.equal(await verifyAccessToken(SECRET, c, NOW), false, c);
  assert.equal(await verifyAccessToken(SECRET, undefined, NOW), false);
  // Signed with a different secret (e.g. a rotated-out key): rejected.
  assert.equal(await verifyAccessToken(SECRET, await issueAccessToken(OTHER, NOW), NOW), false);
  // A token minted (with the secret) for far longer than one TTL is rejected too.
  const farExp = NOW + 10 * STAGING_ACCESS_TTL_SECONDS;
  const forged = await issueAccessToken(SECRET, farExp - STAGING_ACCESS_TTL_SECONDS);
  assert.equal(await verifyAccessToken(SECRET, forged, NOW), false);
});

test('secret comparison: exact match only, bounded input', async () => {
  assert.equal(await secretMatches(SECRET, SECRET), true);
  for (const s of [
    '',
    SECRET.slice(0, -1),
    SECRET + 'x',
    OTHER,
    SECRET.toLowerCase(),
    'x'.repeat(10_000),
  ])
    assert.equal(await secretMatches(s, SECRET), false);
});

test('the cookie is HttpOnly, Secure, SameSite=Strict, __Host-, path-wide and expiring', () => {
  const h = accessCookieHeader('v1.1.n.m');
  assert.match(h, /^__Host-synodos_staging_access=v1\.1\.n\.m; /);
  for (const attr of [
    'Path=/',
    `Max-Age=${STAGING_ACCESS_TTL_SECONDS}`,
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
  ])
    assert.ok(h.includes(attr), attr);
  assert.ok(!/Domain=/i.test(h));
});

test('the access cookie is stripped before anything is forwarded to the API', () => {
  const c = `a=1; ${STAGING_ACCESS_COOKIE}=v1.x.y.z; __Host-synodos_session=s`;
  assert.equal(stripAccessCookie(c), 'a=1; __Host-synodos_session=s');
  assert.equal(stripAccessCookie(`${STAGING_ACCESS_COOKIE}=v1.x`), null);
  assert.equal(stripAccessCookie(null), null);
});

test('attempt limiting: per client, global cap, window reset, bounded memory', () => {
  const lim = createAttemptLimiter({ perKey: 3, global: 5, windowMs: 1000, maxKeys: 4 });
  assert.deepEqual(
    [1, 2, 3].map(() => lim.hit('a', 0)),
    [0, 0, 0],
  );
  assert.ok(lim.hit('a', 10) > 0); // 4th attempt from the same client
  // Revision 3: the over-limit 4th attempt does NOT count globally (global count stays 3), so two more
  // distinct clients fit before the global cap of 5. (Previously 'c' was already refused here.)
  assert.equal(lim.hit('b', 10), 0); // global 4
  assert.equal(lim.hit('c', 10), 0); // global 5
  assert.ok(lim.hit('d', 10) > 0); // global cap reached
  assert.equal(lim.hit('a', 1001), 0); // new window
  for (let i = 0; i < 50; i += 1) lim.hit(`k${i}`, 2000 + i * 2000);
  assert.ok(lim.size() <= 5);
});

test('the browser-facing /api proxy never forwards internal routes, except the scheduled trigger', () => {
  assert.equal(isForwardableApiPath('/api/internal/reconcile'), true);
  for (const p of [
    '/api/internal/staging-gate/attempt',
    '/api/internal',
    '/api/internal/anything',
    '/api/Internal/staging-gate/attempt',
    '/api/INTERNAL/reconcile',
  ])
    assert.equal(isForwardableApiPath(p), false, p);
  for (const p of [
    '/api/auth/session',
    '/api/health/ready',
    '/api/internals',
    '/api/reports/internal',
  ])
    assert.equal(isForwardableApiPath(p), true, p);
});

test('shared attempt verdict: only an explicit 200 allow passes; everything else fails closed', () => {
  assert.deepEqual(sharedAttemptVerdict(200, { allowed: true, retryAfterSeconds: 0 }), {
    allowed: true,
    retryAfterSeconds: 0,
    unavailable: false,
  });
  assert.deepEqual(sharedAttemptVerdict(200, { allowed: false, retryAfterSeconds: 120 }), {
    allowed: false,
    retryAfterSeconds: 120,
    unavailable: false,
  });
  for (const [status, body] of [
    [500, { allowed: true }],
    [403, null],
    [0, null],
    [200, null],
    [200, { allowed: 'true' }],
    [200, { allowed: 1 }],
    [404, { allowed: true }],
  ]) {
    const v = sharedAttemptVerdict(status, body);
    assert.equal(v.allowed, false, `${status} ${JSON.stringify(body)}`);
    assert.equal(v.unavailable, true);
    assert.ok(v.retryAfterSeconds > 0 && v.retryAfterSeconds <= 3600);
  }
  // A hostile or broken wait value is bounded.
  for (const w of [-5, 0, 1e9, 'x', 1.5])
    assert.equal(
      sharedAttemptVerdict(200, { allowed: false, retryAfterSeconds: w }).retryAfterSeconds,
      60,
    );
});

test("local limiter: an over-limit client cannot drain the instance's global allowance", () => {
  const lim = createAttemptLimiter({ perKey: 5, global: 20, windowMs: 15 * 60_000 });
  for (let i = 0; i < 5; i += 1) assert.equal(lim.hit('noisy', 0), 0); // within its own limit
  for (let i = 0; i < 500; i += 1) assert.ok(lim.hit('noisy', 1 + i) > 0); // keeps sending: refused
  // Only its first 5 attempts counted globally: 15 distinct clients still fit, the 16th does not.
  for (let i = 0; i < 15; i += 1) assert.equal(lim.hit(`client-${i}`, 1000), 0, `client-${i}`);
  assert.ok(lim.hit('client-late', 1000) > 0);
});

test('local limiter: the global cap still applies across distinct clients, and windows reset', () => {
  const lim = createAttemptLimiter({ perKey: 5, global: 20, windowMs: 1000 });
  for (let i = 0; i < 20; i += 1) assert.equal(lim.hit(`c${i}`, 0), 0);
  const wait = lim.hit('c20', 10);
  assert.ok(wait > 0 && wait <= 1); // bounded by the window
  assert.equal(lim.hit('c21', 1000), 0); // new window: global and per-client counts reset
  for (let i = 0; i < 4; i += 1) assert.equal(lim.hit('c21', 1000 + i), 0);
  assert.ok(lim.hit('c21', 1100) > 0); // per-client limit within the new window
});

test('local limiter: the overflow bucket is bounded, refuses early and never drains the global cap', () => {
  const lim = createAttemptLimiter({ perKey: 2, global: 10, windowMs: 1000, maxKeys: 3 });
  for (const k of ['a', 'b', 'c']) assert.equal(lim.hit(k, 0), 0); // map full (3 keys), global 3
  // New keys while nothing can be pruned share the overflow bucket (fail-safe: same per-key limit).
  assert.equal(lim.hit('x1', 1), 0); // overflow 1, global 4
  assert.equal(lim.hit('x2', 1), 0); // overflow 2, global 5
  for (let i = 0; i < 100; i += 1) assert.ok(lim.hit(`x${i + 3}`, 2) > 0); // overflow over limit
  assert.ok(lim.size() <= 4); // 3 clients + the overflow bucket
  // The 100 refused overflow attempts did not count globally: known clients still have room.
  assert.equal(lim.hit('a', 3), 0); // global 6
  assert.equal(lim.hit('b', 3), 0); // global 7
  // After the window, expired buckets are pruned and new clients get their own buckets again.
  assert.equal(lim.hit('fresh', 1001), 0);
  assert.equal(lim.hit('fresh', 1002), 0);
  assert.ok(lim.hit('fresh', 1003) > 0); // its own per-key limit, not the overflow bucket's
  assert.equal(typeof OVERFLOW_KEY, 'string');
});
