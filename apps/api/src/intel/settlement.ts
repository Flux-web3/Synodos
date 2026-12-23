import {
  assertAccountingScale,
  dec,
  deriveUnderlyingFeatures,
  evaluateSourceRights,
  FEATURE_SET_VERSION,
  PROBABILITY_MODEL_VERSION,
  resolveThreshold,
  scoreBySegment,
  scoreForecasts,
  settle,
  thresholdProbability,
  ThresholdTerms,
  observationInstant,
  type Decimal,
  type ForecastScore,
  type ResolvedOutcome,
} from '@synodos/domain';
import {
  replayPropositions,
  SYNTHETIC_INSTRUMENTS,
  SYNTHETIC_TIMEFRAME_SEC,
  syntheticBars,
  syntheticObservedValue,
} from '@synodos/venues';
import { audit } from '../audit';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';
import { executionModelSql } from '../portfolio/reportFacts';
import { payoutIfTrue } from '../trading/payout';
import { appendReportEvent } from '../trading/repository';
import { insertProposition, loadSourcePolicy } from './catalog';
import type { IntelUniverse } from './universe';

/** Seconds after the observation instant before a synthetic resolution is treated as final. */
export const FINALITY_DELAY_MS = 5 * 60_000;
const ACTOR = 'system:settlement';

export type ObservedValueFn = (instrumentId: string, at: Date, asOf: Date) => Decimal | null;

export interface SettlementResult {
  resolved: { propositionId: string; outcome: string }[];
  skipped: { propositionId: string; reason: string }[];
  /** Nothing of these was changed; they are tried again by the next run. */
  failed: { propositionId: string; error: string }[];
  settledReports: number;
}

/**
 * Synthetic settlement. One resolution per proposition (PK) and one settlement per report (PK), so a
 * retried or concurrent job can never resolve twice or pay out twice. Unresolvable outcomes are left
 * open (never guessed); unknown source rights block resolution (fail closed). One proposition that cannot be
 * settled holds back no other; the caller has to report `failed`.
 */
