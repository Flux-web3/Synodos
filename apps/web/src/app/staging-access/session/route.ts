import type { NextRequest } from 'next/server';
import { apiFetch } from '@/lib/apiTransport';
import { serverApiHeaders, trustedClientIp } from '@/lib/serverEnv';
import {
  accessCookieHeader,
  createAttemptLimiter,
  gateConfig,
  issueAccessToken,
  MAX_SECRET_INPUT,
  secretMatches,
  SHARED_ATTEMPT_API_PATH,
  sharedAttemptVerdict,
  STAGING_ACCESS_PAGE,
} from '@/lib/stagingGate';

export const dynamic = 'force-dynamic';

/**
 * Attempt limits for the access form: 5 per client and 20 overall per 15 minutes. Without a verified
 * client-IP header every visitor shares one client key. That is safe — an attacker can at worst lock the
 * legitimate testers out for 15 minutes (an operator can reset it), never get extra guesses — and documented.
 *
 * Two layers: this in-memory limiter (per instance, cheap, stops floods before any database work) and
 * the API's shared PostgreSQL counter, which holds across instances and restarts. Both must allow.
 */
const limiter = createAttemptLimiter({ perKey: 5, global: 20, windowMs: 15 * 60_000 });

/** Asks the API's shared counter to record this attempt. Any failure denies (fail closed). */
async function sharedAttempt(clientIp: string | null) {
  const headers = new Headers({
    'content-type': 'application/json',
    'x-synodos-csrf': '1',
    ...serverApiHeaders(),
  });
  if (clientIp) headers.set('x-synodos-client-ip', clientIp);
  try {
    const res = await apiFetch(SHARED_ATTEMPT_API_PATH, {
      method: 'POST',
      headers,
      body: '{}',
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    return sharedAttemptVerdict(res.status, await res.json().catch(() => null));
  } catch {
    return sharedAttemptVerdict(0, null);
  }
}

function limitedResponse(retryAfterSeconds: number, notice = 'limited'): Response {
  return new Response(null, {
    status: 303,
    headers: {
      location: `${STAGING_ACCESS_PAGE}?e=${notice}`,
      'retry-after': String(retryAfterSeconds),
      'cache-control': 'no-store',
    },
  });
}

/** POST /staging-access/session — exchange the staging access key for a signed, expiring cookie. */
export async function POST(req: NextRequest): Promise<Response> {
  const gate = gateConfig(process.env);
  if (gate.mode === 'off') return new Response('Not found', { status: 404 });
  if (gate.mode === 'misconfigured')
    return new Response('Service unavailable', {
      status: 503,
      headers: { 'cache-control': 'no-store' },
    });

  // Same-origin form posts only (blocks cross-site login-CSRF into the gate). With the site-wide
  // `Referrer-Policy: no-referrer`, browsers send `Origin: null` on form-POST navigations, so a null or
  // absent Origin is accepted only with the browser-set Fetch Metadata `Sec-Fetch-Site: same-origin`,
  // which a cross-site page cannot forge.
  const origin = req.headers.get('origin');
  const sameOrigin =
    origin === gate.webOrigin ||
    ((origin === null || origin === 'null') && req.headers.get('sec-fetch-site') === 'same-origin');
  if (!sameOrigin)
    return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });

  const clientIp = trustedClientIp((name) => req.headers.get(name));
  const retryAfter = limiter.hit(clientIp ?? 'shared', Date.now());
  if (retryAfter > 0) return limitedResponse(retryAfter);
  const shared = await sharedAttempt(clientIp);
  if (!shared.allowed)
    return limitedResponse(
      shared.retryAfterSeconds,
      shared.unavailable ? 'unavailable' : 'limited',
    );

  let submitted = '';
  try {
    const form = await req.formData();
    const v = form.get('secret');
    submitted = typeof v === 'string' && v.length <= MAX_SECRET_INPUT ? v : '';
  } catch {
    submitted = '';
  }
  if (!(await secretMatches(submitted, gate.secret)))
    return new Response(null, {
      status: 303,
      headers: { location: `${STAGING_ACCESS_PAGE}?e=denied`, 'cache-control': 'no-store' },
    });

  return new Response(null, {
    status: 303,
    headers: {
      location: '/login',
      'set-cookie': accessCookieHeader(await issueAccessToken(gate.secret)),
      'cache-control': 'no-store',
    },
  });
}
