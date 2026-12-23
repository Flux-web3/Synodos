import { createHash, randomUUID } from 'node:crypto';
import {
  dec,
  Decimal,
  evaluateSourceRights,
  max,
  min,
  ONE,
  roundTo,
  sum,
  toDecimalString,
  ZERO,
} from '@synodos/domain';
import { z } from 'zod';
import type { Db, Tx } from '../db/pool';
import { withTransaction } from '../db/pool';
import { loadCurrentSourcePolicy, lockSources } from './currentRights';

export const FORECAST_RESEARCH_TARGETS = ['UPSIDE', 'DOWNSIDE', 'VOLATILITY_EXPANSION'] as const;
export type ForecastResearchTarget = (typeof FORECAST_RESEARCH_TARGETS)[number];
const Instant = z.string().datetime({ offset: true });

const Sample = z
  .object({
    sampleId: z.string().trim().min(1).max(160),
    assetId: z.string().trim().min(1).max(160),
    eventClusterId: z.string().trim().min(1).max(160),
    sourceId: z.string().trim().min(1).max(160),
    sourcePolicyVersion: z.string().trim().min(1).max(80),
    dataClass: z.enum(['SYNTHETIC', 'VENUE_API']),
    target: z.enum(FORECAST_RESEARCH_TARGETS),
    probability: z.number().finite().min(0).max(1),
    outcome: z.boolean(),
    trainingCutoffAt: Instant,
    issuedAt: Instant,
    targetWindowStart: Instant,
    targetWindowEnd: Instant,
    labelAvailableAt: Instant,
  })
  .strict();

export type ForecastResearchSample = z.infer<typeof Sample>;
export const ForecastResearchInput = z
  .object({
    modelVersion: z.string().trim().min(1).max(120),
    methodologyVersion: z.string().trim().min(1).max(120),
    samples: z.array(Sample).max(100_000),
  })
  .strict();

export type CalibrationBin = {
  lower: number;
  upper: number;
  count: number;
  meanPredictedProbability: number | null;
  observedFrequency: number | null;
  /** The two values as decimal strings. null: a run stored before they were calculated with decimals. */
  exact: { meanPredictedProbability: string | null; observedFrequency: string | null } | null;
};

/** The metrics as decimal strings, rounded (half to even) to the scale of their columns. */
export type ExactForecastMetrics = {
  brierScore: string | null;
  logLoss: string | null;
  expectedCalibrationError: string | null;
  brierSkillScore: string | null;
  rocAuc: string | null;
};

export type ForecastTargetEvaluation = {
  target: ForecastResearchTarget;
  sampleCount: number;
  positives: number;
  negatives: number;
  independentEventClusters: number;
  brierScore: number | null;
  logLoss: number | null;
  expectedCalibrationError: number | null;
  brierSkillScore: number | null;
  rocAuc: number | null;
  exact: ExactForecastMetrics;
  calibrationBins: CalibrationBin[];
  reviewStatus:
    | 'INSUFFICIENT_OUT_OF_SAMPLE_DATA'
    | 'SYNTHETIC_ONLY_NOT_ELIGIBLE'
    | 'MIXED_DATA_CLASS_NOT_ELIGIBLE'
    | 'CALIBRATION_NOT_ACCEPTABLE'
    | 'REVIEW_ELIGIBLE_NOT_RELEASED';
};

export type ForecastResearchEvaluation = {
  modelVersion: string;
  methodologyVersion: string;
  dataClass: 'SYNTHETIC' | 'VENUE_API' | 'MIXED' | 'NONE';
  sampleCount: number;
  releaseStatus: 'NOT_RELEASED';
  targets: ForecastTargetEvaluation[];
};

