import { createHash, randomUUID } from 'node:crypto';
import { evaluateSourceRights } from '@synodos/domain';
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
const MAX_ECE = 0.05;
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

function calculateRocAuc(rows: Array<{ probability: number; outcome: boolean }>): number | null {
  const positives = rows.filter((row) => row.outcome).length;
  const negatives = rows.length - positives;
  if (!positives || !negatives) return null;

  const sorted = [...rows].sort((a, b) => a.probability - b.probability);
  let positiveRankSum = 0;
  let index = 0;
  while (index < sorted.length) {
    let end = index + 1;
    while (end < sorted.length && sorted[end]!.probability === sorted[index]!.probability) end += 1;
    const averageRank = (index + 1 + end) / 2;
    for (let cursor = index; cursor < end; cursor += 1) {
      if (sorted[cursor]!.outcome) positiveRankSum += averageRank;
    }
    index = end;
  }
  return (positiveRankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

function makeCalibrationBins(
  rows: Array<{ probability: number; outcome: boolean }>,
): CalibrationBin[] {
  return Array.from({ length: BIN_COUNT }, (_, index) => {
    const lower = index / BIN_COUNT;
    const upper = (index + 1) / BIN_COUNT;
    const members = rows.filter((row) =>
      index === BIN_COUNT - 1
        ? row.probability >= lower && row.probability <= upper
        : row.probability >= lower && row.probability < upper,
    );
    if (!members.length) {
      return { lower, upper, count: 0, meanPredictedProbability: null, observedFrequency: null };
    }
    return {
      lower,
      upper,
      count: members.length,
      meanPredictedProbability:
        members.reduce((sum, row) => sum + row.probability, 0) / members.length,
      observedFrequency: members.filter((row) => row.outcome).length / members.length,
    };
  });
}

function evaluateTarget(
  target: ForecastResearchTarget,
  samples: ForecastResearchSample[],
): ForecastTargetEvaluation {
  const rows = samples.filter((sample) => sample.target === target);
  const positives = rows.filter((row) => row.outcome).length;
  const negatives = rows.length - positives;
  const clusters = new Set(rows.map((row) => row.eventClusterId)).size;
  const classes = new Set(rows.map((row) => row.dataClass));
  const calibrationBins = makeCalibrationBins(rows);

  if (!rows.length) {
    return {
      target,
      sampleCount: 0,
      positives: 0,
      negatives: 0,
      independentEventClusters: 0,
      brierScore: null,
      logLoss: null,
      expectedCalibrationError: null,
      brierSkillScore: null,
      rocAuc: null,
      calibrationBins,
      reviewStatus: 'INSUFFICIENT_OUT_OF_SAMPLE_DATA',
    };
  }

  const epsilon = 1e-15;
  const brierScore =
    rows.reduce((sum, row) => sum + (row.probability - Number(row.outcome)) ** 2, 0) / rows.length;
  const logLoss =
    rows.reduce((sum, row) => {
      const p = Math.min(1 - epsilon, Math.max(epsilon, row.probability));
      return sum - (row.outcome ? Math.log(p) : Math.log(1 - p));
    }, 0) / rows.length;
  const ece = calibrationBins.reduce((sum, bin) => {
    if (
      bin.count === 0 ||
      bin.meanPredictedProbability === null ||
      bin.observedFrequency === null
    ) {
      return sum;
    }
    return (
      sum +
      (bin.count / rows.length) * Math.abs(bin.meanPredictedProbability - bin.observedFrequency)
    );
  }, 0);
  const prevalence = positives / rows.length;
  const baselineBrier = prevalence * (1 - prevalence);
  const brierSkill = baselineBrier > 0 ? 1 - brierScore / baselineBrier : null;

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
  } else if (ece > MAX_ECE + 1e-12 || brierSkill === null || brierSkill <= 0) {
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
    brierScore,
    logLoss,
    expectedCalibrationError: ece,
    brierSkillScore: brierSkill,
    rocAuc: calculateRocAuc(rows),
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

    const canonicalSamples = [...input.samples].sort((a, b) =>
      a.sampleId.localeCompare(b.sampleId),
    );
    const fingerprint = sha256({
      modelVersion: input.modelVersion,
      methodologyVersion: input.methodologyVersion,
      samples: canonicalSamples,
      policyVersions,
    });
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [fingerprint]);
    const existing = await tx.query<{ run_id: string }>(
      'SELECT run_id FROM intel_forecast_research_runs WHERE fingerprint = $1',
      [fingerprint],
    );
    if (existing.rows[0]) {
      return { runId: existing.rows[0].run_id, idempotent: true, evaluation };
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
          target.brierScore,
          target.logLoss,
          target.expectedCalibrationError,
          target.brierSkillScore,
          target.rocAuc,
          JSON.stringify(target.calibrationBins),
          target.reviewStatus,
        ],
      );
    }

    return { runId, idempotent: false, evaluation };
  });
}
