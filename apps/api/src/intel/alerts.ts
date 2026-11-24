import type { PublicationDecision, SignalState, SignalVersionContent } from '@synodos/domain';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';
import { contentSources, lockSources, RightsEvaluator } from './currentRights';

/**
 * Opt-in, deduplicated, version-aware in-app alerts (Notion 17 §10). The channel is the in-app inbox;
 * the web app may additionally raise a browser notification only when the user granted that permission
 * in their browser. No email or SMS channel exists in the MVP (no paid provider; $0 budget).
 */

export const ALERT_RATE_LIMIT_PER_HOUR = 20;
export type AlertKind = 'ENTRY_TRIGGERED' | 'EXIT_TRIGGERED' | 'INVALIDATED' | 'EXPIRED';
const PREF_COLUMN: Record<AlertKind, string> = {
  ENTRY_TRIGGERED: 'entry_triggered',
  EXIT_TRIGGERED: 'exit_triggered',
  INVALIDATED: 'invalidated',
  EXPIRED: 'expired',
};

export interface DeliveryResult {
  recipients: number;
  inserted: number;
  duplicates: number;
  rateLimited: number;
  suppressed: string | null;
  rightsReasonCodes?: string[];
}

const STRATEGY_LABEL = {
  PROBABILITY_VALUE: 'probability/value (experimental model)',
  PRICE_SCALP: 'price scalp',
} as const;

export function alertText(
  kind: AlertKind,
  title: string,
  c: SignalVersionContent,
): { title: string; body: string } {
  const side = `BUY ${c.outcomeId.toUpperCase()}`;
  const head = {
    ENTRY_TRIGGERED: 'Entry conditions met',
    EXIT_TRIGGERED: 'Exit conditions met',
    INVALIDATED: 'Signal invalidated',
    EXPIRED: 'Signal expired',
  }[kind];
  return {
    title: `${head}: ${title}`,
    body: `${side} · ${STRATEGY_LABEL[c.strategy]} · SYNTHETIC data · PAPER only. Not advice and not a live order.`,
  };
}

/** Deliver one outbox alert job. Idempotent: UNIQUE (user_id, dedupe_key) absorbs duplicate deliveries. */
export async function deliverAlert(
  db: Db,
  payload: { signalId: string; version: number; kind: SignalState },
  now: Date,
): Promise<DeliveryResult> {
  const kind = payload.kind as AlertKind;
  const res: DeliveryResult = {
    recipients: 0,
    inserted: 0,
    duplicates: 0,
    rateLimited: 0,
    suppressed: null,
  };
  // Own keys only: the column name below is interpolated into SQL.
  if (!Object.hasOwn(PREF_COLUMN, kind)) return { ...res, suppressed: 'NOT_AN_ALERT_KIND' };
  return withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{
      proposition_id: string;
      title: string;
      content: SignalVersionContent;
      publication: PublicationDecision;
    }>(
      `SELECT s.proposition_id, p.title, v.content, v.publication FROM signal_versions v
       JOIN signals s ON s.signal_id = v.signal_id JOIN propositions p ON p.proposition_id = s.proposition_id
      WHERE v.signal_id = $1 AND v.version = $2`,
      [payload.signalId, payload.version],
    );
    const sig = rows[0];
    if (!sig) return { ...res, suppressed: 'UNKNOWN_SIGNAL_VERSION' };
    // Rights gate: a signal that may not be displayed is never pushed to anyone. The generation-time
    // decision is necessary but not sufficient (R1): the CURRENT policies must allow alert delivery,
    // evaluated under shared locks so a concurrent policy change cannot interleave with the inserts.
    if (!sig.publication.publishable) return { ...res, suppressed: 'NOT_PUBLISHABLE' };
    const sources = contentSources(sig.content);
    await lockSources(tx, sources, 'shared');
    const current = await new RightsEvaluator(tx, now).evaluate(sources, 'ALERT');
    if (!current.allowed)
      return { ...res, suppressed: 'RIGHTS_NOT_CURRENT', rightsReasonCodes: current.reasonCodes };
    const { rows: users } = await tx.query<{ user_id: string }>(
      `SELECT w.user_id FROM watchlist_items w JOIN alert_preferences a ON a.user_id = w.user_id
      WHERE w.proposition_id = $1 AND w.active AND a.enabled AND a.${PREF_COLUMN[kind]}`,
      [sig.proposition_id],
    );
    res.recipients = users.length;
    const text = alertText(kind, sig.title, sig.content);
    const expiresAt =
      kind === 'ENTRY_TRIGGERED'
        ? sig.content.expiresAt
        : new Date(now.getTime() + 24 * 3600_000).toISOString();
    for (const u of users) {
      if ((await alertsInLastHour(tx, u.user_id, now)) >= ALERT_RATE_LIMIT_PER_HOUR) {
        res.rateLimited += 1;
        continue;
      }
      const { rowCount } = await tx.query(
        `INSERT INTO alerts (user_id, signal_id, version, kind, dedupe_key, title, body, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        [
          u.user_id,
          payload.signalId,
          payload.version,
          kind,
          `${payload.signalId}:${payload.version}:${kind}`,
          text.title,
          text.body,
          expiresAt,
          now.toISOString(),
        ],
      );
      if (rowCount) res.inserted += 1;
      else res.duplicates += 1;
    }
    return res;
  });
}

async function alertsInLastHour(q: Queryable, userId: string, now: Date): Promise<number> {
  const { rows } = await q.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM alerts WHERE user_id = $1 AND created_at > $2`,
    [userId, new Date(now.getTime() - 3600_000).toISOString()],
  );
  return Number(rows[0]?.n ?? 0);
}