export async function settlePropositions(
  db: Db,
  now: Date,
  observed?: ObservedValueFn,
  universe?: IntelUniverse,
): Promise<SettlementResult> {
  const observedFn: ObservedValueFn =
    observed ?? universe?.observation.observedValue ?? syntheticObservedValue;
  const instruments = universe?.observation.instruments ?? SYNTHETIC_INSTRUMENTS;
  const res: SettlementResult = { resolved: [], skipped: [], failed: [], settledReports: 0 };
  const { rows } = await db.query<{
    proposition_id: string;
    terms: unknown;
    kind: 'THRESHOLD' | 'BINARY_EVENT';
  }>(
    `SELECT p.proposition_id, p.terms, p.kind FROM propositions p
      WHERE p.mode = 'LIVE_SYNTHETIC' AND p.observe_at <= $1
        AND (NOT EXISTS (SELECT 1 FROM proposition_resolutions r WHERE r.proposition_id = p.proposition_id)
             OR EXISTS (SELECT 1 FROM venue_listings l JOIN positions pos ON pos.market_id = l.market_id AND pos.status = 'OPEN'
                         WHERE l.proposition_id = p.proposition_id))
      ORDER BY p.proposition_id`,
    [new Date(now.getTime() - FINALITY_DELAY_MS).toISOString()],
  );
  const settleRow = async (row: (typeof rows)[number]): Promise<void> => {
    if (row.kind === 'BINARY_EVENT') {
      // Binary events resolve from the fixture's recorded outcome; disputed ones are never settled.
      if (universe?.disputed(row.proposition_id)) {
        res.skipped.push({ propositionId: row.proposition_id, reason: 'DISPUTED' });
        return;
      }
      const recorded = universe?.binaryOutcome(row.proposition_id) ?? null;
      if (!recorded) {
        res.skipped.push({ propositionId: row.proposition_id, reason: 'UNRESOLVABLE' });
        return;
      }
      const n = await withTransaction(db, async (tx) => {
        await tx.query(
          `INSERT INTO proposition_resolutions (proposition_id, outcome, observed_value, compared_value, method, source, data_class)
           VALUES ($1, $2, NULL, NULL, 'synthetic-recorded-outcome-v1', 'synthetic-universe-fixture', 'SYNTHETIC') ON CONFLICT (proposition_id) DO NOTHING`,
          [row.proposition_id, recorded],
        );
        await markResolved(tx, row.proposition_id);
        const { rows: fin } = await tx.query<{ outcome: 'YES' | 'NO' | 'VOID' }>(
          `SELECT outcome FROM proposition_resolutions WHERE proposition_id = $1`,
          [row.proposition_id],
        );
        return settleOpenPositions(tx, row.proposition_id, fin[0]!.outcome);
      });
      res.resolved.push({ propositionId: row.proposition_id, outcome: recorded });
      res.settledReports += n;
      return;
    }
    const terms = ThresholdTerms.parse(row.terms);
    const inst = instruments.find((i) => i.instrumentId === terms.referenceId);
    if (!inst) {
      res.skipped.push({ propositionId: row.proposition_id, reason: 'UNKNOWN_REFERENCE' });
      return;
    }
    const rights = evaluateSourceRights(await loadSourcePolicy(db, inst.sourceId), 'STORAGE', now);
    if (rights.outcome !== 'ALLOW') {
      res.skipped.push({
        propositionId: row.proposition_id,
        reason: `RESOLUTION_SOURCE_${rights.reasonCodes.join('_')}`,
      });
      return;
    }
    const at = new Date(observationInstant(terms));
    const resolution = resolveThreshold(terms, observedFn(inst.instrumentId, at, now));
    if (resolution.outcome === 'UNRESOLVABLE') {
      res.skipped.push({ propositionId: row.proposition_id, reason: 'UNRESOLVABLE' });
      return;
    }
    const settled = await withTransaction(db, async (tx) => {
      await tx.query(
        `INSERT INTO proposition_resolutions (proposition_id, outcome, observed_value, compared_value, method, source, data_class)
         VALUES ($1, $2, $3, $4, $5, $6, 'SYNTHETIC') ON CONFLICT (proposition_id) DO NOTHING`,
        [
          row.proposition_id,
          resolution.outcome,
          resolution.observedValue,
          resolution.comparedValue,
          resolution.method,
          inst.sourceId,
        ],
      );
      await markResolved(tx, row.proposition_id);
      const { rows: fin } = await tx.query<{ outcome: 'YES' | 'NO' | 'VOID' }>(
        `SELECT outcome FROM proposition_resolutions WHERE proposition_id = $1`,
        [row.proposition_id],
      );
      const outcome = fin[0]!.outcome; // the recorded (first) resolution is authoritative
      return settleOpenPositions(tx, row.proposition_id, outcome);
    });
    res.resolved.push({ propositionId: row.proposition_id, outcome: resolution.outcome });
    res.settledReports += settled;
  };
  for (const row of rows) {
    try {
      await settleRow(row);
    } catch (err) {
      res.failed.push({ propositionId: row.proposition_id, error: (err as Error).message });
    }
  }
  return res;
}

async function markResolved(tx: Queryable, propositionId: string): Promise<void> {
  await tx.query(
    `UPDATE catalog_entity_state SET status = 'RESOLVED', updated_at = now() WHERE entity_kind = 'PROPOSITION' AND entity_id = $1`,
    [propositionId],
  );
}