export class ForecastResearchError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MIN_SAMPLES = 100;
const MIN_POSITIVES = 20;
const MIN_NEGATIVES = 20;
const MIN_EVENT_CLUSTERS = 30;
const BIN_COUNT = 10;
/** The limit 0.05 with the tolerance it always had, so the gate is the same one as for earlier runs. */
const MAX_ECE = dec('0.050000000001');
/** Only for log loss: a probability of 0 or 1 counts as this far away from it. */
const LOG_EPSILON = dec('0.000000000000001');
/** numeric(16,12), migration 0026. */
const METRIC_SCALE = 12;
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function validateSamples(samples: ForecastResearchSample[]): void {
  const ids = new Set<string>();
  const byAssetTarget = new Map<string, ForecastResearchSample[]>();

  for (const sample of samples) {
    if (ids.has(sample.sampleId)) {
      throw new ForecastResearchError('DUPLICATE_SAMPLE_ID', 'Forecast sample IDs must be unique.');
    }
    ids.add(sample.sampleId);

    const training = Date.parse(sample.trainingCutoffAt);
    const issued = Date.parse(sample.issuedAt);
    const start = Date.parse(sample.targetWindowStart);
    const end = Date.parse(sample.targetWindowEnd);
    const label = Date.parse(sample.labelAvailableAt);
    if (!(training < issued && issued <= start && start < end && end <= label)) {
      throw new ForecastResearchError(
        'OUT_OF_SAMPLE_TIME_ORDER_INVALID',
        'Required order: training cut-off < forecast issue <= target start < target end <= label availability.',
      );
    }

    const key = sample.assetId + ':' + sample.target;
    const rows = byAssetTarget.get(key) ?? [];
    rows.push(sample);
    byAssetTarget.set(key, rows);
  }

  for (const rows of byAssetTarget.values()) {
    rows.sort((a, b) => Date.parse(a.targetWindowStart) - Date.parse(b.targetWindowStart));
    for (let index = 1; index < rows.length; index += 1) {
      if (
        Date.parse(rows[index]!.targetWindowStart) < Date.parse(rows[index - 1]!.targetWindowEnd)
      ) {
        throw new ForecastResearchError(
          'OVERLAPPING_HOLDOUT_WINDOWS',
          'Holdout windows must not overlap for the same asset and target.',
        );
      }
    }
  }
}

type Row = { p: Decimal; outcome: boolean };

const text = (value: Decimal | null) =>
  value === null ? null : toDecimalString(roundTo(value, METRIC_SCALE, 'HALF_EVEN'));
const json = (value: string | null) => (value === null ? null : Number(value));

/** Mann-Whitney with mean ranks for ties. Twice the ranks are summed: whole numbers, so nothing is rounded. */
function calculateRocAuc(rows: Row[]): Decimal | null {
  const positives = rows.filter((row) => row.outcome).length;
  const negatives = rows.length - positives;
  if (!positives || !negatives) return null;

  const sorted = [...rows].sort((a, b) => a.p.comparedTo(b.p));
  let twiceRankSum = 0;
  let index = 0;
  while (index < sorted.length) {
    let end = index + 1;
    let tiedPositives = sorted[index]!.outcome ? 1 : 0;
    while (end < sorted.length && sorted[end]!.p.equals(sorted[index]!.p)) {
      if (sorted[end]!.outcome) tiedPositives += 1;
      end += 1;
    }
    twiceRankSum += tiedPositives * (index + 1 + end);
    index = end;
  }
  return new Decimal(twiceRankSum - positives * (positives + 1)).div(
    new Decimal(2).times(positives).times(negatives),
  );
}

type Bin = {
  lower: number;
  upper: number;
  count: number;
  mean: Decimal | null;
  observed: Decimal | null;
};

/** Ten equal bins; a probability on a boundary belongs to the upper one, and 1 to the last. */
function makeCalibrationBins(rows: Row[]): Bin[] {
  const members = Array.from({ length: BIN_COUNT }, () => [] as Row[]);
  for (const row of rows)
    members[Math.min(row.p.times(BIN_COUNT).floor().toNumber(), BIN_COUNT - 1)]!.push(row);
  return members.map((bin, index) => ({
    lower: index / BIN_COUNT,
    upper: (index + 1) / BIN_COUNT,
    count: bin.length,
    mean: bin.length ? sum(bin.map((row) => row.p)).div(bin.length) : null,
    observed: bin.length
      ? new Decimal(bin.filter((row) => row.outcome).length).div(bin.length)
      : null,
  }));
}

