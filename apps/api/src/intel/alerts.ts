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
  quiet: number;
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

/** Minute-of-day in an IANA zone (quiet hours are evaluated in the user's own time zone). */
export function minuteOfDay(at: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    return h * 60 + m;
  } catch {
    return at.getUTCHours() * 60 + at.getUTCMinutes(); // unknown zone → UTC
  }
}
export function inQuietHours(minute: number, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end; // window over midnight
}

async function suppress(
  q: Queryable,
  payload: { signalId: string; version: number; kind: string },
  reason: string,
  codes: string[] = [],
  recipients = 0,
): Promise<void> {
  await q.query(
    `INSERT INTO alert_suppressions (signal_id, version, kind, reason, reason_codes, recipients) VALUES ($1, $2, $3, $4, $5, $6)`,
    [payload.signalId, payload.version, payload.kind, reason, codes, recipients],
  );
}

/**
 * Deliver one outbox alert job (informational only: an alert can never create an order).
 *  - Rights: the generation-time decision AND the CURRENT policies must allow alert delivery (R1).
 *  - Expiry: an ENTRY_TRIGGERED alert whose signal window has already ended is not delivered.
 *  - Quiet hours: delivered to the inbox with status QUIET (no browser notification is raised for it).
 *  - Rate limit: at most ALERT_RATE_LIMIT_PER_HOUR per user. A per-user advisory lock makes the
 *    count-then-insert atomic, so concurrent workers cannot exceed it.
 *  - Idempotent: UNIQUE (user_id, dedupe_key) absorbs duplicate deliveries; a retried job is harmless.
 *  - Deep link: /signals/<id>?v=<version> (the page shows whether a newer version exists).
 */
