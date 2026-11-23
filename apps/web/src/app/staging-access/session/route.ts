import type { NextRequest } from 'next/server';
import { trustedClientIp } from '@/lib/serverEnv';
import {
  accessCookieHeader,
  createAttemptLimiter,
  gateConfig,
  issueAccessToken,
  MAX_SECRET_INPUT,
  secretMatches,
  STAGING_ACCESS_PAGE,
} from '@/lib/stagingGate';

export const dynamic = 'force-dynamic';

/**
 * Attempt limits for the access form: 5 per client and 20 overall per 15 minutes. Without a verified
 * client-IP header (the Render default) every visitor shares one client key. That is safe — an attacker
 * can at worst lock the founder out for 15 minutes, never get extra guesses — and documented.
 */
const limiter = createAttemptLimiter({ perKey: 5, global: 20, windowMs: 15 * 60_000 });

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

  const key = trustedClientIp((name) => req.headers.get(name)) ?? 'shared';
  const retryAfter = limiter.hit(key, Date.now());
  if (retryAfter > 0)
    return new Response(null, {
      status: 303,
      headers: {
        location: `${STAGING_ACCESS_PAGE}?e=limited`,
        'retry-after': String(retryAfter),
        'cache-control': 'no-store',
      },
    });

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
