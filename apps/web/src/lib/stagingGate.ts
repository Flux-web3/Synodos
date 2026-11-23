// Staging-only access gate for an access-restricted staging environment (invited testers, once approved;
// ADR-014, staging-architecture-decision.md §6, ops/phase2-hosting-compliance-assessment.md §12).
//
// When APP_ENV=staging, every page and every /api/* route sits behind a separate access secret, BEFORE the
// normal SYNODOS login. This keeps a hosted staging instance from becoming a publicly usable service
// (Render's terms restrict use to the customer's own use). The gate is NOT a user identity: SYNODOS
// accounts and sessions are unchanged behind it.
//
// Design:
// - The secret lives only in server-side env (STAGING_ACCESS_SECRET). It is never sent to the browser,
//   logged, put in a URL, or forwarded to the API.
// - Entering it at /staging-access issues an HttpOnly, Secure, SameSite=Strict, __Host- cookie whose value
//   is `v1.<expiry>.<nonce>.<HMAC-SHA256(secret, context)>`. The cookie cannot be forged without the
//   secret, expires after STAGING_ACCESS_TTL_SECONDS, and is verified with crypto.subtle.verify
//   (constant-time).
// - Missing or weak configuration fails closed: everything except the minimal health check returns 503.
//
// This module must stay dependency-free and use only Web APIs: it is imported by proxy.ts, by route
// handlers and by the node:test unit tests (via Node's TypeScript type stripping).

export const STAGING_ACCESS_COOKIE = '__Host-synodos_staging_access';
export const STAGING_ACCESS_TTL_SECONDS = 12 * 60 * 60;
export const STAGING_ACCESS_PAGE = '/staging-access';
export const STAGING_ACCESS_SESSION_ROUTE = '/staging-access/session';
/**
 * Scheduled-work trigger (Vercel Cron / pg_cron). It passes the gate because the API authenticates it
 * with its own bearer secret (CRON_SECRET, constant-time) and answers counts only; without CRON_SECRET
 * the route does not exist.
 */
export const SCHEDULED_TRIGGER_PATH = '/api/internal/reconcile';
/**
 * Reachable without access: the access page, its form target, the minimal readiness probe and the
 * bearer-authenticated scheduled trigger.
 */
export const GATE_EXEMPT_PATHS: readonly string[] = [
  STAGING_ACCESS_PAGE,
  STAGING_ACCESS_SESSION_ROUTE,
  '/api/health/ready',
  SCHEDULED_TRIGGER_PATH,
];
/**
 * Internal API route holding the authoritative, cross-instance attempt counter for the access form
 * (apps/api/src/http/stagingGateRoutes.ts). Called only server-side by the session route.
 */
export const SHARED_ATTEMPT_API_PATH = '/internal/staging-gate/attempt';

/**
 * Whether the browser-facing /api proxy may forward `apiPath` (e.g. `/api/auth/session`). Internal API
 * routes are never reachable from a browser, except the bearer-authenticated scheduled trigger.
 */
export function isForwardableApiPath(apiPath: string): boolean {
  if (apiPath === SCHEDULED_TRIGGER_PATH) return true;
  return !/^\/api\/internal(\/|$)/i.test(apiPath);
}

/**
 * Interprets the API's shared attempt-counter answer. Only an explicit 200 `{ allowed: true }` allows the
 * attempt; any other status, body or transport failure is a denial (fail closed), with a bounded wait.
 */
export function sharedAttemptVerdict(
  status: number,
  body: unknown,
): { allowed: boolean; retryAfterSeconds: number; unavailable: boolean } {
  const b = (body ?? {}) as { allowed?: unknown; retryAfterSeconds?: unknown };
  if (status === 200 && b.allowed === true)
    return { allowed: true, retryAfterSeconds: 0, unavailable: false };
  const wait = Number(b.retryAfterSeconds);
  return {
    allowed: false,
    retryAfterSeconds: Number.isInteger(wait) && wait > 0 && wait <= 3600 ? wait : 60,
    // Limited means the counter answered "no"; anything else means it could not be consulted.
    unavailable: !(status === 200 && b.allowed === false),
  };
}

