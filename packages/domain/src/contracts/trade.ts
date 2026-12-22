import { z } from 'zod';
import { DecimalString, IsoDateTime, ProbabilityString } from './common';
import { dec, isDecimalString } from '../decimal';
import { Engine, ExitReason, TradeType, TRADE_TYPES_BY_ENGINE } from '../strategy/tradeTypes';

const shortText = z.string().trim().min(1).max(500);
const longText = z.string().trim().min(1).max(4000);

export const EvidenceInput = z.object({
  title: shortText,
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .nullable(),
  publisher: z.string().trim().max(200).nullable(),
  publishedAt: IsoDateTime.nullable(),
  retrievedAt: IsoDateTime,
  stance: z.enum(['SUPPORTS', 'CONTRADICTS', 'CONTEXT']),
  note: z.string().trim().max(2000),
});
export type EvidenceInput = z.infer<typeof EvidenceInput>;

export const RationaleInput = z.object({
  summary: longText,
  reasonsFor: z.array(shortText).min(1).max(20),
  reasonsAgainst: z.array(shortText).min(1).max(20),
  assumptions: z.array(shortText).max(20),
  uncertainties: z.array(shortText).max(20),
  confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  entryConditions: longText,
  exitConditions: longText,
  stopConditions: longText,
  evidence: z.array(EvidenceInput).max(50),
});
export type RationaleInput = z.infer<typeof RationaleInput>;

export const PaperEntryRequest = z
  .object({
    engine: Engine,
    tradeType: TradeType,
    marketId: z.string().min(1).max(200),
    outcomeId: z.string().min(1).max(200),
    quantity: DecimalString,
    limitPrice: DecimalString,
    timeInForce: z.enum(['IOC', 'FOK']),
    idempotencyKey: z.uuid(),
    /** Optional immutable forecast (SYN-22) this entry is based on; must be the caller's and unexpired. */
    forecastId: z.uuid().nullish(),
    probability: z
      .object({
        /** Probability the SELECTED outcome resolves true. */
        value: ProbabilityString,
        /** USER_ESTIMATE (workspace) or SIGNAL_MODEL_EXPERIMENTAL (entry against a published signal). */
        source: z.enum(['USER_ESTIMATE', 'SIGNAL_MODEL_EXPERIMENTAL']),
        uncertaintyLow: ProbabilityString.nullable(),
        uncertaintyHigh: ProbabilityString.nullable(),
      })
      .nullable(),
    scalp: z
      .object({
        targetExitPrice: DecimalString,
        stopExitPrice: DecimalString,
        maxHoldSeconds: z
          .number()
          .int()
          .positive()
          .max(7 * 24 * 3600),
        assumedTargetProbability: ProbabilityString.nullable(),
        finalOutcomeProbability: ProbabilityString.nullable(),
        signalDescription: longText,
      })
      .nullable(),
    rationale: RationaleInput,
  })
  .superRefine((v, ctx) => {
    if (!TRADE_TYPES_BY_ENGINE[v.engine].includes(v.tradeType)) {
      ctx.addIssue({
        code: 'custom',
        path: ['tradeType'],
        message: `${v.tradeType} is not a ${v.engine} trade type`,
      });
    }
    if (v.engine === 'PROBABILITY' && !v.probability) {
      ctx.addIssue({
        code: 'custom',
        path: ['probability'],
        message: 'Probability trades require an estimate',
      });
    }
    if (v.engine === 'SCALP' && !v.scalp) {
      ctx.addIssue({
        code: 'custom',
        path: ['scalp'],
        message: 'Scalp trades require an exit plan',
      });
    }
    if (v.engine === 'PROBABILITY' && v.scalp) {
      ctx.addIssue({
        code: 'custom',
        path: ['scalp'],
        message: 'Scalp parameters are not valid for probability trades',
      });
    }
    // An uncertainty interval must be ordered and contain the point estimate.
    const p = v.probability;
    if (p && isDecimalString(p.value)) {
      const value = dec(p.value);
      const low =
        p.uncertaintyLow && isDecimalString(p.uncertaintyLow) ? dec(p.uncertaintyLow) : null;
      const high =
        p.uncertaintyHigh && isDecimalString(p.uncertaintyHigh) ? dec(p.uncertaintyHigh) : null;
      if ((p.uncertaintyLow === null) !== (p.uncertaintyHigh === null)) {
        ctx.addIssue({
          code: 'custom',
          path: ['probability'],
          message: 'Provide both uncertainty bounds or neither',
        });
      }
      if (low && value.lessThan(low)) {
        ctx.addIssue({
          code: 'custom',
          path: ['probability', 'uncertaintyLow'],
          message: 'Lower bound exceeds the estimate',
        });
      }
      if (high && value.greaterThan(high)) {
        ctx.addIssue({
          code: 'custom',
          path: ['probability', 'uncertaintyHigh'],
          message: 'Upper bound is below the estimate',
        });
      }
    }
  });
export type PaperEntryRequest = z.infer<typeof PaperEntryRequest>;

/** Preview uses the same inputs without rationale/idempotency. Nothing is persisted. */
export const PaperPreviewRequest = z.object({
  engine: Engine,
  marketId: z.string().min(1).max(200),
  outcomeId: z.string().min(1).max(200),
  quantity: DecimalString,
  limitPrice: DecimalString,
  timeInForce: z.enum(['IOC', 'FOK']),
  probability: z.object({ value: ProbabilityString }).nullable(),
  scalp: z
    .object({
      targetExitPrice: DecimalString,
      stopExitPrice: DecimalString,
      maxHoldSeconds: z
        .number()
        .int()
        .positive()
        .max(7 * 24 * 3600),
      assumedTargetProbability: ProbabilityString.nullable(),
    })
    .nullable(),
  exitConditions: z.string().trim().max(4000).nullable(),
});
export type PaperPreviewRequest = z.infer<typeof PaperPreviewRequest>;

export const PaperExitRequest = z.object({
  reason: ExitReason,
  /** null = exit the full remaining position. */
  quantity: DecimalString.nullable(),
  limitPrice: DecimalString,
  timeInForce: z.enum(['IOC', 'FOK']),
  idempotencyKey: z.uuid(),
  note: z.string().trim().max(2000),
});
export type PaperExitRequest = z.infer<typeof PaperExitRequest>;
