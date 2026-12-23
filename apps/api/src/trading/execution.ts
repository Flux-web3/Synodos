import {
  dec,
  simulateTakerOrder,
  type BookLevel,
  type FeeSchedule,
  type OrderBookSnapshot,
  type OrderCapabilityProfile,
  type OrderRequest,
  type SimulationResult,
} from '@synodos/domain';

export interface PaperAssumptionsConfig {
  simulatedLatencyMs: number;
  depthHaircut: string;
}

export const DEFAULT_PAPER_ASSUMPTIONS: PaperAssumptionsConfig = {
  simulatedLatencyMs: 250,
  depthHaircut: '1',
};

/**
 * Execution port. The ONLY implementation in this release is the paper simulator (ADR-010).
 * It is called strictly after the report + authorized order have been committed.
 */
export interface ExecutionPort {
  readonly mode: 'PAPER';
  execute(args: {
    order: OrderRequest;
    book: OrderBookSnapshot;
    /** For a SELL: the part of the shared bids it was allocated when it was authorized. */
    allocatedBids: readonly BookLevel[] | null;
    profile: OrderCapabilityProfile;
    feeSchedule: FeeSchedule;
  }): Promise<SimulationResult>;
}

export class PaperExecutionEngine implements ExecutionPort {
  readonly mode = 'PAPER' as const;
  constructor(private readonly assumptions: PaperAssumptionsConfig = DEFAULT_PAPER_ASSUMPTIONS) {}
  async execute(args: {
    order: OrderRequest;
    book: OrderBookSnapshot;
    allocatedBids: readonly BookLevel[] | null;
    profile: OrderCapabilityProfile;
    feeSchedule: FeeSchedule;
  }): Promise<SimulationResult> {
    return simulateTakerOrder({
      ...args,
      assumptions: {
        simulatedLatencyMs: this.assumptions.simulatedLatencyMs,
        depthHaircut: dec(this.assumptions.depthHaircut),
      },
    });
  }
}
