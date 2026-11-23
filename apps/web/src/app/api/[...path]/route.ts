import type { NextRequest } from 'next/server';
import { serverApiHeaders, serverApiOrigin, trustedClientIp } from '@/lib/serverEnv';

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
  const target = `${serverApiOrigin()}/${path.join('/')}${req.nextUrl.search}`;
  const headers = new Headers();
  for (const h of REQUEST_HEADERS) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) headers.set('x-forwarded-for', forwardedFor);
  for (const [k, v] of Object.entries(serverApiHeaders())) headers.set(k, v);
  // Client-supplied x-synodos-client-ip is never forwarded (not in REQUEST_HEADERS); only this proxy sets it.
  const clientIp = trustedClientIp((name) => req.headers.get(name));
  if (clientIp) headers.set('x-synodos-client-ip', clientIp);

  let upstream: Response;
  try {
    upstream = await fetch(target, {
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
