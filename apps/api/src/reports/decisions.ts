import { z } from 'zod';
import { evaluateDataRights, type VenueId } from '@synodos/domain';
import { withSnapshot, type Db, type Tx } from '../db/pool';
import { AppError } from '../errors';
import { decodeCursor, encodeCursor, filterHash } from '../intel/cursor';
import { loadDataRightsPolicy } from '../trading/referenceData';
import { currentSignalRights, SIGNAL_CHECKS, WITHHELD, type SignalRights } from './signalRedaction';

interface DecisionRow {
  id: string;
  purpose: 'ENTRY' | 'EXIT';
  engine: string;
  trade_type: string;
  market_id: string;
  outcome_id: string;
  decision: 'ALLOW' | 'REJECT';
  reason_codes: string[];
  risk_policy_id: string;
  risk_policy_version: number;
  created_at: Date;
  created_at_text: string;
  /** The report an entry created, or the one an exit belongs to. */
  report_id: string | null;
}

const COLUMNS = `d.id, d.purpose, d.engine, d.trade_type, d.market_id, d.outcome_id, d.decision, d.reason_codes,
  d.risk_policy_id, d.risk_policy_version, d.created_at,
  to_char(d.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_text,
  COALESCE(r.id, x.id) AS report_id`;
/** An exit names its report in the request; the join keeps it within the same user. */
const FROM = `trade_decisions d
  LEFT JOIN trade_reports r ON r.decision_id = d.id
  LEFT JOIN trade_reports x ON x.user_id = d.user_id
   AND x.id = CASE WHEN d.purpose = 'EXIT' THEN (d.request->>'reportId')::uuid END`;

const toItem = (d: DecisionRow) => ({
  decisionId: d.id,
  purpose: d.purpose,
  engine: d.engine,
  tradeType: d.trade_type,
  marketId: d.market_id,
  outcomeId: d.outcome_id,
  decision: d.decision,
  reasonCodes: d.reason_codes,
  riskPolicyVersion: d.risk_policy_version,
  createdAt: d.created_at,
  reportId: d.report_id,
  // Rejected candidates are decisions, never "trades".
  classification:
    d.decision === 'REJECT'
      ? 'REJECTED_CANDIDATE'
      : d.purpose === 'ENTRY'
        ? 'AUTHORIZED_ENTRY'
        : 'AUTHORIZED_EXIT',
});

const CursorKey = z.tuple([z.iso.datetime(), z.uuid()]);

/** Newest first; the cursor neither repeats nor skips a decision. */
export async function readDecisions(
  db: Db,
  userId: string,
  page: { limit: number; cursor?: string },
) {
  const hash = filterHash('decisions', {});
  const key = decodeCursor(page.cursor, hash);
  const after = key && CursorKey.safeParse(key);
  if (after && !after.success) throw new AppError('VALIDATION_FAILED', 400, 'Invalid cursor');
  const { rows } = await db.query<DecisionRow>(
    `SELECT ${COLUMNS} FROM ${FROM}
      WHERE d.user_id = $1
        AND ($2::timestamptz IS NULL OR (d.created_at, d.id) < ($2::timestamptz, $3::uuid))
      ORDER BY d.created_at DESC, d.id DESC LIMIT $4`,
    [userId, after?.data?.[0] ?? null, after?.data?.[1] ?? null, page.limit + 1],
  );
  const shown = rows.slice(0, page.limit);
  const last = shown.at(-1);
  return {
    items: shown.map(toItem),
    nextCursor:
      rows.length > page.limit && last ? encodeCursor([last.created_at_text, last.id], hash) : null,
  };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
const pick = (o: Json | null, keys: readonly string[]): Json =>
  Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o![k]]));

/** Only named parts are returned, so anything stored later is private until it is added here. */
const REQUEST_KEYS = [
  'quantity',
  'limitPrice',
  'timeInForce',
  'forecastId',
  'probability',
  'scalp',
  'rationale',
  'reason',
  'note',
] as const;
const EVALUATION_KEYS = [
  'evaluatedAt',
  'market',
  'outcome',
  'book',
  'probability',
  'scalp',
  'capability',
  'dataRights',
  'feeSchedule',
  'sizing',
  'account',
  'bookSnapshotId',
  'expectedExitQuantity',
  'expectedAveragePrice',
] as const;
/** Checks whose text quotes a price, or a figure from which one follows. */
const PRICE_CHECKS = new Set([
  'DEPTH_SUFFICIENT',
  'SPREAD_WITHIN_LIMIT',
  'POSITION_NOTIONAL_LIMIT',
  'MAX_LOSS_LIMIT',
  'NET_EDGE_ABOVE_FLOOR',
  'STOP_BELOW_BID',
  'EXIT_DEPTH_SUFFICIENT',
  'STOP_LOSS_WITHIN_PLAN',
  'CAPITAL_AVAILABLE',
  'MARKET_EXPOSURE_LIMIT',
]);

interface Check {
  code: string;
  passed: boolean;
  detail: string;
}