/** Maximum accepted secret length (form input); longer submissions are refused without comparison. */
export const MAX_SECRET_INPUT = 512;

export type GateConfig =
  | { mode: 'off' }
  | { mode: 'on'; secret: string; webOrigin: string }
  | { mode: 'misconfigured'; problem: string };

type Env = Record<string, string | undefined>;

/**
 * Validation rule for STAGING_ACCESS_SECRET. It is mirrored in scripts/staging/start-single-service.mjs,
 * and both are tested against the same cases.
 *   - at least 43 characters of base64/base64url/hex (≥ 256 bits from `openssl rand -base64 32`, or
 *     172 bits for the minimum-length hex form);
 *   - at least 10 distinct characters (rejects repeated or patterned strings);
 *   - must differ from INTERNAL_PROXY_SECRET (independent secrets).
 */
export function stagingSecretProblem(
  secret: string | undefined,
  proxySecret: string | undefined,
): string | null {
  if (!secret) return 'STAGING_ACCESS_SECRET is required when APP_ENV=staging';
  if (!/^[A-Za-z0-9+/=_-]{43,256}$/.test(secret))
    return 'STAGING_ACCESS_SECRET must be 43-256 base64/base64url/hex characters (e.g. openssl rand -base64 32)';
  if (new Set(secret).size < 10) return 'STAGING_ACCESS_SECRET has too little variety to be random';
  if (proxySecret && secret === proxySecret)
    return 'STAGING_ACCESS_SECRET must differ from INTERNAL_PROXY_SECRET';
  return null;
}

export function gateConfig(env: Env): GateConfig {
  if (env.APP_ENV !== 'staging') return { mode: 'off' };
  const problem = stagingSecretProblem(env.STAGING_ACCESS_SECRET, env.INTERNAL_PROXY_SECRET);
  if (problem) return { mode: 'misconfigured', problem };
  const webOrigin = env.WEB_ORIGIN?.replace(/\/$/, '');
  if (!webOrigin || !/^https?:\/\/[^/]+$/.test(webOrigin))
    return { mode: 'misconfigured', problem: 'WEB_ORIGIN is required for the staging access gate' };
  return { mode: 'on', secret: env.STAGING_ACCESS_SECRET as string, webOrigin };
}

export function isGateExempt(pathname: string): boolean {
  return GATE_EXEMPT_PATHS.includes(pathname);
}

const encoder = new TextEncoder();

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (const b of arr) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function macInput(exp: number, nonce: string): Uint8Array<ArrayBuffer> {
  // Domain-separated so the MAC can never be confused with any other use of the secret.
  return encoder.encode(`synodos-staging-access|v1|${exp}|${nonce}`) as Uint8Array<ArrayBuffer>;
}

function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/** Issues a signed access token. `nowSeconds` is injectable for tests. */
export async function issueAccessToken(
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const exp = nowSeconds + STAGING_ACCESS_TTL_SECONDS;
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), macInput(exp, nonce));
  return `v1.${exp}.${nonce}.${b64url(mac)}`;
}

/**
 * True only for a well-formed, unexpired token signed with `secret`. Rejects: wrong version, malformed
 * fields, expiry in the past, expiry beyond one TTL from now (a token cannot be minted for longer than
 * the server would issue), and any MAC mismatch. The MAC check is crypto.subtle.verify (constant-time).
 */
