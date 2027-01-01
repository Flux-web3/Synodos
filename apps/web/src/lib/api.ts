'use client';

import { offlineRefusal } from './offlineGuard';
import { isOnline } from './online';

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | null,
  ) {
    super(
      body?.error.message ??
        (status === 0
          ? 'SYNODOS could not be reached. Check your connection and try again.'
          : `The request failed (${status}). Try again.`),
    );
  }
  get code(): string {
    return this.body?.error.code ?? 'UNKNOWN';
  }
  get details(): unknown {
    return this.body?.error.details;
  }
}

/** Something answered, but not with what was asked for: that is no connection problem, so it is not called one. */
export const unreadable = () =>
  new ApiError(0, {
    error: { code: 'UNREADABLE_ANSWER', message: 'The answer could not be read. Try again.' },
  });

/** Same-origin API call through the Next.js proxy. Mutations carry the CSRF header. */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const method = init.method ?? 'GET';
  // Offline: a paper action is refused here, before any request exists. It is never queued, stored or
  // replayed on reconnect (the service worker does not intercept /api at all).
  const refusal = offlineRefusal(method, path, isOnline());
  if (refusal) throw new ApiError(0, { error: { ...refusal } });
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' ? { 'x-synodos-csrf': '1' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  });
  if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) {
    window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
  }
  if (!res.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      body = null;
    }
    throw new ApiError(res.status, body);
  }
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw unreadable();
  }
}

/** Messages for risk reason codes, so rejections are explained instead of shown as raw codes. */
export const REASON_TEXT: Record<string, string> = {
  MODE_PAPER_ONLY: 'Only paper trading exists in this release.',
  MARKET_TRADABLE: 'The market is not open for trading.',
  INSTRUMENT_SUPPORTED: 'This instrument type is not supported yet.',
  MARKET_NOT_PAST_CLOSE: 'The market has passed its close time.',
  QUOTE_FRESH: 'The order book snapshot is too old.',
  DATA_RIGHTS: 'Data-use permission for this venue is not granted.',
  ORDER_CAPABILITY: 'The order does not conform to the venue’s order rules (tick, size, type).',
  FEE_SCHEDULE_KNOWN: 'Fees are unknown; unknown fees are never assumed to be zero.',
  DEPTH_SUFFICIENT: 'Not enough executable depth within your limit price.',
  SPREAD_WITHIN_LIMIT: 'The spread is wider than your risk policy allows.',
  POSITION_NOTIONAL_LIMIT: 'The cost exceeds your maximum position size.',
  MAX_LOSS_LIMIT: 'The maximum loss exceeds your per-trade limit.',
  NET_EDGE_ABOVE_FLOOR: 'Net expected value per contract is below your minimum edge.',
  CAPITAL_AVAILABLE: 'Not enough paper cash.',
  MARKET_EXPOSURE_LIMIT: 'Exposure to this market would exceed your limit.',
  DAILY_LOSS_LIMIT: 'Your daily loss limit has been reached.',
  EXIT_PLAN_DEFINED: 'An exit plan is required before entry.',
  STOP_BELOW_BID:
    'The stop is already reached, or too close to the current bid. The position would be sold at once.',
  EXIT_DEPTH_SUFFICIENT: 'Too few buyers at or above the stop price to sell this quantity.',
  STOP_LOSS_WITHIN_PLAN:
    'The price has risen since this plan was made: a fall to its stop would lose more than planned. It can be opened again if the price comes back.',
  EXIT_DEPTH_AFTER_RESERVATIONS:
    'Your other positions in this outcome already need the buyers at or above the stop price.',
  SCALP_ENTRIES_ENABLED: 'Scalp entries are off by default. Enable them in Settings → Risk policy.',
  MAX_HOLD_WITHIN_LIMIT: 'Maximum hold time exceeds your scalp limit.',
  PRE_RESOLUTION_BUFFER: 'The planned hold runs too close to market close.',
  POSITION_SUFFICIENT: 'Exit size exceeds the open position.',
  EVALUATION: 'The trade could not be evaluated.',
  KILL_SWITCH_ENGAGED: 'The operator kill switch is engaged: no new paper entries are accepted.',
  CAPITAL_AVAILABLE_AFTER_RESERVATIONS: 'Other pending orders have reserved your available cash.',
  MARKET_EXPOSURE_AFTER_RESERVATIONS:
    'Other pending orders have reserved your exposure budget for this market.',
};