function presentBin({ lower, upper, count, mean, observed }: Bin): CalibrationBin {
  const exact = { meanPredictedProbability: text(mean), observedFrequency: text(observed) };
  return {
    lower,
    upper,
    count,
    meanPredictedProbability: json(exact.meanPredictedProbability),
    observedFrequency: json(exact.observedFrequency),
    exact,
  };
}

/** The metrics in both forms: decimal strings, and the JSON numbers the result always had. */
const presentMetrics = (exact: ExactForecastMetrics) => ({
  brierScore: json(exact.brierScore),
  logLoss: json(exact.logLoss),
  expectedCalibrationError: json(exact.expectedCalibrationError),
  brierSkillScore: json(exact.brierSkillScore),
  rocAuc: json(exact.rocAuc),
  exact,
});

function evaluateTarget(
  target: ForecastResearchTarget,
  samples: ForecastResearchSample[],
): ForecastTargetEvaluation {
  const rows = samples
    .filter((sample) => sample.target === target)
    // The decimal number that stands in the JSON, not the binary one next to it.
    .map((sample) => ({ ...sample, p: new Decimal(sample.probability) }));
  const positives = rows.filter((row) => row.outcome).length;
  const negatives = rows.length - positives;
  const clusters = new Set(rows.map((row) => row.eventClusterId)).size;
  const classes = new Set(rows.map((row) => row.dataClass));
  const bins = makeCalibrationBins(rows);
  const calibrationBins = bins.map(presentBin);

  if (!rows.length) {
    return {
      target,
      sampleCount: 0,
      positives: 0,
      negatives: 0,
      independentEventClusters: 0,
      ...presentMetrics({
        brierScore: null,
        logLoss: null,
        expectedCalibrationError: null,
        brierSkillScore: null,
        rocAuc: null,
      }),
      calibrationBins,
      reviewStatus: 'INSUFFICIENT_OUT_OF_SAMPLE_DATA',
    };
  }

  const brierScore = sum(rows.map((row) => row.p.minus(row.outcome ? ONE : ZERO).pow(2))).div(
    rows.length,
  );
  // The mean of the logarithms is the logarithm of the product: one logarithm instead of one for each sample.
  const logLoss = rows
    .reduce((product, row) => {
      const p = min(ONE.minus(LOG_EPSILON), max(LOG_EPSILON, row.p));
      return product.times(row.outcome ? p : ONE.minus(p));
    }, ONE)
    .ln()
    .negated()
    .div(rows.length);
  const ece = sum(
    bins.map((bin) =>
      bin.mean === null || bin.observed === null
        ? ZERO
        : bin.mean.minus(bin.observed).abs().times(bin.count),
    ),
  ).div(rows.length);
  const baselineBrier = new Decimal(positives).times(negatives).div(rows.length).div(rows.length);
  const brierSkill = baselineBrier.isZero() ? null : ONE.minus(brierScore.div(baselineBrier));

  let reviewStatus: ForecastTargetEvaluation['reviewStatus'];
  if (classes.has('SYNTHETIC') && classes.has('VENUE_API')) {
    reviewStatus = 'MIXED_DATA_CLASS_NOT_ELIGIBLE';
  } else if (classes.has('SYNTHETIC')) {
    reviewStatus = 'SYNTHETIC_ONLY_NOT_ELIGIBLE';
  } else if (
    rows.length < MIN_SAMPLES ||
    positives < MIN_POSITIVES ||
    negatives < MIN_NEGATIVES ||
    clusters < MIN_EVENT_CLUSTERS
  ) {
    reviewStatus = 'INSUFFICIENT_OUT_OF_SAMPLE_DATA';
  } else if (
    ece.greaterThan(MAX_ECE) ||
    brierSkill === null ||
    brierSkill.lessThanOrEqualTo(ZERO)
  ) {
    reviewStatus = 'CALIBRATION_NOT_ACCEPTABLE';
  } else {
    reviewStatus = 'REVIEW_ELIGIBLE_NOT_RELEASED';
  }

  return {
    target,
    sampleCount: rows.length,
    positives,
    negatives,
    independentEventClusters: clusters,
    ...presentMetrics({
      brierScore: text(brierScore),
      logLoss: text(logLoss),
      expectedCalibrationError: text(ece),
      brierSkillScore: text(brierSkill),
      rocAuc: text(calculateRocAuc(rows)),
    }),
    calibrationBins,
    reviewStatus,
  };
}