export async function verifyAccessToken(
  secret: string,
  token: string | undefined | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return false;
  const [, expStr, nonce, macStr] = parts as [string, string, string, string];
  if (!/^\d{1,12}$/.test(expStr) || !/^[A-Za-z0-9_-]{22}$/.test(nonce)) return false;
  const exp = Number(expStr);
  if (exp <= nowSeconds || exp > nowSeconds + STAGING_ACCESS_TTL_SECONDS + 60) return false;
  const mac = fromB64url(macStr);
  if (!mac || mac.length !== 32) return false;
  return crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), mac, macInput(exp, nonce));
}

/**
 * Constant-time comparison of a submitted secret with the configured one. Both are hashed first, so the
 * comparison length never depends on the input and the configured value never sits in a timing path.
 */
export async function secretMatches(submitted: string, configured: string): Promise<boolean> {
  if (submitted.length === 0 || submitted.length > MAX_SECRET_INPUT) return false;
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(submitted)),
    crypto.subtle.digest('SHA-256', encoder.encode(configured)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/** Set-Cookie value for a granted access session. Secure is always set (the __Host- prefix requires it). */
export function accessCookieHeader(token: string): string {
  return `${STAGING_ACCESS_COOKIE}=${token}; Path=/; Max-Age=${STAGING_ACCESS_TTL_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearAccessCookieHeader(): string {
  return `${STAGING_ACCESS_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

/** Removes the access cookie from a Cookie header so it is never forwarded to the API. */
export function stripAccessCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const kept = cookieHeader
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(`${STAGING_ACCESS_COOKIE}=`));
  return kept.length ? kept.join('; ') : null;
}

/** Shared bucket for new clients once the client map is full (see createAttemptLimiter). */
export const OVERFLOW_KEY = '__overflow__';

/**
 * Fixed-window attempt limiter for the access form, keyed per client (trusted IP when configured,
 * otherwise one shared key) plus a global cap. In-memory and per-instance: it is a cheap FIRST layer only.
 * The authoritative, cross-instance count is the API's shared counter (SHARED_ATTEMPT_API_PATH), which
 * the session route also consults.
 *
 * Same counting rule as the shared counter (apps/api/src/http/stagingGateRoutes.ts): every attempt
 * counts against its client, but against the GLOBAL cap only while the client is within its own limit.
 * One over-limit client therefore cannot drain this instance's global allowance by repeating requests.
 *
 * Memory is bounded: at most `maxKeys` client buckets (+1 overflow bucket). When the map is full, expired buckets are pruned;
 * if none can be pruned, new clients share one `__overflow__` bucket. That bucket has the same per-key
 * limit (fail-safe: it can only refuse earlier, never grant extra attempts), and its over-limit
 * attempts do not count globally either.
 */
export function createAttemptLimiter(opts: {
  perKey: number;
  global: number;
  windowMs: number;
  maxKeys?: number;
}) {
  const maxKeys = opts.maxKeys ?? 10_000;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let globalBucket = { count: 0, resetAt: 0 };
  return {
    /** Records one attempt. Returns 0 if allowed, else the seconds until the caller may retry. */
    hit(key: string, nowMs: number): number {
      if (nowMs >= globalBucket.resetAt)
        globalBucket = { count: 0, resetAt: nowMs + opts.windowMs };
      if (!buckets.has(key) && buckets.size >= maxKeys)
        for (const [k, b] of buckets) if (nowMs >= b.resetAt) buckets.delete(k);
      if (!buckets.has(key) && buckets.size >= maxKeys) key = OVERFLOW_KEY; // bounded memory
      let b = buckets.get(key);
      if (!b || nowMs >= b.resetAt) {
        b = { count: 0, resetAt: nowMs + opts.windowMs };
        buckets.set(key, b);
      }
      b.count += 1;
      // Over its own limit: refused without touching the global allowance.
      if (b.count > opts.perKey) return Math.ceil((b.resetAt - nowMs) / 1000);
      globalBucket.count += 1;
      if (globalBucket.count > opts.global) return Math.ceil((globalBucket.resetAt - nowMs) / 1000);
      return 0;
    },
    size: () => buckets.size,
  };
}
