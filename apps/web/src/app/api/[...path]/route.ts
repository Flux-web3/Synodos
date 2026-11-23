import type { NextRequest } from 'next/server';
import { apiFetch } from '@/lib/apiTransport';
import { serverApiHeaders, trustedClientIp } from '@/lib/serverEnv';
import {
  gateConfig,
  isForwardableApiPath,
  SCHEDULED_TRIGGER_PATH,
  STAGING_ACCESS_COOKIE,
  stripAccessCookie,
  verifyAccessToken,
} from '@/lib/stagingGate';

/**
 * Runtime same-origin proxy to the SYNODOS API.
 *
 * Why not next.config rewrites: rewrites are resolved at BUILD time, which bakes the API origin into
 * the artifact. This handler reads API_ORIGIN at request time so one build can be promoted between
 * environments, and it forwards only an allowlist of headers.
 */
export const dynamic = 'force-dynamic';

const REQUEST_HEADERS = [
  'accept',
  'content-type',
  'cookie',
  'origin',
  'user-agent',
  'x-request-id',
  'x-synodos-csrf',
];
const RESPONSE_HEADERS = [
  'content-type',
  'content-disposition',
  'cache-control',
  'x-request-id',
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
];
const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/;

async function forward(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await ctx.params;
  // Dot segments are refused outright: they could re-target the upstream URL after normalisation.
  if (!path.every((p) => PATH_SEGMENT.test(p) && p !== '.' && p !== '..')) {
    return Response.json(
      { error: { code: 'NOT_FOUND', message: 'Route not found' } },
      { status: 404 },
    );
  }
  // Internal API routes (e.g. the gate's shared attempt counter) are server-to-server only.
  if (!isForwardableApiPath(`/api/${path.join('/')}`)) {
    return Response.json(
      { error: { code: 'NOT_FOUND', message: 'Route not found' } },
      { status: 404 },
    );
  }
  // Defence in depth: the staging gate is enforced again here, independently of proxy.ts.
  const gate = gateConfig(process.env);
  const isHealth = path.length === 2 && path[0] === 'health' && path[1] === 'ready';
  // Authenticated by the API itself with CRON_SECRET (see stagingGate.ts SCHEDULED_TRIGGER_PATH).
  const isTrigger = `/api/${path.join('/')}` === SCHEDULED_TRIGGER_PATH;
  let granted = gate.mode === 'off';
  if (gate.mode === 'on')
    granted = await verifyAccessToken(gate.secret, req.cookies.get(STAGING_ACCESS_COOKIE)?.value);
  if (gate.mode === 'misconfigured' && isHealth) {
    // A misconfigured gate means the service is unusable: readiness must say so, without saying why.
    return Response.json(
      { status: 'unavailable' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
  if (!granted && !isHealth && !isTrigger) {
    return Response.json(
      { error: { code: 'ACCESS_REQUIRED', message: 'Access required' } },
      {
        status: gate.mode === 'misconfigured' ? 503 : 401,
        headers: { 'cache-control': 'no-store' },
      },
    );
  }

  const target = `/${path.join('/')}${req.nextUrl.search}`;
  const headers = new Headers();
  for (const h of REQUEST_HEADERS) {
    // The staging access cookie never leaves the web tier (it is not the API's concern, and the API logs
    // request metadata).
    const v = h === 'cookie' ? stripAccessCookie(req.headers.get(h)) : req.headers.get(h);
    if (v) headers.set(h, v);
  }
  // The scheduler's bearer secret is forwarded for the trigger route only; no other route receives an
  // Authorization header from the browser side.
  const authorization = isTrigger ? req.headers.get('authorization') : null;
  if (authorization) headers.set('authorization', authorization);
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) headers.set('x-forwarded-for', forwardedFor);
  for (const [k, v] of Object.entries(serverApiHeaders())) headers.set(k, v);
  // Client-supplied x-synodos-client-ip is never forwarded (not in REQUEST_HEADERS); only this proxy sets it.
  const clientIp = trustedClientIp((name) => req.headers.get(name));
  if (clientIp) headers.set('x-synodos-client-ip', clientIp);

  let upstream: Response;
  try {
    upstream = await apiFetch(target, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return Response.json(
      { error: { code: 'PROVIDER_UNAVAILABLE', message: 'API unavailable' } },
      { status: 502 },
    );
  }

  // Ungranted readiness callers learn up/down and nothing else.
  if (!granted && isHealth) {
    const ready = upstream.status === 200;
    return Response.json(
      { status: ready ? 'ready' : 'unavailable' },
      { status: ready ? 200 : 503, headers: { 'cache-control': 'no-store' } },
    );
  }

  const out = new Headers();
  for (const h of RESPONSE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  for (const c of upstream.headers.getSetCookie()) out.append('set-cookie', c);
  return new Response(upstream.status === 204 ? null : upstream.body, {
    status: upstream.status,
    headers: out,
  });
}

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const DELETE = forward;