export function evaluateForecastResearch(rawInput: unknown): ForecastResearchEvaluation {
  const input = ForecastResearchInput.parse(rawInput);
  validateSamples(input.samples);
  const classes = new Set(input.samples.map((sample) => sample.dataClass));
  const dataClass = classes.size === 0 ? 'NONE' : classes.size > 1 ? 'MIXED' : [...classes][0]!;
  return {
    modelVersion: input.modelVersion,
    methodologyVersion: input.methodologyVersion,
    dataClass,
    sampleCount: input.samples.length,
    releaseStatus: 'NOT_RELEASED',
    targets: FORECAST_RESEARCH_TARGETS.map((target) => evaluateTarget(target, input.samples)),
  };
}

/** What makes two evaluations the same one. Changing it would cut the stored runs off from their repeats. */
export function forecastResearchFingerprint(
  input: z.infer<typeof ForecastResearchInput>,
  policyVersions: { sourceId: string; version: string; dataClass: string }[],
): string {
  return sha256({
    modelVersion: input.modelVersion,
    methodologyVersion: input.methodologyVersion,
    samples: [...input.samples].sort((a, b) => a.sampleId.localeCompare(b.sampleId)),
    policyVersions,
  });
}

/** A stored run as it was recorded. A repeated request must not present another result under the same run. */
async function loadStoredTargets(tx: Tx, runId: string): Promise<ForecastTargetEvaluation[]> {
  const { rows } = await tx.query<{
    target: ForecastResearchTarget;
    sample_count: number;
    positives: number;
    negatives: number;
    independent_event_clusters: number;
    brier_score: string | null;
    log_loss: string | null;
    expected_calibration_error: string | null;
    brier_skill_score: string | null;
    roc_auc: string | null;
    calibration_bins: (Omit<CalibrationBin, 'exact'> & Partial<Pick<CalibrationBin, 'exact'>>)[];
    review_status: ForecastTargetEvaluation['reviewStatus'];
  }>('SELECT * FROM intel_forecast_research_target_metrics WHERE run_id = $1', [runId]);
  const stored = (value: string | null) => (value === null ? null : toDecimalString(dec(value)));
  return FORECAST_RESEARCH_TARGETS.map((target) => {
    const row = rows.find((candidate) => candidate.target === target);
    if (!row)
      throw new ForecastResearchError(
        'STORED_RUN_INCOMPLETE',
        'A stored run has no ' + target + '.',
      );
    return {
      target,
      sampleCount: row.sample_count,
      positives: row.positives,
      negatives: row.negatives,
      independentEventClusters: row.independent_event_clusters,
      ...presentMetrics({
        brierScore: stored(row.brier_score),
        logLoss: stored(row.log_loss),
        expectedCalibrationError: stored(row.expected_calibration_error),
        brierSkillScore: stored(row.brier_skill_score),
        rocAuc: stored(row.roc_auc),
      }),
      calibrationBins: row.calibration_bins.map((bin) => ({ ...bin, exact: bin.exact ?? null })),
      reviewStatus: row.review_status,
    };
  });
}

