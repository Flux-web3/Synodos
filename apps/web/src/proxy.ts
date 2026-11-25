import { NextResponse, type NextRequest } from 'next/server';
import { PWA_ONLY_FILES, pwaEnabled } from '@/lib/pwaFlag';
import {
  clearAccessCookieHeader,
  gateConfig,
  isGateExempt,
  STAGING_ACCESS_COOKIE,
  STAGING_ACCESS_PAGE,
  verifyAccessToken,
} from '@/lib/stagingGate';

const PUBLIC_PATHS = ['/login', '/register', '/forgot-password', '/reset-password'];
/** Installable-app assets: static, user-independent, needed before sign-in (still behind the staging gate). */
const PWA_PUBLIC = [
  '/sw.js',
  '/manifest.webmanifest',
  '/offline.html',
  '/offline.css',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];
const SESSION_COOKIES = ['synodos_session', '__Host-synodos_session'];

/** Generic refusal: identical for every gated path, so it reveals nothing about routes or config. */
function accessRequired(isApi: boolean, request: NextRequest, clearCookie: boolean): NextResponse {
  const res = isApi
    ? NextResponse.json(
        { error: { code: 'ACCESS_REQUIRED', message: 'Access required' } },
        { status: 401 },
      )
    : // Next.js requires an absolute redirect URL; it is built from the request's own host.
      NextResponse.redirect(new URL(STAGING_ACCESS_PAGE, request.url), 303);
  res.headers.set('cache-control', 'no-store');
  if (clearCookie) res.headers.append('set-cookie', clearAccessCookieHeader());
  return res;
}

/**
 * 0. Staging-only internal access gate (APP_ENV=staging). It runs BEFORE everything else, for pages and
 *    router prefetches (/api/* is gated in its route handler). Missing or weak gate configuration fails closed (503), except for the
 *    access page itself and the minimal readiness probe.
 * 1. Strict, per-request nonce CSP (no unsafe-inline scripts or styles).
 * 2. Optimistic auth redirect for protected pages. This is a UX shortcut only: authorization is
 *    enforced server-side by the API on every request and by the (app) layout session check.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApi = pathname === '/api' || pathname.startsWith('/api/');

  const gate = gateConfig(process.env);
  if (gate.mode !== 'off' && !isGateExempt(pathname)) {
    if (gate.mode === 'misconfigured') {
      // Deliberately uninformative; the launcher refuses to start in this state anyway.
      return new NextResponse('Service unavailable', {
        status: 503,
        headers: { 'cache-control': 'no-store', 'content-type': 'text/plain' },
      });
    }
    const token = request.cookies.get(STAGING_ACCESS_COOKIE)?.value;
    if (!(await verifyAccessToken(gate.secret, token)))
      return accessRequired(isApi, request, token !== undefined);
  }

  // Not reached for /api/* (see the matcher); kept as a guard should the matcher change.
  if (isApi) return NextResponse.next();

  // Router prefetches skip CSP nonce generation (a prefetched payload must not carry a stale nonce),
  // but they are still subject to the gate above.
  const isPrefetch =
    request.headers.has('next-router-prefetch') || request.headers.get('purpose') === 'prefetch';
  if (isPrefetch) return NextResponse.next();

  // Static PWA files: no session needed and no CSP nonce (they are not HTML documents with scripts).
  // When the installable app is not activated they do not exist (lib/pwaFlag.ts).
  if (PWA_ONLY_FILES.includes(pathname) && !pwaEnabled())
    return new NextResponse('Not found', {
      status: 404,
      headers: { 'cache-control': 'no-store', 'content-type': 'text/plain' },
    });
  if (PWA_PUBLIC.includes(pathname)) return NextResponse.next();

  const isPublic =
    pathname === STAGING_ACCESS_PAGE ||
    pathname.startsWith(`${STAGING_ACCESS_PAGE}/`) ||
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const hasSession = SESSION_COOKIES.some((c) => request.cookies.has(c));
  if (!isPublic && !hasSession) {
    const url = new URL('/login', request.url);
    if (pathname !== '/') url.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(url);
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isDev = process.env.NODE_ENV === 'development';
  // upgrade-insecure-requests only has meaning on an HTTPS origin; on a plain-HTTP origin (local E2E) it
  // would upgrade same-origin form posts to an HTTPS port that does not exist.
  const isHttps =
    request.nextUrl.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    // 'strict-dynamic' makes browsers ignore 'self' in script-src, so the service worker and the web
    // app manifest need their own same-origin directives.
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(!isDev && isHttps ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  // Every page path, INCLUDING router prefetches (which previously bypassed this middleware entirely),
  // except build-time static assets (no data or secrets: verified by the E2E bundle scan) and /api/*.
  // /api/* is gated inside the route handler itself (app/api/[...path]/route.ts), where the gate is the
  // single enforcement point for every API request; e2e/staging-gate.spec.ts covers both paths.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
