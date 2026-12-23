import {
  dec,
  scoreForecasts,
  type Decimal,
  type ResolvedOutcome,
  type SignalVenueActionPlan,
  type SignalVersionContent,
} from '@synodos/domain';
import { withTimeout, type MarketDataProvider } from '@synodos/venues';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';
import { executionModelSql } from '../portfolio/reportFacts';

/**
 * Signal & forecast evaluation (SYN-86 / SYN-24; Workstream H).
 *
 * Methodology `signal-eval-v1` (frozen; a change needs a new version string, old rows are never rewritten):
 *  - Population: EVERY signal version whose generation-time publication was publishable — not only the
 *    ones users paper-traded (no selection bias). NO_TRADE versions are included with triggered = false.
 *  - PROBABILITY_VALUE: outcome horizon = the proposition's resolution. Label source =
 *    proposition_resolutions (synthetic oracle). Records the model P(YES), the outcome for the signal's
 *    side, the hypothetical forward edge at each ACTIONABLE venue's ask (payoff − ask − fees per unit),
 *    and a MARKET-IMPLIED baseline (anchor venue YES mid at generation).
 *  - PRICE_SCALP: outcome horizon = generation + max hold. Label source = the anchor venue's own contract
 *    price path (provider history). Walk: first bid ≥ target → TARGET, first bid ≤ stop → STOP, else
 *    TIME at the last bid. Forward return = exit bid − entry ask − round-trip fees per unit. A scalp is
 *    NEVER scored as an event-resolution probability (it carries no forecast).
 *  - No look-ahead: a version is evaluated only once its horizon has elapsed at the scoring clock, using
 *    data at or before the horizon.
 *  - Idempotent: PRIMARY KEY (signal, version, methodology); a re-run inserts nothing new.
 */
export const EVAL_METHODOLOGY = 'signal-eval-v1';
const iso = (d: Date) => d.toISOString();

interface EligibleRow {
  signal_id: string;
  version: number;
  strategy: 'PROBABILITY_VALUE' | 'PRICE_SCALP';
  state: string;
  current_version: number;
  content: SignalVersionContent;
  created_at: Date;
  category: string;
  asset_id: string | null;
  proposition_id: string;
  resolution: ResolvedOutcome | 'UNRESOLVABLE' | null;
  resolution_source: string | null;
  resolution_method: string | null;
  triggered: boolean;
  actions: { venueId: string; status: string; grade: string; plan: SignalVenueActionPlan }[];
}

export interface ScoringRunResult {
  runId: string;
  evaluated: number;
  skipped: number;
}

const won = (side: string, outcome: string) => (outcome === 'YES' ? side === 'yes' : side === 'no');

function mid(plan: SignalVenueActionPlan | undefined): Decimal | null {
  const a = plan?.entry.bestAskAtGeneration;
  const b = plan?.exit.bestBidAtGeneration;
  return a && b ? dec(a).plus(b).dividedBy(2) : null;
}