export async function persistForecastResearchEvaluation(
  db: Db,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<{ runId: string; idempotent: boolean; evaluation: ForecastResearchEvaluation }> {
  if (!Number.isFinite(now.getTime())) {
    throw new ForecastResearchError('INVALID_CLOCK', 'The forecast research clock is invalid.');
  }
  const input = ForecastResearchInput.parse(rawInput);
  validateSamples(input.samples);
  if (!input.samples.length) {
    throw new ForecastResearchError(
      'NO_EVALUATION_SAMPLES',
      'At least one out-of-sample sample is required.',
    );
  }
  const evaluation = evaluateForecastResearch(input);

  return withTransaction(db, async (tx: Tx) => {
    const sourceIds = [...new Set(input.samples.map((sample) => sample.sourceId))].sort();
    await lockSources(
      tx,
      sourceIds.map((id) => ({ kind: 'UNDERLYING' as const, id })),
      'shared',
    );

    const policyVersions: Array<{ sourceId: string; version: string; dataClass: string }> = [];
    for (const sourceId of sourceIds) {
      const loaded = await loadCurrentSourcePolicy(tx, sourceId);
      if (!loaded.policy) {
        throw new ForecastResearchError(
          'SOURCE_RIGHTS_MISSING',
          'A market source has no current, unambiguous policy.',
        );
      }
      const sourceSamples = input.samples.filter((sample) => sample.sourceId === sourceId);
      const versions = new Set(sourceSamples.map((sample) => sample.sourcePolicyVersion));
      const classes = new Set(sourceSamples.map((sample) => sample.dataClass));
      if (
        versions.size !== 1 ||
        classes.size !== 1 ||
        !versions.has(loaded.policy.version) ||
        !classes.has(loaded.policy.dataClass)
      ) {
        throw new ForecastResearchError(
          'SOURCE_PROVENANCE_MISMATCH',
          'Forecast samples do not match the current source policy version and data class.',
        );
      }
      const storage = evaluateSourceRights(loaded.policy, 'STORAGE', now);
      const calculation = evaluateSourceRights(loaded.policy, 'FEATURE_CALCULATION', now);
      if (storage.outcome !== 'ALLOW' || calculation.outcome !== 'ALLOW') {
        throw new ForecastResearchError(
          'SOURCE_RIGHTS_BLOCKED',
          'The source does not permit storage and feature calculation for forecast research.',
        );
      }
      policyVersions.push({
        sourceId,
        version: loaded.policy.version,
        dataClass: loaded.policy.dataClass,
      });
    }

    const fingerprint = forecastResearchFingerprint(input, policyVersions);
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [fingerprint]);
    const existing = await tx.query<{ run_id: string }>(
      'SELECT run_id FROM intel_forecast_research_runs WHERE fingerprint = $1',
      [fingerprint],
    );
    if (existing.rows[0]) {
      const runId = existing.rows[0].run_id;
      return {
        runId,
        idempotent: true,
        evaluation: { ...evaluation, targets: await loadStoredTargets(tx, runId) },
      };
    }

    const runId = randomUUID();
    const times = input.samples.flatMap((sample) => [
      Date.parse(sample.targetWindowStart),
      Date.parse(sample.targetWindowEnd),
    ]);
    const holdoutStartedAt = new Date(
      times.reduce((minimum, value) => Math.min(minimum, value), Number.POSITIVE_INFINITY),
    ).toISOString();
    const holdoutEndedAt = new Date(
      times.reduce((maximum, value) => Math.max(maximum, value), Number.NEGATIVE_INFINITY),
    ).toISOString();

    await tx.query(
      `INSERT INTO intel_forecast_research_runs(
        run_id, fingerprint, model_version, methodology_version, data_class,
        evaluated_at, holdout_started_at, holdout_ended_at, sample_count,
        independent_event_clusters, source_policy_versions, release_status
      ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'NOT_RELEASED')`,
      [
        runId,
        fingerprint,
        input.modelVersion,
        input.methodologyVersion,
        evaluation.dataClass,
        now.toISOString(),
        holdoutStartedAt,
        holdoutEndedAt,
        evaluation.sampleCount,
        new Set(input.samples.map((sample) => sample.eventClusterId)).size,
        JSON.stringify(policyVersions),
      ],
    );

    for (const target of evaluation.targets) {
      await tx.query(
        `INSERT INTO intel_forecast_research_target_metrics(
          run_id, target, sample_count, positives, negatives, independent_event_clusters,
          brier_score, log_loss, expected_calibration_error, brier_skill_score, roc_auc,
          calibration_bins, review_status
        ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          runId,
          target.target,
          target.sampleCount,
          target.positives,
          target.negatives,
          target.independentEventClusters,
          target.exact.brierScore,
          target.exact.logLoss,
          target.exact.expectedCalibrationError,
          target.exact.brierSkillScore,
          target.exact.rocAuc,
          JSON.stringify(target.calibrationBins),
          target.reviewStatus,
        ],
      );
    }

    return { runId, idempotent: false, evaluation };
  });
}