/** One stored decision with the checks it was measured against and the inputs it was made from. */
export async function readDecision(db: Db, userId: string, decisionId: string, at: Date) {
  return withSnapshot(db, async (tx) => {
    const { rows } = await tx.query<
      DecisionRow & {
        order_id: string | null;
        evaluation: Json;
        request: Json;
        question: string;
        venue_id: VenueId;
      }
    >(
      `SELECT ${COLUMNS}, d.evaluation, d.request, m.question, m.venue_id,
              (SELECT o.id FROM orders o
                WHERE o.report_id = COALESCE(r.id, x.id) AND o.decision_id = d.id) AS order_id
         FROM ${FROM} JOIN markets m ON m.market_id = d.market_id
        WHERE d.id = $1 AND d.user_id = $2`,
      [decisionId, userId],
    );
    const d = rows[0];
    if (!d) throw new AppError('NOT_FOUND', 404, 'Decision not found');

    const risk = obj(d.evaluation.risk);
    let checks = (Array.isArray(risk?.checks) ? risk.checks : []) as Check[];
    let inputs = pick(d.request, REQUEST_KEYS);
    let evaluation = pick(d.evaluation, EVALUATION_KEYS);
    const hide = (codes: ReadonlySet<string>) =>
      (checks = checks.map((c) => (codes.has(c.code) ? { ...c, detail: WITHHELD } : c)));

    const display = evaluateDataRights(await loadDataRightsPolicy(tx, d.venue_id), {
      venue: d.venue_id,
      category: 'ORDER_BOOKS',
      purpose: 'CUSTOMER_DISPLAY',
      form: 'NORMALIZED',
      at,
    });
    if (display.outcome !== 'ALLOW') {
      evaluation = withhold(evaluation, [
        'book',
        'probability',
        'scalp',
        'sizing',
        'expectedExitQuantity',
        'expectedAveragePrice',
      ]);
      hide(PRICE_CHECKS);
    }

    const signalRights = await signalRightsOf(tx, d, at);
    if (signalRights && !signalRights.allowed) {
      inputs = withhold(inputs, ['probability', 'scalp', 'rationale', 'note']);
      evaluation = withhold(evaluation, ['probability', 'scalp']);
      hide(SIGNAL_CHECKS);
    }

    return {
      label: 'PAPER / SIMULATED',
      ...toItem(d),
      question: d.question,
      venue: d.venue_id,
      orderId: d.order_id,
      riskPolicyId: d.risk_policy_id,
      riskServiceVersion: typeof risk?.serviceVersion === 'string' ? risk.serviceVersion : null,
      checks,
      inputs,
      evaluation,
      priceDisplay: { allowed: display.outcome === 'ALLOW', reasonCodes: display.reasonCodes },
      signalRights,
    };
  });
}

const withhold = (o: Json, keys: string[]): Json =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, keys.includes(k) ? null : v]));

const SIGNAL_SUMMARY = /^Paper entry against signal ([0-9a-f-]{36}) v(\d+) /;

/**
 * Current rights for a decision made from a signal; null when it was not. New decisions name the signal.
 * Older ones are recognised by the summary the signal entry writes. A signal that cannot be found is
 * treated as not permitted.
 */
async function signalRightsOf(
  tx: Tx,
  d: {
    request: Json;
    evaluation: Json;
    venue_id: string;
    purpose: string;
    report_id: string | null;
  },
  at: Date,
): Promise<SignalRights | null> {
  const named = obj(d.evaluation.signal);
  const summary = obj(d.request.rationale)?.summary;
  const old = typeof summary === 'string' ? SIGNAL_SUMMARY.exec(summary) : null;
  let ref: { id: string; version: number } | null = named
    ? { id: String(named.signalId), version: Number(named.signalVersion) }
    : old
      ? { id: old[1]!, version: Number(old[2]) }
      : null;
  if (!ref && d.purpose === 'EXIT' && d.report_id) {
    const { rows } = await tx.query<{ id: string; version: number }>(
      'SELECT signal_id AS id, version FROM signal_paper_links WHERE report_id = $1',
      [d.report_id],
    );
    ref = rows[0] ?? null;
  }
  const bySource = obj(d.request.probability)?.source === 'SIGNAL_MODEL_EXPERIMENTAL';
  if (!ref && !bySource) return null;
  const { rows } =
    ref && z.uuid().safeParse(ref.id).success && Number.isSafeInteger(ref.version)
      ? await tx.query<{ content: Json }>(
          'SELECT content FROM signal_versions WHERE signal_id = $1 AND version = $2',
          [ref.id, ref.version],
        )
      : { rows: [] };
  if (!rows[0]) return { allowed: false, uses: ['DISPLAY'], reasonCodes: ['SIGNAL_NOT_FOUND'] };
  return currentSignalRights(
    tx,
    at,
    { signalContent: rows[0].content, plan: { listing: { venueId: d.venue_id } } },
    ['DISPLAY'],
  );
}