export async function scoreSignals(
  db: Db,
  provider: MarketDataProvider,
  now: Date,
  o: {
    runId: string;
    limit?: number;
    fence?: (tx: Queryable) => Promise<void>;
    timeoutMs?: number;
  },
): Promise<ScoringRunResult> {
  const { rows } = await db.query<EligibleRow>(
    `SELECT v.signal_id, v.version, s.strategy, s.state, s.current_version, v.content, v.created_at, p.category, p.asset_id,
            s.proposition_id, r.outcome AS resolution, r.source AS resolution_source, r.method AS resolution_method,
            EXISTS (SELECT 1 FROM signal_state_events e WHERE e.signal_id = v.signal_id AND e.version = v.version AND e.to_state = 'ENTRY_TRIGGERED') AS triggered,
            COALESCE((SELECT json_agg(json_build_object('venueId', a.venue_id, 'status', a.status, 'grade', a.match_grade, 'plan', a.plan) ORDER BY a.venue_id)
                        FROM signal_venue_actions a WHERE a.signal_id = v.signal_id AND a.version = v.version), '[]') AS actions
       FROM signal_versions v
       JOIN signals s ON s.signal_id = v.signal_id
       JOIN propositions p ON p.proposition_id = s.proposition_id
       LEFT JOIN proposition_resolutions r ON r.proposition_id = s.proposition_id
      WHERE (v.publication ->> 'publishable')::boolean IS TRUE
        AND NOT EXISTS (SELECT 1 FROM signal_evaluations x WHERE x.signal_id = v.signal_id AND x.version = v.version AND x.methodology_version = $1)
        AND (
          (s.strategy = 'PRICE_SCALP' AND (v.content ->> 'generatedAt')::timestamptz + make_interval(secs => (v.content ->> 'maxHoldSeconds')::int) <= $2)
          OR (s.strategy = 'PROBABILITY_VALUE' AND r.outcome IN ('YES', 'NO', 'VOID'))
        )
      ORDER BY (v.content ->> 'generatedAt')::timestamptz, v.signal_id, v.version
      LIMIT $3`,
    [EVAL_METHODOLOGY, iso(now), o.limit ?? 2000],
  );
  await db.query(
    `INSERT INTO scoring_runs (run_id, methodology_version, mode, as_of, state) VALUES ($1, $2, 'LIVE_SYNTHETIC', $3, 'RUNNING')
     ON CONFLICT (run_id) DO NOTHING`,
    [o.runId, EVAL_METHODOLOGY, iso(now)],
  );
  let evaluated = 0;
  let skipped = 0;
  for (const r of rows) {
    const c = r.content;
    const finalState = r.version < r.current_version ? 'SUPERSEDED' : r.state;
    const anchor = r.actions.find((a) => a.grade === 'EXACT') ?? r.actions[0];
    let outcome: Record<string, unknown>;
    let benchmark: Record<string, unknown>;
    let horizonSeconds: number;
    if (r.strategy === 'PROBABILITY_VALUE') {
      const res = r.resolution!;
      horizonSeconds = Math.max(
        1,
        Math.round((Date.parse(c.expiresAt) - Date.parse(c.generatedAt)) / 1000),
      );
      const actionable = r.actions.filter((a) => a.status === 'ACTIONABLE');
      const sideWon = res === 'VOID' ? null : won(c.outcomeId, res);
      outcome = {
        resolution: res,
        side: c.outcomeId,
        sideWon,
        modelPYes: c.modelProbability?.pYes ?? null,
        forwardEdge: actionable.map((a) => {
          const ask = a.plan.entry.bestAskAtGeneration;
          const fees = a.plan.costs.expectedFeesPerUnit ?? '0';
          return {
            venueId: a.venueId,
            ask,
            perUnit:
              ask && sideWon !== null
                ? dec(sideWon ? '1' : '0')
                    .minus(ask)
                    .minus(fees)
                    .toFixed(6)
                : null,
          };
        }),
      };
      const m = mid(anchor?.plan);
      benchmark = {
        label: 'proposition_resolutions',
        source: r.resolution_source,
        method: r.resolution_method,
        marketImpliedYes: m ? (c.outcomeId === 'yes' ? m : dec('1').minus(m)).toFixed(6) : null,
        marketImpliedVenue: anchor?.venueId ?? null,
      };
    } else {
      horizonSeconds = c.maxHoldSeconds;
      const plan = anchor?.plan;
      if (!plan || !plan.entry.limitPrice) {
        outcome = { exit: 'NO_PLAN' };
        benchmark = { label: 'contract-price-path', source: null };
      } else {
        const from = new Date(c.generatedAt); // the signal's own clock (deterministic replays)
        const to = new Date(from.getTime() + c.maxHoldSeconds * 1000);
        let path: { timestamp: string; bestBid: string | null }[] = [];
        try {
          path = await withTimeout(provider.venue, o.timeoutMs ?? 2000, () =>
            provider.getPriceHistory(plan.listing.marketId, plan.listing.outcomeId, from, to),
          );
        } catch {
          skipped += 1;
          continue; // retried by the next scoring run (nothing persisted)
        }
        const entry = dec(plan.entry.bestAskAtGeneration ?? plan.entry.limitPrice);
        const target = plan.exit.targetPrice ? dec(plan.exit.targetPrice) : null;
        const stop = plan.stop.price ? dec(plan.stop.price) : null;
        let exit = 'TIME';
        let exitBid: Decimal | null = null;
        let at: string | null = null;
        let maxFav = dec('0');
        let maxAdv = dec('0');
        for (const pt of path) {
          if (Date.parse(pt.timestamp) > to.getTime()) break; // never past the horizon
          if (!pt.bestBid) continue;
          const b = dec(pt.bestBid);
          if (b.minus(entry).greaterThan(maxFav)) maxFav = b.minus(entry);
          if (entry.minus(b).greaterThan(maxAdv)) maxAdv = entry.minus(b);
          exitBid = b;
          at = pt.timestamp;
          if (target && b.greaterThanOrEqualTo(target)) {
            exit = 'TARGET';
            break;
          }
          if (stop && b.lessThanOrEqualTo(stop)) {
            exit = 'STOP';
            break;
          }
        }
        const fees = dec(plan.costs.expectedFeesPerUnit ?? '0').times(2);
        outcome = {
          exit,
          entryAsk: entry.toFixed(4),
          exitBid: exitBid?.toFixed(4) ?? null,
          exitAt: at,
          forwardReturnPerUnit: exitBid ? exitBid.minus(entry).minus(fees).toFixed(6) : null,
          maxFavorable: maxFav.toFixed(4),
          maxAdverse: maxAdv.toFixed(4),
          venueId: plan.listing.venueId,
          actionable: anchor!.status === 'ACTIONABLE',
        };
        benchmark = {
          label: 'contract-price-path',
          source: plan.source.snapshotId,
          pathPoints: path.length,
        };
      }
    }
    const ins = await withTransaction(db, async (tx) => {
      if (o.fence) await o.fence(tx);
      return tx.query(
        `INSERT INTO signal_evaluations (signal_id, version, methodology_version, run_id, strategy, strategy_version, model_version, feature_set_version,
           proposition_id, category, asset_id, anchor_venue, match_grade, horizon_seconds, generated_at, evaluated_at, final_state, triggered,
           outcome, benchmark, data_class, mode)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'LIVE_SYNTHETIC') ON CONFLICT DO NOTHING`,
        [
          r.signal_id,
          r.version,
          EVAL_METHODOLOGY,
          o.runId,
          r.strategy,
          c.strategyVersion,
          c.modelVersion,
          c.featureSetVersion,
          r.proposition_id,
          r.category,
          r.asset_id,
          anchor?.venueId ?? null,
          anchor?.grade ?? null,
          horizonSeconds,
          c.generatedAt,
          iso(now),
          finalState,
          r.triggered,
          JSON.stringify(outcome),
          JSON.stringify(benchmark),
          c.provenance.dataClass,
        ],
      );
    });
    if (ins.rowCount) evaluated += 1;
  }
  await db.query(
    `UPDATE scoring_runs SET finished_at = now(), evaluated = evaluated + $2, skipped = skipped + $3, state = 'COMPLETED' WHERE run_id = $1`,
    [o.runId, evaluated, skipped],
  );
  return { runId: o.runId, evaluated, skipped };
}

