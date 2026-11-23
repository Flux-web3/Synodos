import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ARGON2_MAX_CONCURRENT,
  argon2Limiter,
  hashPassword,
  tokenHash,
  verifyPassword,
} from '../src/auth/crypto';
import { ConsoleMailer, MemoryMailer } from '../src/mail/mailer';
import {
  adminPool,
  Client,
  count,
  makeApp,
  PASSWORD,
  registeredClient,
  type TestContext,
} from './helpers';

let t: TestContext;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

describe('registration, login and sessions', () => {
  it('registers, provisions a paper portfolio and default risk policy, and sets an HttpOnly session cookie', async () => {
    const c = new Client(t.app);
    const res = await c.post('/auth/register', {
      email: 'New.User@Example.com',
      password: PASSWORD,
      displayName: 'New',
    });
    expect(res.statusCode).toBe(201);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/synodos_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const userId = res.json().user.id;
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM portfolios WHERE user_id = $1 AND mode = 'PAPER'`,
        [userId],
      ),
    ).toBe(1);
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM risk_policies WHERE user_id = $1 AND version = 1`,
        [userId],
      ),
    ).toBe(1);
    expect((await c.get('/auth/session')).json().user.email).toBe('New.User@Example.com');
    // Only the SHA-256 of the token is stored: the hash matches, and no row holds the raw token.
    const token = decodeURIComponent(cookie.split(';')[0]!.split('=')[1]!);
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM sessions WHERE user_id = $1 AND token_hash = $2`,
        [userId, tokenHash(token)],
      ),
    ).toBe(1);
    expect(
      await count(t.db, `SELECT COUNT(*) AS n FROM sessions WHERE token_hash = $1`, [
        Buffer.from(token, 'utf8'),
      ]),
    ).toBe(0);
  });

  it('rejects weak passwords, password containing the email name, and duplicate emails', async () => {
    const c = new Client(t.app);
    expect(
      (await c.post('/auth/register', { email: 'a@example.com', password: 'short' })).statusCode,
    ).toBe(400);
    expect(
      (
        await c.post('/auth/register', {
          email: 'jonathan@example.com',
          password: 'jonathan-is-my-password',
        })
      ).statusCode,
    ).toBe(400);
    const { email } = await registeredClient(t.app);
    const dup = await c.post('/auth/register', { email: email.toUpperCase(), password: PASSWORD });
    expect(dup.statusCode).toBe(409);
  });

  it('login failures return one generic error for unknown email and wrong password', async () => {
    const { email } = await registeredClient(t.app);
    const c = new Client(t.app);
    const a = await c.post('/auth/login', { email, password: 'wrong password 123' });
    const b = await c.post('/auth/login', { email: 'nobody@example.com', password: PASSWORD });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().error.message).toBe(b.json().error.message);
    expect((await c.post('/auth/login', { email, password: PASSWORD })).statusCode).toBe(200);
  });

  it('logout revokes the session server-side', async () => {
    const { client } = await registeredClient(t.app);
    const cookie = client.cookie!;
    expect((await client.post('/auth/logout')).statusCode).toBe(204);
    const replay = new Client(t.app);
    replay.cookie = cookie;
    expect((await replay.get('/portfolio')).statusCode).toBe(401);
  });

  it('expired sessions are rejected', async () => {
    const { client, userId } = await registeredClient(t.app);
    // Fixture beyond runtime privileges (0008: absolute expiry is not runtime-updatable), so use the owner.
    const admin = adminPool();
    try {
      await admin.query(
        `UPDATE sessions SET idle_expires_at = now() - interval '1 second', absolute_expires_at = now() WHERE user_id = $1`,
        [userId],
      );
    } finally {
      await admin.end();
    }
    expect((await client.get('/portfolio')).statusCode).toBe(401);
  });
});

describe('route protection and CSRF', () => {
  it.each(['/portfolio', '/reports', '/markets', '/settings', '/venues', '/decisions'])(
    '%s requires authentication',
    async (url) => {
      const res = await new Client(t.app).get(url);
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('UNAUTHENTICATED');
    },
  );

  it('rejects state-changing requests without the CSRF header or from another origin', async () => {
    const { client } = await registeredClient(t.app);
    const noHeader = await t.app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie: client.cookie! },
    });
    expect(noHeader.statusCode).toBe(403);
    expect(noHeader.json().error.code).toBe('CSRF_REJECTED');
    const evil = await client.post('/auth/logout', {}, { origin: 'https://evil.example' });
    expect(evil.statusCode).toBe(403);
    expect((await client.get('/portfolio')).statusCode).toBe(200); // session survived both attempts
  });

  it('sets security headers and a request id', async () => {
    const res = await new Client(t.app).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['x-request-id']).toBeDefined();
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ status: 'ok', mode: 'PAPER', liveTrading: false });
  });
});

describe('password reset and change', () => {
  it('does not reveal whether an account exists', async () => {
    const res = await new Client(t.app).post('/auth/password-reset/request', {
      email: 'nobody@example.com',
    });
    expect(res.statusCode).toBe(202);
    expect(t.mailer.sent.find((m) => m.to === 'nobody@example.com')).toBeUndefined();
  });

  it('resets via a single-use token sent in the URL fragment and revokes existing sessions', async () => {
    const { client, email } = await registeredClient(t.app);
    expect(
      (await new Client(t.app).post('/auth/password-reset/request', { email })).statusCode,
    ).toBe(202);
    const mail = t.mailer.sent.filter((m) => m.to === email && m.kind === 'PASSWORD_RESET').at(-1)!;
    const token = /#token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
    const newPassword = 'another long passphrase 42';
    expect(
      (await new Client(t.app).post('/auth/password-reset/confirm', { token, newPassword }))
        .statusCode,
    ).toBe(204);
    expect((await client.get('/portfolio')).statusCode).toBe(401); // old session revoked
    expect(
      (
        await new Client(t.app).post('/auth/password-reset/confirm', {
          token,
          newPassword: 'yet another passphrase 9',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await new Client(t.app).post('/auth/login', { email, password: PASSWORD })).statusCode,
    ).toBe(401);
    expect(
      (await new Client(t.app).post('/auth/login', { email, password: newPassword })).statusCode,
    ).toBe(200);
    expect(t.mailer.sent.some((m) => m.to === email && m.kind === 'PASSWORD_CHANGED')).toBe(true);
  });

  it('expired reset tokens are rejected', async () => {
    const { email, userId } = await registeredClient(t.app);
    await new Client(t.app).post('/auth/password-reset/request', { email });
    const token = /#token=([A-Za-z0-9_-]+)/.exec(
      t.mailer.sent.filter((m) => m.to === email).at(-1)!.text,
    )![1]!;
    // Fixture beyond runtime privileges (0008: the runtime may only set used_at), so use the owner.
    const admin = adminPool();
    try {
      await admin.query(
        `UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1`,
        [userId],
      );
    } finally {
      await admin.end();
    }
    expect(
      (
        await new Client(t.app).post('/auth/password-reset/confirm', {
          token,
          newPassword: 'some new passphrase 1',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('an invalid token is refused before hashing, and a failed notification does not fail a committed reset', async () => {
    const bad = await new Client(t.app).post('/auth/password-reset/confirm', {
      token: 'x'.repeat(43),
      newPassword: 'a perfectly long passphrase',
    });
    expect(bad.statusCode).toBe(400);

    const { email } = await registeredClient(t.app);
    await new Client(t.app).post('/auth/password-reset/request', { email });
    const token = /#token=([A-Za-z0-9_-]+)/.exec(
      t.mailer.sent.filter((m) => m.to === email).at(-1)!.text,
    )![1]!;
    const original = t.mailer.send.bind(t.mailer);
    t.mailer.send = async (m) => {
      if (m.kind === 'PASSWORD_CHANGED') throw new Error('mail provider down');
      return original(m);
    };
    try {
      const res = await new Client(t.app).post('/auth/password-reset/confirm', {
        token,
        newPassword: 'reset despite mail outage 7',
      });
      expect(res.statusCode).toBe(204);
    } finally {
      t.mailer.send = original;
    }
    expect(
      (
        await new Client(t.app).post('/auth/login', {
          email,
          password: 'reset despite mail outage 7',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      await count(
        t.db,
        `SELECT COUNT(*) AS n FROM audit_events WHERE action = 'auth.notification_failed'`,
      ),
    ).toBeGreaterThan(0);
  });

  it('changing the password keeps the current session and revokes the others', async () => {
    const { client, email } = await registeredClient(t.app);
    const other = new Client(t.app);
    await other.post('/auth/login', { email, password: PASSWORD });
    expect(
      (
        await client.post('/auth/password/change', {
          currentPassword: 'wrong',
          newPassword: 'a brand new passphrase',
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await client.post('/auth/password/change', {
          currentPassword: PASSWORD,
          newPassword: 'a brand new passphrase',
        })
      ).statusCode,
    ).toBe(204);
    expect((await client.get('/portfolio')).statusCode).toBe(200);
    expect((await other.get('/portfolio')).statusCode).toBe(401);
  });
});

describe('rate limiting', () => {
  it('limits authentication attempts', async () => {
    const limited = await makeApp({ env: { AUTH_RATE_LIMIT_PER_MINUTE: '3' } });
    try {
      const c = new Client(limited.app);
      const codes = [];
      for (let i = 0; i < 5; i += 1)
        codes.push(
          (await c.post('/auth/login', { email: 'x@example.com', password: 'whatever long pw' }))
            .statusCode,
        );
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes.slice(3)).toEqual([429, 429]);
    } finally {
      await limited.close();
    }
  });
});

describe('proxy trust', () => {
  it('ignores client-supplied X-Forwarded-For by default (rate limit cannot be dodged)', async () => {
    const limited = await makeApp({ env: { AUTH_RATE_LIMIT_PER_MINUTE: '2' } });
    try {
      const codes = [];
      for (let i = 0; i < 4; i += 1) {
        const res = await limited.app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'x@example.com', password: 'whatever long pw' },
          headers: { 'x-synodos-csrf': '1', 'x-forwarded-for': `203.0.113.${i}` },
        });
        codes.push(res.statusCode);
      }
      expect(codes).toEqual([401, 401, 429, 429]);
    } finally {
      await limited.close();
    }
  });

  const SECRET = 'p'.repeat(40);
  const login = (app: TestContext['app'], headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'x@example.com', password: 'whatever long pw' },
      headers: { 'x-synodos-csrf': '1', ...headers },
    });

  it('keys rate limits on the client IP asserted by the authenticated web proxy', async () => {
    const limited = await makeApp({
      env: { AUTH_RATE_LIMIT_PER_MINUTE: '2', INTERNAL_PROXY_SECRET: SECRET },
    });
    try {
      const a = { 'x-synodos-proxy-auth': SECRET, 'x-synodos-client-ip': '203.0.113.10' };
      const b = { 'x-synodos-proxy-auth': SECRET, 'x-synodos-client-ip': '2001:db8::20' };
      const codesA = [];
      for (let i = 0; i < 3; i += 1) codesA.push((await login(limited.app, a)).statusCode);
      expect(codesA).toEqual([401, 401, 429]);
      // A different end user behind the same proxy is not locked out by A's failures.
      expect((await login(limited.app, b)).statusCode).toBe(401);
    } finally {
      await limited.close();
    }
  });

  it('ignores the client-IP assertion without a proxy secret, or when it is not an IP address', async () => {
    const noSecret = await makeApp({ env: { AUTH_RATE_LIMIT_PER_MINUTE: '2' } });
    try {
      const codes = [];
      for (let i = 0; i < 4; i += 1)
        codes.push(
          (await login(noSecret.app, { 'x-synodos-client-ip': `203.0.113.${i}` })).statusCode,
        );
      expect(codes).toEqual([401, 401, 429, 429]); // one shared bucket: the assertion was not trusted
    } finally {
      await noSecret.close();
    }
    const withSecret = await makeApp({
      env: { AUTH_RATE_LIMIT_PER_MINUTE: '2', INTERNAL_PROXY_SECRET: SECRET },
    });
    try {
      const codes = [];
      for (const v of ['not-an-ip', '203.0.113.5, 10.0.0.1', '999.1.1.1', ''])
        codes.push(
          (
            await login(withSecret.app, {
              'x-synodos-proxy-auth': SECRET,
              'x-synodos-client-ip': v,
            })
          ).statusCode,
        );
      expect(codes).toEqual([401, 401, 429, 429]); // malformed values fall back to the shared key
      // A direct call with a forged client IP but no proxy secret is refused outright.
      expect(
        (await login(withSecret.app, { 'x-synodos-client-ip': '198.51.100.1' })).statusCode,
      ).toBe(403);
    } finally {
      await withSecret.close();
    }
  });
});

describe('rate-limit lifecycle (fastify 5 + @fastify/rate-limit 11)', () => {
  const SECRET = 'q'.repeat(40);
  const login = (app: TestContext['app'], headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'x@example.com', password: 'whatever long pw' },
      headers: { 'x-synodos-csrf': '1', ...headers },
    });

  it('runs the proxy-secret hook before the limiter: refused direct calls never reach it and consume no bucket', async () => {
    // Fastify builds each route's onRequest chain as [instance hooks..., route hooks...] (lib/route.js),
    // and the limiter is a ROUTE-level onRequest hook (global: false + per-route config). If it ran first,
    // these forged calls would carry x-ratelimit-* headers and drain the shared fallback bucket.
    const t2 = await makeApp({
      env: { AUTH_RATE_LIMIT_PER_MINUTE: '2', INTERNAL_PROXY_SECRET: SECRET },
    });
    try {
      for (let i = 0; i < 5; i += 1) {
        const forged = await login(t2.app, { 'x-synodos-client-ip': `198.51.100.${i}` });
        expect(forged.statusCode).toBe(403);
        expect(forged.headers['x-ratelimit-remaining']).toBeUndefined();
        expect(forged.json().error.code).toBe('FORBIDDEN');
      }
      // The fallback bucket (no asserted IP) is still full: the 403s never touched the limiter.
      const first = await login(t2.app, { 'x-synodos-proxy-auth': SECRET });
      expect(first.statusCode).toBe(401);
      expect(first.headers['x-ratelimit-remaining']).toBe('1');
    } finally {
      await t2.close();
    }
  });

  it('with trusted client IP disabled (Render staging), proxied users share one bucket that forged headers cannot split', async () => {
    const t2 = await makeApp({
      env: {
        AUTH_RATE_LIMIT_PER_MINUTE: '2',
        INTERNAL_PROXY_SECRET: SECRET,
        TRUST_PROXY_HOPS: '0',
      },
    });
    try {
      const codes = [];
      for (let i = 0; i < 4; i += 1)
        codes.push(
          (
            await login(t2.app, {
              'x-synodos-proxy-auth': SECRET,
              'x-forwarded-for': `203.0.113.${i}`, // what a client could inject
            })
          ).statusCode,
        );
      expect(codes).toEqual([401, 401, 429, 429]); // safe: lock-out, never a bypass
    } finally {
      await t2.close();
    }
  });

  it('records the exact library versions this lifecycle proof was made against', async () => {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    expect(req('fastify/package.json').version).toMatch(/^5\./);
    expect(req('@fastify/rate-limit/package.json').version).toMatch(/^11\./);
  });
});

describe('honest email capability (zero-cost staging has no mail provider)', () => {
  it('a deployed console mailer is not a delivery channel; local/test console delivery remains', () => {
    const log = { error: () => undefined, info: () => undefined } as never;
    expect(new ConsoleMailer(log, 'staging').deliverable).toBe(false);
    expect(new ConsoleMailer(log, 'production').deliverable).toBe(false);
    expect(new ConsoleMailer(log, 'local').deliverable).toBe(true);
    expect(new ConsoleMailer(log, 'test').deliverable).toBe(true);
  });

  it('advertises delivery only when a mail transport can deliver', async () => {
    expect((await new Client(t.app).get('/auth/capabilities')).json()).toEqual({
      passwordResetEmail: true,
    });
    const u = await makeApp({ mailer: new MemoryMailer(false) });
    try {
      const res = await new Client(u.app).get('/auth/capabilities');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ passwordResetEmail: false });
    } finally {
      await u.close();
    }
  });

  it('without delivery, reset requests fail closed (503), identically for every address, and create no token', async () => {
    const u = await makeApp({ mailer: new MemoryMailer(false) });
    try {
      const { email, userId } = await registeredClient(u.app);
      for (const address of [email, 'nobody-at-all@example.com']) {
        const res = await new Client(u.app).post('/auth/password-reset/request', {
          email: address,
        });
        expect(res.statusCode).toBe(503);
        expect(res.json().error.code).toBe('EMAIL_DELIVERY_UNAVAILABLE');
        expect(res.json().error.message).toMatch(/No email was sent/);
      }
      expect(
        await count(u.db, 'SELECT count(*) AS n FROM password_reset_tokens WHERE user_id = $1', [
          userId,
        ]),
      ).toBe(0);
      expect(
        await count(
          u.db,
          `SELECT count(*) AS n FROM audit_events WHERE subject_user_id = $1 AND action = 'auth.password_reset_requested'`,
          [userId],
        ),
      ).toBe(0);
      expect(u.mailer.sent).toHaveLength(0);
    } finally {
      await u.close();
    }
  });
});

describe('password hashing is bounded for small instances', () => {
  it('never runs more than ARGON2_MAX_CONCURRENT argon2id operations at once, and all complete correctly', async () => {
    const burst = Array.from({ length: 8 }, (_, i) => hashPassword(`burst passphrase number ${i}`));
    expect(argon2Limiter.stats().active).toBeLessThanOrEqual(ARGON2_MAX_CONCURRENT);
    expect(argon2Limiter.stats().waiting).toBeGreaterThan(0); // the excess is queued, not run
    const hashes = await Promise.all(burst);
    const checks = await Promise.all(
      hashes.map((h, i) => verifyPassword(h, `burst passphrase number ${i}`)),
    );
    expect(checks.every(Boolean)).toBe(true);
    expect(await verifyPassword(hashes[0]!, 'wrong')).toBe(false);
    expect(argon2Limiter.stats().peak).toBeLessThanOrEqual(ARGON2_MAX_CONCURRENT);
    expect(argon2Limiter.stats()).toMatchObject({ active: 0, waiting: 0 });
  });
});

describe('operator-assisted recovery (no email provider)', () => {
  it('issues a single-use, expiring, audited link that works once and invalidates earlier links', async () => {
    const { email, userId } = await registeredClient(t.app);
    const { IdentityService } = await import('../src/auth/service');
    const { testConfig } = await import('./env');
    const identity = new IdentityService(t.db, testConfig(), new MemoryMailer(false));
    const first = await identity.issueOperatorResetLink(email);
    const second = await identity.issueOperatorResetLink(email.toUpperCase());
    const tokenOf = (link: string) => /#token=([A-Za-z0-9_-]+)$/.exec(link)![1]!;
    expect(second.link).toMatch(/\/reset-password#token=/);
    expect(second.expiresInMinutes).toBe(30);
    const confirm = (token: string) =>
      new Client(t.app).post('/auth/password-reset/confirm', {
        token,
        newPassword: 'operator reset passphrase 7',
      });
    expect((await confirm(tokenOf(first.link))).statusCode).toBe(400); // superseded
    expect((await confirm(tokenOf(second.link))).statusCode).toBe(204);
    expect((await confirm(tokenOf(second.link))).statusCode).toBe(400); // single use
    expect(
      await count(
        t.db,
        `SELECT count(*) AS n FROM audit_events WHERE subject_user_id = $1 AND action = 'auth.password_reset_issued_by_operator'`,
        [userId],
      ),
    ).toBe(2);
    expect(
      await count(t.db, `SELECT count(*) AS n FROM audit_events WHERE metadata::text LIKE $1`, [
        `%${tokenOf(second.link)}%`,
      ]),
    ).toBe(0); // the token never enters audit data
    await expect(identity.issueOperatorResetLink('nobody-here@example.com')).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
