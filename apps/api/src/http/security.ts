import '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import { AppError } from '../errors';
import type { IdentityService, SessionContext } from '../auth/service';

declare module 'fastify' {
  interface FastifyRequest {
    auth: SessionContext | null;
  }
}

export const CSRF_HEADER = 'x-synodos-csrf';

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
