import { z } from 'zod';
import {
  dec,
  scoreBySegment,
  scoreForecasts,
  type Decimal,
  type ResolvedOutcome,
  type ScorableForecast,
} from '@synodos/domain';
import type { Db } from '../db/pool';
import { decodeCursor, encodeCursor, filterHash } from '../intel/cursor';
import { horizonBand, scoreJson } from '../intel/settlement';

/**
 * Forecast analytics (SYN-24) over the caller's OWN persisted forecasts and the markets' effective
 * resolutions. Deterministic: exact decimal scoring (packages/domain/src/scoring/forecast.ts), stable
 * ordering, no sampling.
 *
 * Eligibility (every forecast, traded or not):
 *   effective resolution RESOLVED → scored (YES if the forecast's outcome won, else NO)
 *   VOID                         → excluded from every metric, counted (excludedVoid)
 *   DISPUTED                     → excluded (fail closed), counted
 *   no resolution yet            → excluded, counted
 * Outcomes are SYNTHETIC (fixture resolutions) in this release, so the response is labelled
 * SIMULATED OUTCOMES and never presented as real-world forecasting skill.
 */
export const METHODOLOGY_VERSION = 'forecast-analytics-1';
/** Upper bound on forecasts aggregated per request (most recent first); exceeding it is reported. */
export const MAX_AGGREGATED = 50_000;

const HORIZONS = ['<1d', '1-7d', '7-30d', '>30d'] as const;
export const AnalyticsQuery = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  modelId: z.string().min(1).max(100).optional(),
  modelVersion: z.string().min(1).max(100).optional(),
  category: z.string().min(1).max(100).optional(),
  source: z.enum(['PROBABILITY_WORKSPACE', 'PAPER_ENTRY', 'SIGNAL_ENTRY']).optional(),
  forecastType: z.enum(['USER_ESTIMATE', 'SIGNAL_MODEL_EXPERIMENTAL']).optional(),
  horizon: z.enum(HORIZONS).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>;

type Status = 'YES' | 'NO' | 'VOID' | 'DISPUTED' | 'UNRESOLVED';

interface Row {
  id: string;
  market_id: string;
  outcome_id: string;
  probability_yes: string;
  market_probability: string | null;
  model_id: string;
  model_version: string;
  source: string;
  forecast_type: string;
  category: string;
  horizon_seconds: string;
  data_class: string;
  created_at: Date;
  expires_at: Date;
  head_status: 'RESOLVED' | 'VOID' | 'DISPUTED' | null;
  head_outcome: string | null;
  traded: boolean;
}

interface Item extends ScorableForecast {
  row: Row;
  status: Status;
  horizon: string;
}

const statusOf = (r: Row): Status =>
  r.head_status === null
    ? 'UNRESOLVED'
    : r.head_status === 'RESOLVED'
      ? r.head_outcome === r.outcome_id
        ? 'YES'
        : 'NO'
      : r.head_status;

const HORIZON_SQL = `CASE WHEN f.horizon_seconds < 86400 THEN '<1d' WHEN f.horizon_seconds < 604800 THEN '1-7d'
  WHEN f.horizon_seconds < 2592000 THEN '7-30d' ELSE '>30d' END`;

function warningsFor(
  counts: Record<string, number>,
  summary: ReturnType<typeof scoreForecasts>,
  truncated: boolean,
): { code: string; message: string }[] {
  const w = [
    {
      code: 'SIMULATED_OUTCOMES',
      message:
        'Outcomes come from SYNTHETIC fixture resolutions. These scores say nothing about real-world forecasting skill.',
    },
  ];
  if (summary.scored === 0)
    w.push({ code: 'NO_SCORED_FORECASTS', message: 'No forecast has a scoreable resolution yet.' });
  else if (summary.smallSample)
    w.push({
      code: 'SMALL_SAMPLE',
      message: `Only ${summary.scored} scored forecasts (< 30): metrics are not statistically meaningful.`,
    });
  if (summary.scored > 0 && summary.brierSkillScore === null)
    w.push({
      code: 'BASELINE_DEGENERATE',
      message:
        'Every scored forecast resolved the same way, so the base-rate skill score is undefined.',
    });
  if (counts.void)
    w.push({
      code: 'VOID_EXCLUDED',
      message: `${counts.void} VOID forecasts excluded from metrics.`,
    });
  if (counts.disputed)
    w.push({
      code: 'DISPUTED_EXCLUDED',
      message: `${counts.disputed} forecasts on disputed markets excluded until the dispute is determined.`,
    });
  if (counts.unresolved)
    w.push({
      code: 'UNRESOLVED_EXCLUDED',
      message: `${counts.unresolved} forecasts on unresolved markets excluded.`,
    });
  if (truncated)
    w.push({
      code: 'TRUNCATED',
      message: `Aggregates cover the ${MAX_AGGREGATED} most recent matching forecasts only.`,
    });
  return w;
}

