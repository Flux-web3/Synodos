import { z } from 'zod';

/** Order lifecycle from Notion 03 §Order state machine. */
export const OrderStatus = z.enum([
  'CREATED',
  'RISK_PENDING',
  'REJECTED',
  'AWAITING_APPROVAL',
  'AUTHORIZED',
  'SUBMITTING',
  'OPEN',
  'PARTIALLY_FILLED',
  'FILLED',
  'CANCEL_PENDING',
  'CANCELLED',
  'EXPIRED',
  'FAILED',
  'UNKNOWN',
]);
export type OrderStatus = z.infer<typeof OrderStatus>;

const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  CREATED: ['RISK_PENDING'],
  RISK_PENDING: ['REJECTED', 'AWAITING_APPROVAL', 'AUTHORIZED'],
  AWAITING_APPROVAL: ['AUTHORIZED', 'REJECTED', 'EXPIRED'],
  AUTHORIZED: ['SUBMITTING', 'EXPIRED', 'CANCELLED'],
  SUBMITTING: ['OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'FAILED', 'UNKNOWN'],
  OPEN: ['PARTIALLY_FILLED', 'FILLED', 'CANCEL_PENDING', 'CANCELLED', 'EXPIRED'],
  PARTIALLY_FILLED: ['PARTIALLY_FILLED', 'FILLED', 'CANCEL_PENDING', 'CANCELLED', 'EXPIRED'],
  CANCEL_PENDING: ['CANCELLED', 'FILLED', 'PARTIALLY_FILLED'],
  // A submit timeout is UNKNOWN, never FAILED: it is resolved by reconciliation, not blind retry.
  UNKNOWN: ['OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'FAILED', 'EXPIRED'],
  REJECTED: [],
  FILLED: [],
  CANCELLED: [],
  EXPIRED: [],
  FAILED: [],
};

export const TERMINAL_ORDER_STATUSES: readonly OrderStatus[] = [
  'REJECTED',
  'FILLED',
  'CANCELLED',
  'EXPIRED',
  'FAILED',
];

export class InvalidOrderTransitionError extends Error {
  constructor(
    readonly from: OrderStatus,
    readonly to: OrderStatus,
  ) {
    super(`Illegal order transition ${from} → ${to}`);
    this.name = 'InvalidOrderTransitionError';
  }
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) throw new InvalidOrderTransitionError(from, to);
}

/** Validate a whole path, e.g. CREATED → RISK_PENDING → AUTHORIZED. */
export function assertPath(path: readonly OrderStatus[]): void {
  for (let i = 1; i < path.length; i += 1) assertTransition(path[i - 1]!, path[i]!);
}