async function settleOpenPositions(
  tx: Queryable,
  propositionId: string,
  outcome: 'YES' | 'NO' | 'VOID',
): Promise<number> {
  const { rows } = await tx.query<{
    report_id: string;
    user_id: string;
    portfolio_id: string;
    market_id: string;
    outcome_id: string;
    yes_outcome_id: string;
    canonical: { outcomes: { outcomeId: string; payoutIfTrue?: string }[] };
    base_currency: string;
  }>(
    `SELECT r.id AS report_id, r.user_id, r.portfolio_id, p.market_id, p.outcome_id, l.yes_outcome_id, m.canonical,
            pf.base_currency
       FROM venue_listings l
       JOIN positions p ON p.market_id = l.market_id AND p.status = 'OPEN'
       JOIN trade_reports r ON r.id = p.report_id AND r.status = 'OPEN'
       JOIN markets m ON m.market_id = p.market_id
       JOIN portfolios pf ON pf.id = r.portfolio_id
      WHERE l.proposition_id = $1
      ORDER BY r.id
      FOR UPDATE OF r`,
    [propositionId],
  );
  let n = 0;
  for (const r of rows) {
    // Read after the report lock was granted: an exit that held it may have sold part of the position.
    const { rows: held } = await tx.query<{
      quantity: string;
      cost_basis: string;
      realized_pnl: string;
      fees_paid: string;
    }>(
      `SELECT quantity, cost_basis, realized_pnl, fees_paid FROM positions
        WHERE report_id = $1 AND status = 'OPEN' FOR UPDATE`,
      [r.report_id],
    );
    const h = held[0];
    if (!h) continue;
    const pos = {
      quantity: dec(h.quantity),
      costBasis: dec(h.cost_basis),
      realizedPnl: dec(h.realized_pnl),
      feesPaid: dec(h.fees_paid),
    };
    let cash: Decimal;
    let realized: Decimal;
    if (outcome === 'VOID') {
      // Void: cost basis is refunded; fees already paid stay paid (disclosed in the report).
      cash = pos.costBasis;
      realized = dec('0');
    } else {
      const won =
        outcome === 'YES' ? r.outcome_id === r.yes_outcome_id : r.outcome_id !== r.yes_outcome_id;
      const acc = settle(pos, won, payoutIfTrue(r.market_id, r.canonical, r.outcome_id));
      cash = acc.cashDelta;
      realized = acc.realizedPnlDelta;
    }
    const ins = await tx.query(
      `INSERT INTO paper_settlements (report_id, user_id, proposition_id, outcome, quantity, payout, realized_pnl)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (report_id) DO NOTHING`,
      [
        r.report_id,
        r.user_id,
        propositionId,
        outcome,
        assertAccountingScale(pos.quantity),
        assertAccountingScale(cash),
        assertAccountingScale(realized),
      ],
    );
    if (!ins.rowCount) continue; // already settled by another worker
    await tx.query(
      `INSERT INTO ledger_entries (portfolio_id, user_id, entry_type, amount, realized_pnl, currency, report_id, memo)
       VALUES ($1, $2, 'SETTLEMENT', $3, $4, $5, $6, $7)`,
      [
        r.portfolio_id,
        r.user_id,
        assertAccountingScale(cash),
        assertAccountingScale(realized),
        r.base_currency,
        r.report_id,
        `Simulated ${outcome} settlement of a SYNTHETIC proposition`,
      ],
    );
    await tx.query(
      `UPDATE positions SET quantity = 0, cost_basis = 0, realized_pnl = $2, status = 'CLOSED', closed_at = now(), updated_at = now() WHERE report_id = $1`,
      [r.report_id, assertAccountingScale(pos.realizedPnl.plus(realized))],
    );
    await tx.query(`UPDATE trade_reports SET status = 'SETTLED', closed_at = now() WHERE id = $1`, [
      r.report_id,
    ]);
    await appendReportEvent(
      tx as Parameters<typeof appendReportEvent>[0],
      r.report_id,
      'TradeReportSettled',
      'POST_TRADE',
      {
        propositionId,
        outcome,
        quantity: pos.quantity.toFixed(),
        payout: cash.toFixed(),
        realizedPnlDelta: realized.toFixed(),
        dataClass: 'SYNTHETIC',
        note: 'Simulated settlement against a SYNTHETIC oracle; not a venue settlement.',
      },
      ACTOR,
    );
    await audit(tx, {
      actorType: 'SYSTEM',
      actorId: null,
      subjectUserId: r.user_id,
      action: 'trade.settled',
      entityType: 'trade_report',
      entityId: r.report_id,
      metadata: { propositionId, outcome },
    });
    n += 1;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------
// Replay (walk-forward) harness: forecasts made strictly from data available at `asOf`
// ---------------------------------------------------------------------------------------------------

export class LookAheadError extends Error {
  constructor(detail: string) {
    super(`look-ahead: ${detail}`);
    this.name = 'LookAheadError';
  }
}

export interface ReplayOptions {
  runId: string;
  fromDay: string;
  days: number;
  /** Hours before the observation instant at which forecasts are made. */
  horizonsHours?: number[];
  /** Wall clock (resolutions must already be final). */
  now: Date;
  /** Injectable for the look-ahead mutation test. */
  barsAsOf?: typeof syntheticBars;
}

export async function runReplay(
  db: Db,
  o: ReplayOptions,
): Promise<{ forecasts: number; resolutions: number }> {
  const horizons = o.horizonsHours ?? [72, 24, 6];
  const bars = o.barsAsOf ?? syntheticBars;
  const ref = SYNTHETIC_INSTRUMENTS.find((i) => i.instrumentId === 'mck-index')!;
  let forecasts = 0;
  let resolutions = 0;
  for (const p of replayPropositions(o.fromDay, o.days)) {
    const observeAt = observationInstant(p.terms);
    if (observeAt + FINALITY_DELAY_MS > o.now.getTime()) continue; // only fully-resolved history
    await insertProposition(db, p, 'REPLAY');
    for (const h of horizons) {
      const asOf = new Date(observeAt - h * 3600_000);
      const series = bars(ref.instrumentId, asOf, 288);
      const last = series[series.length - 1];
      // Guard: every bar must have ENDED at or before asOf.
      if (!last || series.some((b) => Date.parse(b.observedAt) > asOf.getTime()))
        throw new LookAheadError(`bar after ${asOf.toISOString()} used for ${p.propositionId}`);
      const f = deriveUnderlyingFeatures(ref, series);
      const est = thresholdProbability({
        spot: dec(f.lastClose),
        threshold: dec(p.terms.threshold),
        comparator: p.terms.comparator,
        volPerSqrtSecond: dec(f.volPerSqrtSecond),
        secondsToObservation: Math.floor((observeAt - asOf.getTime()) / 1000),
        sampleSize: f.barCount,
      });
      const r = await db.query(
        `INSERT INTO forecasts (mode, run_id, proposition_id, probability_yes, probability_low, probability_high, model_version, horizon_seconds, as_of,
           category, asset_id, feature_set_version, data_class)
         VALUES ('REPLAY', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'SYNTHETIC') ON CONFLICT DO NOTHING`,
        [
          o.runId,
          p.propositionId,
          est.pYes.toFixed(8),
          est.low.toFixed(8),
          est.high.toFixed(8),
          PROBABILITY_MODEL_VERSION,
          h * 3600,
          asOf.toISOString(),
          p.category,
          p.terms.assetId,
          FEATURE_SET_VERSION,
        ],
      );
      forecasts += r.rowCount ?? 0;
    }
    const value = syntheticObservedValue(
      ref.instrumentId,
      new Date(observeAt),
      new Date(observeAt + SYNTHETIC_TIMEFRAME_SEC * 1000),
    );
    const resn = resolveThreshold(p.terms, value);
    if (resn.outcome !== 'UNRESOLVABLE') {
      const r = await db.query(
        `INSERT INTO proposition_resolutions (proposition_id, outcome, observed_value, compared_value, method, source, data_class)
         VALUES ($1, $2, $3, $4, $5, $6, 'SYNTHETIC') ON CONFLICT (proposition_id) DO NOTHING`,
        [
          p.propositionId,
          resn.outcome,
          resn.observedValue,
          resn.comparedValue,
          resn.method,
          ref.sourceId,
        ],
      );
      resolutions += r.rowCount ?? 0;
    }
  }
  return { forecasts, resolutions };
}

// ---------------------------------------------------------------------------------------------------
// Performance: forecast scoring (global, model-level) + the user's own paper results (user-scoped)
// ---------------------------------------------------------------------------------------------------

export const horizonBand = (s: number) =>
  s < 86_400 ? '<1d' : s < 7 * 86_400 ? '1-7d' : s < 30 * 86_400 ? '7-30d' : '>30d';

export const scoreJson = (s: ForecastScore) => ({
  scored: s.scored,
  excludedVoid: s.excludedVoid,
  brier: s.brier?.toFixed(6) ?? null,
  logLoss: s.logLoss?.toFixed(6) ?? null,
  baseRate: s.baseRate?.toFixed(4) ?? null,
  climatologyBrier: s.climatologyBrier?.toFixed(6) ?? null,
  brierSkillScore: s.brierSkillScore?.toFixed(4) ?? null,
  smallSample: s.smallSample,
  reliability: s.reliability.map((b) => ({
    lowerBound: b.lowerBound.toFixed(2),
    upperBound: b.upperBound.toFixed(2),
    count: b.count,
    meanForecast: b.meanForecast?.toFixed(4) ?? null,
    observedFrequency: b.observedFrequency?.toFixed(4) ?? null,
    smallSample: b.smallSample,
  })),
});

/** Standard error of the mean Brier contribution (uncertainty of the Brier score); null under 2 items. */
function brierSe(xs: { probabilityYes: Decimal; outcome: ResolvedOutcome }[]): string | null {
  const ys = xs
    .filter((x) => x.outcome !== 'VOID')
    .map((x) => x.probabilityYes.minus(x.outcome === 'YES' ? '1' : '0').pow(2));
  if (ys.length < 2) return null;
  const n = dec(String(ys.length));
  const mean = ys.reduce((a, b) => a.plus(b), dec('0')).dividedBy(n);
  const v = ys
    .reduce((a, b) => a.plus(b.minus(mean).pow(2)), dec('0'))
    .dividedBy(String(ys.length - 1));
  return v.sqrt().dividedBy(n.sqrt()).toFixed(6);
}

export async function performance(db: Db, userId: string) {
  const { rows } = await db.query<{
    mode: string;
    run_id: string | null;
    probability_yes: string;
    outcome: ResolvedOutcome;
    horizon_seconds: number;
    model_version: string;
    category: string;
    data_class: string;
  }>(
    `SELECT f.mode, f.run_id, f.probability_yes, r.outcome, f.horizon_seconds, f.model_version,
            COALESCE(f.category, p.category) AS category, f.data_class
       FROM forecasts f JOIN proposition_resolutions r ON r.proposition_id = f.proposition_id
       JOIN propositions p ON p.proposition_id = f.proposition_id
      WHERE r.outcome IN ('YES', 'NO', 'VOID')`,
  );
  // Datasets are never mixed: these scores cover SYNTHETIC forecasts only, per mode. Any other data
  // class is excluded and counted (it needs its own report before it can be shown), never blended in.
  const excludedNonSynthetic = rows.filter((r) => r.data_class !== 'SYNTHETIC').length;
  const items = rows
    .filter((r) => r.data_class === 'SYNTHETIC')
    .map((r) => ({
      ...r,
      probabilityYes: dec(r.probability_yes),
      outcome: r.outcome,
    }));
  const modes = ['LIVE_SYNTHETIC', 'REPLAY'].map((mode) => {
    const xs = items.filter((i) => i.mode === mode);
    return {
      mode,
      overall: scoreJson(scoreForecasts(xs)),
      byHorizon: scoreBySegment(xs, (i) => horizonBand(i.horizon_seconds)).map((s) => ({
        segment: s.segment,
        score: scoreJson(s.score),
      })),
      byModel: scoreBySegment(xs, (i) => i.model_version).map((s) => ({
        segment: s.segment,
        score: scoreJson(s.score),
      })),
      byCategory: scoreBySegment(xs, (i) => i.category).map((s) => ({
        segment: s.segment,
        score: scoreJson(s.score),
      })),
      brierStandardError: brierSe(xs),
    };
  });
  const { rows: paper } = await db.query<{
    strategy: string;
    status: string;
    model: string | null;
    n: string;
    realized: string | null;
  }>(
    `SELECT s.strategy, r.status, ${executionModelSql('r.id', 'v.snapshot')} AS model, count(*)::text AS n, sum(COALESCE(ps.realized_pnl, p.realized_pnl))::text AS realized
       FROM signal_paper_links l JOIN signals s ON s.signal_id = l.signal_id
       JOIN trade_reports r ON r.id = l.report_id
       LEFT JOIN trade_report_versions v ON v.report_id = r.id AND v.version = 1
       LEFT JOIN positions p ON p.report_id = l.report_id
       LEFT JOIN paper_settlements ps ON ps.report_id = l.report_id
      WHERE l.user_id = $1
      GROUP BY 1, 2, 3 ORDER BY 1, 3, 2`,
    [userId],
  );
  return {
    label: 'SYNTHETIC / PAPER',
    warnings: [
      'All forecasts and outcomes are SYNTHETIC; they say nothing about real markets.',
      'The probability model is EXPERIMENTAL and has not been calibrated; scores below are diagnostics, not evidence of skill.',
      'REPLAY results are historical walk-forward simulations on synthetic data and are reported separately from LIVE_SYNTHETIC.',
      ...(excludedNonSynthetic
        ? [
            `${excludedNonSynthetic} non-synthetic forecast(s) were excluded: they are never combined with synthetic results.`,
          ]
        : []),
    ],
    dataClass: 'SYNTHETIC',
    excludedNonSynthetic,
    forecasting: modes,
    paper: paper.map((p) => ({
      strategy: p.strategy,
      status: p.status,
      executionModel: p.model,
      count: Number(p.n),
      realizedPnl: p.realized ?? '0',
    })),
  };
}