export async function forecastAnalytics(db: Db, userId: string, q: AnalyticsQuery) {
  const filters = {
    modelId: q.modelId ?? null,
    modelVersion: q.modelVersion ?? null,
    category: q.category ?? null,
    source: q.source ?? null,
    forecastType: q.forecastType ?? null,
    horizon: q.horizon ?? null,
    from: q.from ?? null,
    to: q.to ?? null,
  };
  const where = `f.user_id = $1
      AND ($2::text IS NULL OR f.model_id = $2) AND ($3::text IS NULL OR f.model_version = $3)
      AND ($4::text IS NULL OR f.category = $4) AND ($5::text IS NULL OR f.source = $5)
      AND ($6::text IS NULL OR f.forecast_type = $6) AND ($7::text IS NULL OR ${HORIZON_SQL} = $7)
      AND ($8::timestamptz IS NULL OR f.created_at >= $8) AND ($9::timestamptz IS NULL OR f.created_at < $9)`;
  const params = [
    userId,
    filters.modelId,
    filters.modelVersion,
    filters.category,
    filters.source,
    filters.forecastType,
    filters.horizon,
    filters.from,
    filters.to,
  ];
  const select = `SELECT f.id, f.market_id, f.outcome_id, f.probability_yes::text, f.market_probability::text,
      f.model_id, f.model_version, f.source, f.forecast_type, f.category, f.horizon_seconds::text, f.data_class,
      f.created_at, f.expires_at, h.status AS head_status, h.outcome_id AS head_outcome,
      EXISTS (SELECT 1 FROM trade_reports r WHERE r.forecast_id = f.id AND r.user_id = f.user_id) AS traded
    FROM user_forecasts f
    LEFT JOIN LATERAL (SELECT e.status, e.outcome_id FROM market_resolution_events e
                        WHERE e.market_id = f.market_id ORDER BY e.id DESC LIMIT 1) h ON true`;

  const { rows: all } = await db.query<Row>(
    `${select} WHERE ${where} ORDER BY f.created_at DESC, f.id DESC LIMIT ${MAX_AGGREGATED + 1}`,
    params,
  );
  const truncated = all.length > MAX_AGGREGATED;
  const rows = truncated ? all.slice(0, MAX_AGGREGATED) : all;
  const items: Item[] = rows.map((r) => {
    const status = statusOf(r);
    return {
      row: r,
      status,
      horizon: horizonBand(Number(r.horizon_seconds)),
      probabilityYes: dec(r.probability_yes),
      outcome: (status === 'YES' || status === 'NO' || status === 'VOID'
        ? status
        : 'VOID') as ResolvedOutcome,
    };
  });
  const counts = {
    total: items.length,
    scored: items.filter((i) => i.status === 'YES' || i.status === 'NO').length,
    void: items.filter((i) => i.status === 'VOID').length,
    disputed: items.filter((i) => i.status === 'DISPUTED').length,
    unresolved: items.filter((i) => i.status === 'UNRESOLVED').length,
    traded: items.filter((i) => i.row.traded).length,
  };
  // The engine scores YES/NO and counts VOID; DISPUTED and UNRESOLVED never reach it.
  const eligible = items.filter(
    (i) => i.status === 'YES' || i.status === 'NO' || i.status === 'VOID',
  );
  const summary = scoreForecasts(eligible);

  const segment = (key: (i: Item) => string) =>
    scoreBySegment(eligible, key).map((s) => ({ segment: s.segment, ...scoreJson(s.score) }));

  // Baseline: the market-implied probability at capture time, over exactly the same scored forecasts.
  const withMarket = eligible.filter(
    (i) => i.status !== 'VOID' && i.row.market_probability !== null,
  );
  const userOnSubset = scoreForecasts(withMarket);
  const market = scoreForecasts(
    withMarket.map((i) => ({ probabilityYes: dec(i.row.market_probability!), outcome: i.outcome })),
  );
  const skillVsMarket: Decimal | null =
    market.brier && userOnSubset.brier && !market.brier.isZero()
      ? dec('1').minus(userOnSubset.brier.dividedBy(market.brier))
      : null;

  // Page of individual forecasts (keyset, newest first; same filters).
  const fh = filterHash('/analytics/forecasts', filters);
  const key = decodeCursor(q.cursor, fh);
  const { rows: page } = await db.query<Row>(
    `${select} WHERE ${where} AND ($10::timestamptz IS NULL OR (f.created_at, f.id) < ($10::timestamptz, $11::uuid))
      ORDER BY f.created_at DESC, f.id DESC LIMIT $12`,
    [...params, key?.[0] ?? null, key?.[1] ?? null, q.limit + 1],
  );
  const shown = page.slice(0, q.limit);
  const last = shown[shown.length - 1];
  const dataClasses = [...new Set(items.map((i) => i.row.data_class))].sort();

  return {
    label: 'SIMULATED OUTCOMES' as const,
    outcomesDataClass: 'SYNTHETIC' as const,
    marketDataClasses: dataClasses,
    methodology: {
      version: METHODOLOGY_VERSION,
      eligibility:
        'All of your forecasts (traded or not) whose market has an effective RESOLVED resolution are scored.',
      void: 'VOID resolutions are excluded from every metric and counted.',
      disputed:
        'Forecasts on DISPUTED markets are excluded until a later event determines the dispute.',
      unresolved: 'Forecasts on unresolved markets are excluded.',
      metrics:
        'Brier score, log loss (probabilities clamped to [1e-6, 1 − 1e-6]), base-rate (climatology) Brier skill score, 10 reliability buckets.',
    },
    filters,
    counts,
    summary: scoreJson(summary),
    baseline: {
      marketImplied: {
        description:
          'Decision-time book midpoint for the same outcome, scored on the same forecasts (where a two-sided book existed).',
        scored: market.scored,
        yourBrier: userOnSubset.brier?.toFixed(6) ?? null,
        marketBrier: market.brier?.toFixed(6) ?? null,
        skillVsMarket: skillVsMarket?.toFixed(4) ?? null,
        smallSample: market.smallSample,
      },
    },
    segments: {
      category: segment((i) => i.row.category),
      horizon: segment((i) => i.horizon),
      model: segment((i) => i.row.model_id),
      modelVersion: segment((i) => `${i.row.model_id}@${i.row.model_version}`),
      source: segment((i) => i.row.source),
      forecastType: segment((i) => i.row.forecast_type),
    },
    warnings: warningsFor(counts, summary, truncated),
    items: shown.map((r) => ({
      id: r.id,
      marketId: r.market_id,
      outcomeId: r.outcome_id,
      probabilityYes: dec(r.probability_yes).toFixed(),
      marketProbability: r.market_probability === null ? null : dec(r.market_probability).toFixed(),
      modelId: r.model_id,
      modelVersion: r.model_version,
      source: r.source,
      forecastType: r.forecast_type,
      category: r.category,
      horizon: horizonBand(Number(r.horizon_seconds)),
      createdAt: r.created_at.toISOString(),
      expiresAt: r.expires_at.toISOString(),
      traded: r.traded,
      resolution: statusOf(r),
      brier:
        statusOf(r) === 'YES' || statusOf(r) === 'NO'
          ? dec(r.probability_yes)
              .minus(dec(statusOf(r) === 'YES' ? '1' : '0'))
              .pow(2)
              .toFixed(6)
          : null,
    })),
    nextCursor:
      page.length > q.limit && last
        ? encodeCursor([last.created_at.toISOString(), last.id], fh)
        : null,
  };
}