export async function deliverAlert(
  db: Db,
  payload: { signalId: string; version: number; kind: SignalState },
  now: Date,
  o: { fence?: (tx: Queryable) => Promise<void> } = {},
): Promise<DeliveryResult> {
  const kind = payload.kind as AlertKind;
  const res: DeliveryResult = {
    recipients: 0,
    inserted: 0,
    duplicates: 0,
    rateLimited: 0,
    quiet: 0,
    suppressed: null,
  };
  // Own keys only: the column name below is interpolated into SQL.
  if (!Object.hasOwn(PREF_COLUMN, kind)) return { ...res, suppressed: 'NOT_AN_ALERT_KIND' };
  return withTransaction(db, async (tx) => {
    if (o.fence) await o.fence(tx);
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
    if (!sig.publication.publishable) {
      await suppress(tx, payload, 'NOT_PUBLISHABLE');
      return { ...res, suppressed: 'NOT_PUBLISHABLE' };
    }
    const sources = contentSources(sig.content);
    await lockSources(tx, sources, 'shared');
    const current = await new RightsEvaluator(tx, now).evaluate(sources, 'ALERT');
    if (!current.allowed) {
      await suppress(tx, payload, 'RIGHTS_NOT_CURRENT', current.reasonCodes);
      return { ...res, suppressed: 'RIGHTS_NOT_CURRENT', rightsReasonCodes: current.reasonCodes };
    }
    if (kind === 'ENTRY_TRIGGERED' && Date.parse(sig.content.expiresAt) <= now.getTime()) {
      await suppress(tx, payload, 'SIGNAL_EXPIRED_BEFORE_DELIVERY');
      return { ...res, suppressed: 'SIGNAL_EXPIRED_BEFORE_DELIVERY' };
    }
    const { rows: users } = await tx.query<{
      user_id: string;
      quiet_start_minute: number | null;
      quiet_end_minute: number | null;
      timezone: string | null;
    }>(
      `SELECT w.user_id, a.quiet_start_minute, a.quiet_end_minute, us.timezone
         FROM watchlist_items w JOIN alert_preferences a ON a.user_id = w.user_id
         LEFT JOIN user_settings us ON us.user_id = w.user_id
        WHERE w.proposition_id = $1 AND w.active AND a.enabled AND a.${PREF_COLUMN[kind]}
        ORDER BY w.user_id`,
      [sig.proposition_id],
    );
    res.recipients = users.length;
    const text = alertText(kind, sig.title, sig.content);
    const expiresAt =
      kind === 'ENTRY_TRIGGERED'
        ? sig.content.expiresAt
        : new Date(now.getTime() + 24 * 3600_000).toISOString();
    const linkPath = `/signals/${payload.signalId}?v=${payload.version}`;
    for (const u of users) {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `alert-rate:${u.user_id}`,
      ]);
      const dedupeKey = `${payload.signalId}:${payload.version}:${kind}`;
      const dup = await tx.query(`SELECT 1 FROM alerts WHERE user_id = $1 AND dedupe_key = $2`, [
        u.user_id,
        dedupeKey,
      ]);
      if (dup.rowCount) {
        res.duplicates += 1; // a retried delivery: neither a new alert nor a rate-limit event
        continue;
      }
      if ((await alertsInLastHour(tx, u.user_id, now)) >= ALERT_RATE_LIMIT_PER_HOUR) {
        res.rateLimited += 1;
        continue;
      }
      const quiet = inQuietHours(
        minuteOfDay(now, u.timezone ?? 'UTC'),
        u.quiet_start_minute,
        u.quiet_end_minute,
      );
      const { rowCount } = await tx.query(
        `INSERT INTO alerts (user_id, signal_id, version, kind, dedupe_key, title, body, expires_at, created_at, status, browser_status, link_path)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        [
          u.user_id,
          payload.signalId,
          payload.version,
          kind,
          dedupeKey,
          text.title,
          text.body,
          expiresAt,
          now.toISOString(),
          quiet ? 'QUIET' : 'DELIVERED',
          quiet ? 'SKIPPED_QUIET' : 'NOT_ATTEMPTED',
          linkPath,
        ],
      );
      if (rowCount) {
        res.inserted += 1;
        if (quiet) res.quiet += 1;
      } else res.duplicates += 1;
    }
    if (res.rateLimited) await suppress(tx, payload, 'RATE_LIMITED', [], res.rateLimited);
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

/**
 * Browser alert channel (Build 4, migration 0014). States never overstate what happened in the browser:
 *   NOT_ATTEMPTED → (one client claims) ATTEMPTING → API_INVOKED | FAILED
 *   NOT_ATTEMPTED → PERMISSION_DENIED | PERMISSION_NOT_GRANTED | UNSUPPORTED | SKIPPED_* (terminal)
 * API_INVOKED means the Notification API accepted the call; whether the user saw it is unknown and is
 * never claimed. This is the in-page Notification API, not Web Push (not implemented). The database
 * enforces forward-only transitions (alerts_browser_status_guard).
 */
export const BROWSER_PERMISSIONS = ['granted', 'denied', 'default', 'unsupported'] as const;
export type BrowserPermission = (typeof BROWSER_PERMISSIONS)[number];
export const BROWSER_OUTCOMES = ['API_INVOKED', 'FAILED'] as const;

export interface BrowserAttemptResult {
  /** true only for the single client that won the claim: it may now call the Notification API. */
  invoke: boolean;
  status: string;
}

/**
 * Decide whether this client may raise a browser notification for an alert, re-checking everything at
 * the moment of display: the browser's CURRENT permission (sent by the client, read just before the call),
 * expiry, the user's in-app opt-out and per-kind preference, quiet hours, whether the alerted version was
 * superseded, and CURRENT alert rights for the version's sources (R1; under a shared lock). Exactly one
 * client wins across tabs and devices (conditional NOT_ATTEMPTED → ATTEMPTING). Returns null when the alert
 * is not the user's.
 */
export async function claimBrowserAttempt(
  db: Db,
  userId: string,
  alertId: string,
  permission: BrowserPermission,
  now: Date,
): Promise<BrowserAttemptResult | null> {
  return withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{
      kind: AlertKind;
      version: number;
      expires_at: Date;
      browser_status: string;
      current_version: number;
      content: SignalVersionContent;
      enabled: boolean | null;
      pref: boolean | null;
      quiet_start_minute: number | null;
      quiet_end_minute: number | null;
      timezone: string | null;
    }>(
      `SELECT a.kind, a.version, a.expires_at, a.browser_status, s.current_version, v.content,
              p.enabled, CASE a.kind WHEN 'ENTRY_TRIGGERED' THEN p.entry_triggered WHEN 'EXIT_TRIGGERED' THEN p.exit_triggered
                                     WHEN 'INVALIDATED' THEN p.invalidated WHEN 'EXPIRED' THEN p.expired END AS pref,
              p.quiet_start_minute, p.quiet_end_minute, us.timezone
         FROM alerts a JOIN signals s ON s.signal_id = a.signal_id
         JOIN signal_versions v ON v.signal_id = a.signal_id AND v.version = a.version
         LEFT JOIN alert_preferences p ON p.user_id = a.user_id
         LEFT JOIN user_settings us ON us.user_id = a.user_id
        WHERE a.id = $1 AND a.user_id = $2`,
      [alertId, userId],
    );
    const a = rows[0];
    if (!a) return null;
    if (a.browser_status !== 'NOT_ATTEMPTED') return { invoke: false, status: a.browser_status };
    let decided: string;
    if (permission === 'unsupported') decided = 'UNSUPPORTED';
    else if (permission === 'denied') decided = 'PERMISSION_DENIED';
    else if (permission !== 'granted')
      decided = 'PERMISSION_NOT_GRANTED'; // never prompted automatically
    else if (a.expires_at.getTime() <= now.getTime()) decided = 'SKIPPED_EXPIRED';
    else if (!a.enabled || !a.pref) decided = 'SKIPPED_OPTED_OUT';
    else if (
      inQuietHours(minuteOfDay(now, a.timezone ?? 'UTC'), a.quiet_start_minute, a.quiet_end_minute)
    )
      decided = 'SKIPPED_QUIET';
    else if (a.current_version > a.version) decided = 'SKIPPED_SUPERSEDED';
    else {
      const sources = contentSources(a.content);
      await lockSources(tx, sources, 'shared');
      const rights = await new RightsEvaluator(tx, now).evaluate(sources, 'ALERT');
      decided = rights.allowed ? 'ATTEMPTING' : 'SKIPPED_RIGHTS';
    }
    const upd = await tx.query(
      `UPDATE alerts SET browser_status = $3, browser_updated_at = now()
        WHERE id = $1 AND user_id = $2 AND browser_status = 'NOT_ATTEMPTED'`,
      [alertId, userId, decided],
    );
    if (!upd.rowCount) {
      // Another tab or device decided first.
      const { rows: cur } = await tx.query<{ browser_status: string }>(
        `SELECT browser_status FROM alerts WHERE id = $1`,
        [alertId],
      );
      return { invoke: false, status: cur[0]?.browser_status ?? 'UNKNOWN' };
    }
    return { invoke: decided === 'ATTEMPTING', status: decided };
  });
}

/** The claiming client reports what the Notification API did (only from ATTEMPTING). */
export async function recordBrowserOutcome(
  q: Queryable,
  userId: string,
  alertId: string,
  outcome: (typeof BROWSER_OUTCOMES)[number],
): Promise<boolean> {
  const { rowCount } = await q.query(
    `UPDATE alerts SET browser_status = $3, browser_updated_at = now()
      WHERE id = $1 AND user_id = $2 AND browser_status = 'ATTEMPTING'`,
    [alertId, userId, outcome],
  );
  return (rowCount ?? 0) > 0;
}
