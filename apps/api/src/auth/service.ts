import { z } from 'zod';
import type { AppConfig } from '../config';
import { audit } from '../audit';
import { AppError } from '../errors';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';
import type { Mailer } from '../mail/mailer';
import { defaultRiskPolicy } from '../trading/defaults';
import { getDummyHash, hashPassword, newToken, tokenHash, verifyPassword } from './crypto';

export const Email = z
  .email()
  .max(320)
  .transform((e) => e.trim());
// NIST SP 800-63B: length over composition rules. 128 cap bounds hashing cost.
export const Password = z.string().min(12, 'Password must be at least 12 characters').max(128);

export interface AuthUser {
  id: string;
  email: string;
  displayName: string | null;
  emailVerified: boolean;
}

export interface SessionContext {
  user: AuthUser;
  sessionId: string;
}

const INVALID_CREDENTIALS = () => new AppError('UNAUTHENTICATED', 401, 'Invalid email or password');

function normalize(email: string): string {
  return email.trim().toLowerCase();
}

export class IdentityService {
  constructor(
    private readonly db: Db,
    private readonly config: AppConfig,
    private readonly mailer: Mailer,
  ) {}

  private assertPasswordAcceptable(password: string, email: string): void {
    const local = normalize(email).split('@')[0] ?? '';
    if (local.length >= 4 && password.toLowerCase().includes(local)) {
      throw new AppError('VALIDATION_FAILED', 400, 'Password must not contain your email name');
    }
  }

