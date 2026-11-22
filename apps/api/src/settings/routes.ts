import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DecimalString, dec, decimalWhere } from '@synodos/domain';
import { audit } from '../audit';
import type { Db } from '../db/pool';
import { withTransaction } from '../db/pool';
import { AppError } from '../errors';
import { authOf, requireAuth } from '../http/security';
import { loadRiskPolicy } from '../trading/repository';

const Preferences = z.object({
  displayName: z.string().trim().min(1).max(100).nullable(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown time zone'),
  defaultTimeInForce: z.enum(['IOC', 'FOK']),
  emailNotifications: z.boolean(),
});

const PositiveMoney = DecimalString.refine(
  decimalWhere((d) => d.greaterThan(0) && d.lessThanOrEqualTo(dec('10000000'))),
  'Must be > 0 and ≤ 10,000,000',
);
const Fraction = DecimalString.refine(
  decimalWhere((d) => d.greaterThan(0) && d.lessThanOrEqualTo(dec('1'))),
  'Must be in (0, 1]',
);
const RiskPolicyInput = z.object({
  maxQuoteAgeMs: z.number().int().min(1000).max(300_000),
  maxSpread: Fraction,
  minFillRatio: Fraction,
  maxPositionNotional: PositiveMoney,
  maxLossPerTrade: PositiveMoney,
  maxMarketExposure: PositiveMoney,
  dailyLossLimit: PositiveMoney,
  minNetEdgePerUnit: DecimalString.refine(
    decimalWhere((d) => d.greaterThanOrEqualTo(dec('0')) && d.lessThan(dec('1'))),
    'Must be in [0, 1)',
  ),
  scalpEntriesEnabled: z.boolean(),
  scalpMaxHoldSeconds: z
    .number()
    .int()
    .min(60)
    .max(7 * 24 * 3600),
  scalpResolutionBufferSeconds: z
    .number()
    .int()
    .min(0)
    .max(30 * 24 * 3600),
});

export function registerSettingsRoutes(app: FastifyInstance, db: Db): void {
  const guard = { preHandler: requireAuth };

  app.get('/settings', guard, async (req) => {
    const ctx = authOf(req);
    const { rows } = await db.query(
      `SELECT timezone, default_time_in_force, email_notifications FROM user_settings WHERE user_id = $1`,
      [ctx.user.id],
    );
    const s = rows[0];
    const policy = await loadRiskPolicy(db, ctx.user.id);
    return {
      profile: ctx.user,
      preferences: {
        displayName: ctx.user.displayName,
        timezone: s.timezone,
        defaultTimeInForce: s.default_time_in_force,
        emailNotifications: s.email_notifications,
      },
      riskPolicy: policy,
      executionMode: {
        mode: 'PAPER',
        liveTradingAvailable: false,
        note: 'Live trading is not part of this release.',
      },
    };
  });

  app.put('/settings/preferences', guard, async (req) => {
    const ctx = authOf(req);
    const body = Preferences.parse(req.body);
    await withTransaction(db, async (tx) => {
      await tx.query(`UPDATE users SET display_name = $2, updated_at = now() WHERE id = $1`, [
        ctx.user.id,
        body.displayName,
      ]);
      await tx.query(
        `UPDATE user_settings SET timezone = $2, default_time_in_force = $3, email_notifications = $4, updated_at = now() WHERE user_id = $1`,
        [ctx.user.id, body.timezone, body.defaultTimeInForce, body.emailNotifications],
      );
      await audit(tx, {
        actorType: 'USER',
        actorId: ctx.user.id,
        subjectUserId: ctx.user.id,
        action: 'settings.preferences_updated',
      });
    });
    return { preferences: body };
  });

  /** Risk policy changes create a NEW version; earlier versions stay referenced by past reports. */
  app.put('/settings/risk-policy', guard, async (req) => {
    const ctx = authOf(req);
    const body = RiskPolicyInput.parse(req.body);
    if (dec(body.maxLossPerTrade).greaterThan(dec(body.maxPositionNotional))) {
      throw new AppError(
        'VALIDATION_FAILED',
        400,
        'maxLossPerTrade cannot exceed maxPositionNotional',
      );
    }
    const version = await withTransaction(db, async (tx) => {
      await tx.query('SELECT id FROM portfolios WHERE user_id = $1 FOR UPDATE', [ctx.user.id]);
      const { rows } = await tx.query<{ v: number }>(
        'SELECT COALESCE(MAX(version), 0) AS v FROM risk_policies WHERE user_id = $1',
        [ctx.user.id],
      );
      const next = Number(rows[0]!.v) + 1;
      await tx.query('INSERT INTO risk_policies (user_id, version, policy) VALUES ($1, $2, $3)', [
        ctx.user.id,
        next,
        JSON.stringify(body),
      ]);
      await audit(tx, {
        actorType: 'USER',
        actorId: ctx.user.id,
        subjectUserId: ctx.user.id,
        action: 'settings.risk_policy_versioned',
        metadata: { version: next },
      });
      return next;
    });
    return { riskPolicy: await loadRiskPolicy(db, ctx.user.id), version };
  });
}