// ---------------------------------------------------------------------------------------------------
// Reporting: segmentation, uncertainty, thin-cohort suppression, no dataset mixing
// ---------------------------------------------------------------------------------------------------

export const SEGMENTS = {
  strategy: 'e.strategy',
  category: 'e.category',
  asset: "COALESCE(e.asset_id, '(none)')",
  venue: "COALESCE(e.anchor_venue, '(none)')",
  horizon: `CASE WHEN e.horizon_seconds < 86400 THEN '<1d' WHEN e.horizon_seconds < 604800 THEN '1-7d' WHEN e.horizon_seconds < 2592000 THEN '7-30d' ELSE '>30d' END`,
  model: 'e.model_version',
  feature: 'e.feature_set_version',
  period: "to_char(date_trunc('week', e.generated_at), 'YYYY-MM-DD')",
  state: 'e.final_state',
  grade: "COALESCE(e.match_grade, '(none)')",
} as const;
export type Segment = keyof typeof SEGMENTS;

export const MIN_REPORTABLE = 10;
export const MIN_RELIABLE = 30;

/** Wilson 95% interval for a proportion (deterministic decimal). */
export function wilson(successes: number, n: number): { low: string; high: string } | null {
  if (n === 0) return null;
  const z = dec('1.96');
  const N = dec(String(n));
  const p = dec(String(successes)).dividedBy(N);
  const z2 = z.pow(2);
  const denom = dec('1').plus(z2.dividedBy(N));
  const centre = p.plus(z2.dividedBy(N.times(2))).dividedBy(denom);
  const half = z
    .times(
      p
        .times(dec('1').minus(p))
        .dividedBy(N)
        .plus(z2.dividedBy(N.pow(2).times(4)))
        .sqrt(),
    )
    .dividedBy(denom);
  return {
    low: Decimal_max0(centre.minus(half)).toFixed(4),
    high: Decimal_min1(centre.plus(half)).toFixed(4),
  };
}
const Decimal_max0 = (d: Decimal) => (d.isNegative() ? dec('0') : d);
const Decimal_min1 = (d: Decimal) => (d.greaterThan(1) ? dec('1') : d);