  async register(input: {
    email: string;
    password: string;
    displayName: string | null;
  }): Promise<{ user: AuthUser; token: string }> {
    const email = Email.parse(input.email);
    Password.parse(input.password);
    this.assertPasswordAcceptable(input.password, email);
    const passwordHash = await hashPassword(input.password);
    try {
      return await withTransaction(this.db, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO users (email, email_normalized, display_name, password_hash) VALUES ($1, $2, $3, $4) RETURNING id`,
          [email, normalize(email), input.displayName, passwordHash],
        );
        const userId = rows[0]!.id;
        await tx.query('INSERT INTO user_settings (user_id) VALUES ($1)', [userId]);
        await tx.query('INSERT INTO risk_policies (user_id, version, policy) VALUES ($1, 1, $2)', [
          userId,
          JSON.stringify(defaultRiskPolicy(this.config.PAPER_STARTING_CASH)),
        ]);
        const { rows: p } = await tx.query<{ id: string }>(
          `INSERT INTO portfolios (user_id, mode, starting_cash) VALUES ($1, 'PAPER', $2) RETURNING id`,
          [userId, this.config.PAPER_STARTING_CASH],
        );
        await tx.query(
          `INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, amount, currency, memo)
           VALUES ($1, $2, 'SIMULATED_DEPOSIT', $3, 'USD', 'Simulated paper capital — not real funds')`,
          [p[0]!.id, userId, this.config.PAPER_STARTING_CASH],
        );
        const token = await this.createSession(tx, userId);
        await audit(tx, {
          actorType: 'USER',
          actorId: userId,
          subjectUserId: userId,
          action: 'auth.registered',
        });
        return {
          user: { id: userId, email, displayName: input.displayName, emailVerified: false },
          token,
        };
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        // Known limitation (readiness A-5): reveals that the address is registered. Mitigated by rate limiting.
        throw new AppError('CONFLICT', 409, 'Unable to register with these details');
      }
      throw err;
    }
  }

  async login(input: {
    email: string;
    password: string;
  }): Promise<{ user: AuthUser; token: string }> {
    const email = normalize(input.email);
    const { rows } = await this.db.query<{
      id: string;
      email: string;
      display_name: string | null;
      password_hash: string;
      status: string;
      email_verified_at: Date | null;
    }>(
      'SELECT id, email, display_name, password_hash, status, email_verified_at FROM users WHERE email_normalized = $1',
      [email],
    );
    const row = rows[0];
    if (!row) {
      await verifyPassword(await getDummyHash(), input.password); // equalise timing
      throw INVALID_CREDENTIALS();
    }
    const ok = await verifyPassword(row.password_hash, input.password);
    if (!ok || row.status !== 'ACTIVE') {
      await audit(this.db, {
        actorType: 'USER',
        actorId: null,
        subjectUserId: row.id,
        action: 'auth.login_failed',
      });
      throw INVALID_CREDENTIALS();
    }
    const token = await withTransaction(this.db, async (tx) => {
      const t = await this.createSession(tx, row.id);
      await audit(tx, {
        actorType: 'USER',
        actorId: row.id,
        subjectUserId: row.id,
        action: 'auth.login',
      });
      return t;
    });
    return {
      user: {
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        emailVerified: !!row.email_verified_at,
      },
      token,
    };
  }

  private async createSession(q: Queryable, userId: string): Promise<string> {
    const token = newToken();
    const now = Date.now();
    await q.query(
      `INSERT INTO sessions (user_id, token_hash, idle_expires_at, absolute_expires_at) VALUES ($1, $2, $3, $4)`,
      [
        userId,
        tokenHash(token),
        new Date(now + this.config.SESSION_IDLE_HOURS * 3600_000),
        new Date(now + this.config.SESSION_ABSOLUTE_DAYS * 86_400_000),
      ],
    );
    return token;
  }

  /** Resolve a session token. Sliding idle expiry, capped by the absolute expiry. */
  async authenticate(token: string | undefined): Promise<SessionContext | null> {
    if (!token || token.length > 200) return null;
    const { rows } = await this.db.query<{
      session_id: string;
      user_id: string;
      email: string;
      display_name: string | null;
      email_verified_at: Date | null;
      last_seen_at: Date;
      absolute_expires_at: Date;
    }>(
      `SELECT s.id AS session_id, u.id AS user_id, u.email, u.display_name, u.email_verified_at, s.last_seen_at, s.absolute_expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.idle_expires_at > now()
          AND s.absolute_expires_at > now() AND u.status = 'ACTIVE'`,
      [tokenHash(token)],
    );
    const r = rows[0];
    if (!r) return null;
    if (Date.now() - r.last_seen_at.getTime() > 5 * 60_000) {
      const idle = new Date(
        Math.min(
          Date.now() + this.config.SESSION_IDLE_HOURS * 3600_000,
          r.absolute_expires_at.getTime(),
        ),
      );
      await this.db.query(
        'UPDATE sessions SET last_seen_at = now(), idle_expires_at = $2 WHERE id = $1',
        [r.session_id, idle],
      );
    }
    return {
      sessionId: r.session_id,
      user: {
        id: r.user_id,
        email: r.email,
        displayName: r.display_name,
        emailVerified: !!r.email_verified_at,
      },
    };
  }

  async logout(ctx: SessionContext): Promise<void> {
    await this.db.query(
      `UPDATE sessions SET revoked_at = now(), revoked_reason = 'LOGOUT' WHERE id = $1 AND revoked_at IS NULL`,
      [ctx.sessionId],
    );
    await audit(this.db, {
      actorType: 'USER',
      actorId: ctx.user.id,
      subjectUserId: ctx.user.id,
      action: 'auth.logout',
    });
  }

  /** True only when emails (reset links) actually reach recipients in this environment. */
  get emailDeliveryAvailable(): boolean {
    return this.mailer.deliverable;
  }

  /**
   * Resolves without revealing whether the account exists. Fails closed with 503 when no mail
   * transport can deliver: the check runs before any lookup (so it reveals nothing about accounts)
   * and before a token exists (so no unusable reset secret is ever created or logged).
   */
  async requestPasswordReset(emailInput: string): Promise<void> {
    if (!this.mailer.deliverable)
      throw new AppError(
        'EMAIL_DELIVERY_UNAVAILABLE',
        503,
        'Password reset by email is not available in this environment. No email was sent.',
      );
    const parsed = Email.safeParse(emailInput);
    if (!parsed.success) return;
    const { rows } = await this.db.query<{ id: string; email: string }>(
      `SELECT id, email FROM users WHERE email_normalized = $1 AND status = 'ACTIVE'`,
      [normalize(parsed.data)],
    );
    const user = rows[0];
    if (!user) return;
    const token = await this.createResetToken(
      user.id,
      'USER',
      null,
      'auth.password_reset_requested',
    );
    // Token travels in the URL fragment: browsers do not send fragments to servers or in Referer headers.
    await this.mailer.send({
      to: user.email,
      kind: 'PASSWORD_RESET',
      subject: 'Reset your SYNODOS password',
      text: `Use this link within ${this.config.PASSWORD_RESET_TTL_MINUTES} minutes to reset your password:\n${this.config.PUBLIC_WEB_URL}/reset-password#token=${token}\n\nIf you did not request this, ignore this email.`,
    });
  }

  /** Single-use reset token for `userId` (only the newest is valid), stored hashed, audited. */
  private async createResetToken(
    userId: string,
    actorType: 'USER' | 'SYSTEM',
    actorId: string | null,
    action: string,
  ): Promise<string> {
    const token = newToken();
    await withTransaction(this.db, async (tx) => {
      // Only the newest token is valid.
      await tx.query(
        'UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
        [userId],
      );
      await tx.query(
        'INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
        [
          userId,
          tokenHash(token),
          new Date(Date.now() + this.config.PASSWORD_RESET_TTL_MINUTES * 60_000),
        ],
      );
      await audit(tx, { actorType, actorId, subjectUserId: userId, action });
    });
    return token;
  }

  /**
   * Operator-assisted recovery for staging without an email provider (scripts: admin:reset-link). The
   * operator verifies the tester's identity out of band, then delivers the link out of band. The token
   * has the same single-use, expiring, hashed-at-rest properties as an emailed one; the action is audited
   * and the token never enters logs or audit metadata.
   */
  async issueOperatorResetLink(
    emailInput: string,
  ): Promise<{ link: string; expiresInMinutes: number }> {
    const parsed = Email.safeParse(emailInput);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 400, 'Invalid email address');
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT id FROM users WHERE email_normalized = $1 AND status = 'ACTIVE'`,
      [normalize(parsed.data)],
    );
    if (!rows[0]) throw new AppError('NOT_FOUND', 404, 'No active account for that address');
    const token = await this.createResetToken(
      rows[0].id,
      'SYSTEM',
      null,
      'auth.password_reset_issued_by_operator',
    );
    return {
      link: `${this.config.PUBLIC_WEB_URL}/reset-password#token=${token}`,
      expiresInMinutes: this.config.PASSWORD_RESET_TTL_MINUTES,
    };
  }

  async confirmPasswordReset(token: string, newPassword: string): Promise<void> {
    Password.parse(newPassword);
    // Validate the token BEFORE the deliberately expensive argon2id hash, so invalid or replayed tokens
    // cannot be used to burn CPU (rate limiting bounds the rest). Re-checked under lock below.
    const { rows: pre } = await this.db.query<{ email: string }>(
      `SELECT u.email FROM password_reset_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now()`,
      [tokenHash(token)],
    );
    if (!pre[0])
      throw new AppError('VALIDATION_FAILED', 400, 'Reset link is invalid or has expired');
    this.assertPasswordAcceptable(newPassword, pre[0].email);
    const passwordHash = await hashPassword(newPassword);
    const email = await withTransaction(this.db, async (tx) => {
      const { rows } = await tx.query<{ id: string; user_id: string; email: string }>(
        `SELECT t.id, t.user_id, u.email FROM password_reset_tokens t JOIN users u ON u.id = t.user_id
          WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now() FOR UPDATE OF t`,
        [tokenHash(token)],
      );
      const t = rows[0];
      if (!t) throw new AppError('VALIDATION_FAILED', 400, 'Reset link is invalid or has expired');
      this.assertPasswordAcceptable(newPassword, t.email);
      await tx.query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [t.id]);
      await tx.query(
        'UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1',
        [t.user_id, passwordHash],
      );
      await tx.query(
        `UPDATE sessions SET revoked_at = now(), revoked_reason = 'PASSWORD_RESET' WHERE user_id = $1 AND revoked_at IS NULL`,
        [t.user_id],
      );
      await audit(tx, {
        actorType: 'USER',
        actorId: t.user_id,
        subjectUserId: t.user_id,
        action: 'auth.password_reset_completed',
      });
      return t.email;
    });
    // The reset is committed; a notification failure must not report the reset itself as failed.
    await this.notify({
      to: email,
      kind: 'PASSWORD_CHANGED',
      subject: 'Your SYNODOS password was changed',
      text: 'Your password was just reset. All sessions were signed out. If this was not you, reset your password immediately.',
    });
  }

  /** Best-effort notification after a committed change; failures are audited, never surfaced as success/failure of the change. */
  private async notify(message: Parameters<Mailer['send']>[0]): Promise<void> {
    try {
      await this.mailer.send(message);
    } catch {
      await audit(this.db, {
        actorType: 'SYSTEM',
        actorId: null,
        subjectUserId: null,
        action: 'auth.notification_failed',
        metadata: { kind: message.kind },
      }).catch(() => undefined);
    }
  }

  async changePassword(ctx: SessionContext, current: string, next: string): Promise<void> {
    Password.parse(next);
    const { rows } = await this.db.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [ctx.user.id],
    );
    if (!rows[0] || !(await verifyPassword(rows[0].password_hash, current))) {
      throw new AppError('UNAUTHENTICATED', 401, 'Current password is incorrect');
    }
    this.assertPasswordAcceptable(next, ctx.user.email);
    const passwordHash = await hashPassword(next);
    await withTransaction(this.db, async (tx) => {
      await tx.query(
        'UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1',
        [ctx.user.id, passwordHash],
      );
      await tx.query(
        `UPDATE sessions SET revoked_at = now(), revoked_reason = 'PASSWORD_CHANGED' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [ctx.user.id, ctx.sessionId],
      );
      await audit(tx, {
        actorType: 'USER',
        actorId: ctx.user.id,
        subjectUserId: ctx.user.id,
        action: 'auth.password_changed',
      });
    });
  }
}
