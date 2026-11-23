import '@fastify/cookie';
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import { AppError } from '../errors';
import type { IdentityService, SessionContext } from '../auth/service';

declare module 'fastify' {
  interface FastifyRequest {
    auth: SessionContext | null;
    /** End-user IP asserted by the authenticated SYNODOS web proxy; null when absent or untrusted. */
    trustedClientIp: string | null;
  }
}

export const CSRF_HEADER = 'x-synodos-csrf';
export const PROXY_AUTH_HEADER = 'x-synodos-proxy-auth';
/**
 * End-user IP set by the SYNODOS web proxy from its platform's trusted client-IP header (Vercel
 * overwrites X-Forwarded-For at its edge). Trusted ONLY on requests that also carry a valid proxy
 * secret, so it cannot be spoofed by calling the API directly. Replaces hop-counting through
 * intermediaries whose X-Forwarded-For behaviour is not documented (e.g. Render appends to it).
 */
export const CLIENT_IP_HEADER = 'x-synodos-client-ip';

/** Rate-limit key: the proxy-asserted client IP when trusted, otherwise the socket/proxy-derived IP. */
export function rateLimitKey(req: FastifyRequest): string {
  return req.trustedClientIp ?? req.ip;
}

export function sessionCookieName(config: AppConfig): string {
  // __Host- prefix: Secure, Path=/, no Domain — cannot be set or overwritten by sibling subdomains.
  return config.COOKIE_SECURE ? '__Host-synodos_session' : 'synodos_session';
}

export function setSessionCookie(reply: FastifyReply, config: AppConfig, token: string): void {
  reply.setCookie(sessionCookieName(config), token, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
    maxAge: config.SESSION_ABSOLUTE_DAYS * 86_400,
  });
}

export function clearSessionCookie(reply: FastifyReply, config: AppConfig): void {
  reply.clearCookie(sessionCookieName(config), {
    path: '/',
    secure: config.COOKIE_SECURE,
    httpOnly: true,
    sameSite: 'lax',
  });
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for cookie sessions: state-changing requests must carry a custom header (which a
 * cross-site form cannot send, and the API never grants CORS) and, when present, a matching Origin.
 */
export function registerSecurityHooks(
  app: FastifyInstance,
  config: AppConfig,
  identity: IdentityService,
): void {
  app.decorateRequest('auth', null);
  app.decorateRequest('trustedClientIp', null);

  // When configured (required when deployed), every request except health checks must carry the
  // shared secret added by the SYNODOS web proxy. This closes direct access to the API, which would
  // otherwise allow X-Forwarded-For spoofing and bypass of the web tier's controls.
  const proxySecret = config.INTERNAL_PROXY_SECRET
    ? Buffer.from(config.INTERNAL_PROXY_SECRET, 'utf8')
    : null;
  if (proxySecret) {
    app.addHook('onRequest', async (req: FastifyRequest) => {
      if (req.url === '/health' || req.url === '/health/ready') return;
      const presented = Buffer.from(String(req.headers[PROXY_AUTH_HEADER] ?? ''), 'utf8');
      if (presented.length !== proxySecret.length || !timingSafeEqual(presented, proxySecret)) {
        throw new AppError(
          'FORBIDDEN',
          403,
          'Requests must come through the SYNODOS web application',
        );
      }
      // Only now — on a proxy-authenticated request — may the asserted client IP be used.
      const asserted = req.headers[CLIENT_IP_HEADER];
      if (typeof asserted === 'string' && isIP(asserted.trim()))
        req.trustedClientIp = asserted.trim();
    });
  }

  app.addHook('onRequest', async (req: FastifyRequest) => {
    if (SAFE_METHODS.has(req.method)) return;
    if (req.headers[CSRF_HEADER] !== '1')
      throw new AppError('CSRF_REJECTED', 403, 'Missing CSRF header');
    const origin = req.headers.origin;
    if (origin && origin !== config.WEB_ORIGIN)
      throw new AppError('CSRF_REJECTED', 403, 'Cross-origin request rejected');
  });

  app.addHook('preHandler', async (req: FastifyRequest) => {
    const token = req.cookies[sessionCookieName(config)];
    req.auth = await identity.authenticate(token);
  });
}

/** Route guard: authorization is enforced server-side on every protected route. */
export async function requireAuth(req: FastifyRequest): Promise<void> {
  if (!req.auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
}

export function authOf(req: FastifyRequest): SessionContext {
  if (!req.auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
  return req.auth;
}