function meanSe(xs: Decimal[]): { mean: string; se: string } | null {
  if (xs.length === 0) return null;
  const n = dec(String(xs.length));
  const mean = xs.reduce((a, b) => a.plus(b), dec('0')).dividedBy(n);
  if (xs.length < 2) return { mean: mean.toFixed(6), se: 'n/a' };
  const v = xs
    .reduce((a, b) => a.plus(b.minus(mean).pow(2)), dec('0'))
    .dividedBy(String(xs.length - 1));
  return { mean: mean.toFixed(6), se: v.sqrt().dividedBy(n.sqrt()).toFixed(6) };
}

const cohortFlags = (n: number) => ({
  n,
  insufficientSample: n < MIN_RELIABLE,
  // Thin cohorts: rates/edges are suppressed (null), only counts are reported.
  suppressed: n < MIN_REPORTABLE,
});

export interface EvaluationReport {
  methodology: string;
  segment: Segment;
  datasets: {
    dataClass: string;
    mode: string;
    signalQuality: unknown[];
    valueOutcomes: unknown[];
    scalpOutcomes: unknown[];
    forecastVsMarket: unknown[];
  }[];
}

/** Signal-quality, value and scalp evaluation by segment, per (dataClass, mode) — never aggregated across. */
export async function evaluationReport(
  q: Queryable,
  segment: Segment = 'strategy',
): Promise<EvaluationReport> {
  const seg = SEGMENTS[segment];
  const { rows } = await q.query<{
    data_class: string;
    mode: string;
    seg: string;
    strategy: string;
    triggered: boolean;
    final_state: string;
    outcome: Record<string, unknown>;
    benchmark: Record<string, unknown>;
  }>(
    `SELECT e.data_class, e.mode, ${seg} AS seg, e.strategy, e.triggered, e.final_state, e.outcome, e.benchmark
       FROM signal_evaluations e WHERE e.methodology_version = $1
      ORDER BY e.data_class, e.mode, seg`,
    [EVAL_METHODOLOGY],
  );
  const byDataset = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${r.data_class}|${r.mode}`;
    byDataset.set(k, [...(byDataset.get(k) ?? []), r]);
  }
  const datasets = [...byDataset.entries()].map(([k, rs]) => {
    const [dataClass, mode] = k.split('|') as [string, string];
    const groups = new Map<string, typeof rs>();
    for (const r of rs) groups.set(r.seg, [...(groups.get(r.seg) ?? []), r]);
    const signalQuality = [...groups.entries()].map(([s, g]) => {
      const n = g.length;
      const trig = g.filter((x) => x.triggered).length;
      const f = cohortFlags(n);
      const count = (st: string) => g.filter((x) => x.final_state === st).length;
      return {
        segment: s,
        ...f,
        triggered: trig,
        triggerRate: f.suppressed ? null : dec(String(trig)).dividedBy(String(n)).toFixed(4),
        triggerRateCi: f.suppressed ? null : wilson(trig, n),
        expired: count('EXPIRED'),
        invalidated: count('INVALIDATED'),
        cancelled: count('CANCELLED'),
        noTrade: count('NO_TRADE'),
        superseded: count('SUPERSEDED'),
      };
    });
    const valueOutcomes = [...groups.entries()].flatMap(([s, g0]) => {
      const g = g0.filter(
        (x) => x.strategy === 'PROBABILITY_VALUE' && x.triggered && x.outcome.sideWon !== null,
      );
      if (g.length === 0) return [];
      const f = cohortFlags(g.length);
      const wins = g.filter((x) => x.outcome.sideWon === true).length;
      const edges = g.flatMap((x) =>
        (x.outcome.forwardEdge as { perUnit: string | null }[])
          .filter((e) => e.perUnit !== null)
          .map((e) => dec(e.perUnit!)),
      );
      return [
        {
          segment: s,
          ...f,
          wins,
          winRate: f.suppressed ? null : dec(String(wins)).dividedBy(String(g.length)).toFixed(4),
          winRateCi: f.suppressed ? null : wilson(wins, g.length),
          forwardEdgePerUnit: f.suppressed ? null : meanSe(edges),
        },
      ];
    });
    const scalpOutcomes = [...groups.entries()].flatMap(([s, g0]) => {
      const g = g0.filter(
        (x) => x.strategy === 'PRICE_SCALP' && x.outcome.exit && x.outcome.exit !== 'NO_PLAN',
      );
      if (g.length === 0) return [];
      const f = cohortFlags(g.length);
      const n = (e: string) => g.filter((x) => x.outcome.exit === e).length;
      const rets = g
        .filter((x) => x.outcome.forwardReturnPerUnit !== null)
        .map((x) => dec(String(x.outcome.forwardReturnPerUnit)));
      const actionable = g.filter((x) => x.outcome.actionable === true).length;
      return [
        {
          segment: s,
          ...f,
          actionable,
          target: n('TARGET'),
          stop: n('STOP'),
          time: n('TIME'),
          targetRateCi: f.suppressed ? null : wilson(n('TARGET'), g.length),
          forwardReturnPerUnit: f.suppressed ? null : meanSe(rets),
        },
      ];
    });
    // Model vs market-implied baseline (Brier) on the same resolved value evaluations (YES-side only).
    const forecastVsMarket = [...groups.entries()].flatMap(([s, g0]) => {
      const g = g0.filter(
        (x) =>
          x.strategy === 'PROBABILITY_VALUE' &&
          x.outcome.side === 'yes' &&
          (x.outcome.resolution === 'YES' || x.outcome.resolution === 'NO') &&
          x.outcome.modelPYes !== null &&
          x.benchmark.marketImpliedYes !== null,
      );
      if (g.length === 0) return [];
      const f = cohortFlags(g.length);
      const model = scoreForecasts(
        g.map((x) => ({
          probabilityYes: dec(String(x.outcome.modelPYes)),
          outcome: x.outcome.resolution as ResolvedOutcome,
        })),
      );
      const market = scoreForecasts(
        g.map((x) => ({
          probabilityYes: dec(String(x.benchmark.marketImpliedYes)),
          outcome: x.outcome.resolution as ResolvedOutcome,
        })),
      );
      return [
        {
          segment: s,
          ...f,
          modelBrier: f.suppressed ? null : (model.brier?.toFixed(6) ?? null),
          marketImpliedBrier: f.suppressed ? null : (market.brier?.toFixed(6) ?? null),
        },
      ];
    });
    return { dataClass, mode, signalQuality, valueOutcomes, scalpOutcomes, forecastVsMarket };
  });
  return { methodology: EVAL_METHODOLOGY, segment, datasets };
}

/** The user's own paper execution quality on signal-linked reports (user-scoped). */
export async function paperExecutionReport(q: Queryable, userId: string) {
  const { rows } = await q.query<{
    strategy: string;
    model: string | null;
    report_id: string;
    status: string;
    limit_price: string | null;
    requested: string | null;
    filled: string | null;
    avg_fill: string | null;
    exit_avg: string | null;
    fees: string | null;
    realized: string | null;
    opened_at: Date | null;
    closed_at: Date | null;
  }>(
    `SELECT s.strategy, r.id AS report_id, r.status, ${executionModelSql('r.id', 'v.snapshot')} AS model,
            eo.limit_price::text, eo.quantity::text AS requested, eo.filled_quantity::text AS filled, eo.average_fill_price::text AS avg_fill,
            (SELECT o2.average_fill_price::text FROM orders o2 WHERE o2.report_id = r.id AND o2.purpose = 'EXIT' AND o2.average_fill_price IS NOT NULL ORDER BY o2.created_at DESC LIMIT 1) AS exit_avg,
            (SELECT COALESCE(-SUM(le.amount), 0)::text FROM ledger_entries le WHERE le.report_id = r.id AND le.entry_type = 'FEE') AS fees,
            COALESCE(ps.realized_pnl, p.realized_pnl)::text AS realized, p.opened_at, COALESCE(p.closed_at, r.closed_at) AS closed_at
       FROM signal_paper_links l
       JOIN signals s ON s.signal_id = l.signal_id
       JOIN trade_reports r ON r.id = l.report_id
       LEFT JOIN trade_report_versions v ON v.report_id = r.id AND v.version = 1
       LEFT JOIN LATERAL (SELECT * FROM orders o WHERE o.report_id = r.id AND o.purpose = 'ENTRY' ORDER BY o.created_at LIMIT 1) eo ON true
       LEFT JOIN positions p ON p.report_id = r.id
       LEFT JOIN paper_settlements ps ON ps.report_id = r.id
      WHERE l.user_id = $1
      ORDER BY COALESCE(p.closed_at, r.closed_at, l.created_at)`,
    [userId],
  );
  // Never one figure for results of different versions of the simulator (ADR-007).
  const cohorts = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = JSON.stringify([r.strategy, r.model]);
    cohorts.set(key, [...(cohorts.get(key) ?? []), r]);
  }
  return [...cohorts.values()].map((g) => {
    const { strategy, model } = g[0]!;
    const fillRatios = g
      .filter((x) => x.requested && x.filled !== null)
      .map((x) => dec(x.filled!).dividedBy(x.requested!));
    const slips = g
      .filter((x) => x.avg_fill && x.limit_price)
      .map((x) => dec(x.avg_fill!).minus(x.limit_price!));
    const holds = g
      .filter((x) => x.opened_at && x.closed_at)
      .map((x) =>
        dec(String(Math.round((x.closed_at!.getTime() - x.opened_at!.getTime()) / 1000))),
      );
    // Drawdown on the cumulative realized P&L of closed/settled positions, in close order.
    let cum = dec('0');
    let peak = dec('0');
    let maxDd = dec('0');
    for (const x of g.filter(
      (y) => y.realized !== null && (y.status === 'CLOSED' || y.status === 'SETTLED'),
    )) {
      cum = cum.plus(x.realized!);
      if (cum.greaterThan(peak)) peak = cum;
      if (peak.minus(cum).greaterThan(maxDd)) maxDd = peak.minus(cum);
    }
    const f = cohortFlags(g.length);
    return {
      strategy,
      executionModel: model,
      ...f,
      reports: g.length,
      filled: g.filter((x) => x.opened_at).length,
      unfilled: g.filter((x) => x.status === 'UNFILLED').length,
      partialFills: g.filter(
        (x) =>
          x.requested &&
          x.filled &&
          dec(x.filled).lessThan(x.requested) &&
          dec(x.filled).greaterThan(0),
      ).length,
      meanFillRatio: meanSe(fillRatios),
      meanEntryVsLimit: meanSe(slips),
      meanHoldSeconds: meanSe(holds),
      totalFees: g.reduce((a, x) => a.plus(x.fees ?? '0'), dec('0')).toFixed(4),
      realizedPnl: cum.toFixed(4),
      maxDrawdown: maxDd.toFixed(4),
    };
  });
}
