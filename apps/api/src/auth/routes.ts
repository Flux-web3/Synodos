import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config';
import { authOf, clearSessionCookie, requireAuth, setSessionCookie } from '../http/security';
import type { IdentityService } from './service';

const RegisterBody = z.object({
  email: z.string().max(320),
  password: z.string().max(128),
  displayName: z.string().trim().min(1).max(100).nullable().optional(),
});
const LoginBody = z.object({ email: z.string().max(320), password: z.string().max(128) });
const ResetRequestBody = z.object({ email: z.string().max(320) });
const ResetConfirmBody = z.object({
  token: z.string().min(20).max(200),
  newPassword: z.string().max(128),
});
const ChangeBody = z.object({
  currentPassword: z.string().max(128),
  newPassword: z.string().max(128),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  config: AppConfig,
  identity: IdentityService,
): void {
  const limited = {
    config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
  };

  app.post('/auth/register', limited, async (req, reply) => {
    const body = RegisterBody.parse(req.body);
    const { user, token } = await identity.register({
      email: body.email,
      password: body.password,
      displayName: body.displayName ?? null,
    });
    setSessionCookie(reply, config, token);
    return reply.status(201).send({ user });
  });

  app.post('/auth/login', limited, async (req, reply) => {
    const body = LoginBody.parse(req.body);
    const { user, token } = await identity.login(body);
    setSessionCookie(reply, config, token);
    return { user };
  });

  app.post('/auth/logout', { preHandler: requireAuth }, async (req, reply) => {
    await identity.logout(authOf(req));
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });

  app.get('/auth/session', async (req, reply) => {
    if (!req.auth)
      return reply.status(401).send({
        error: { code: 'UNAUTHENTICATED', message: 'No active session', requestId: req.id },
      });
    return { user: req.auth.user };
  });

  // Public, account-independent capability flags so the UI never claims email works when it does not.
  app.get('/auth/capabilities', async () => ({
    passwordResetEmail: identity.emailDeliveryAvailable,
  }));

  app.post('/auth/password-reset/request', limited, async (req, reply) => {
    const body = ResetRequestBody.parse(req.body);
    await identity.requestPasswordReset(body.email);
    return reply
      .status(202)
      .send({ status: 'If an account exists for this address, a reset link has been sent.' });
  });

  app.post('/auth/password-reset/confirm', limited, async (req, reply) => {
    const body = ResetConfirmBody.parse(req.body);
    await identity.confirmPasswordReset(body.token, body.newPassword);
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });

  app.post('/auth/password/change', { preHandler: requireAuth, ...limited }, async (req, reply) => {
    const body = ChangeBody.parse(req.body);
    await identity.changePassword(authOf(req), body.currentPassword, body.newPassword);
    return reply.status(204).send();
  });
}
