import { z } from 'zod';
import {
  DecimalString,
  decidePaperExit,
  PaperEntryRequest,
  signalVersionHash,
  dec,
  DEFAULT_SCALP_PARAMS,
  VALUE_STRATEGY_VERSION,
  scalpConditions,
  type SignalSnapshotRef,
  type SignalState,
  type SignalStrategy,
  type SignalVenueActionPlan,
  type SignalVersionContent,
} from '@synodos/domain';
import { withTimeout, type MarketDataProvider } from '@synodos/venues';
import type { Db, Tx } from '../db/pool';
import { contentSources, lockSources, RightsEvaluator, type SourceRef } from './currentRights';
import { AppError } from '../errors';
import type { PaperTradingService, TradeResult } from '../trading/paperService';
import { killSwitchEngaged, killSwitchExitScope, recordKillSwitchOutcomes } from './controls';

/** Deterministic RFC-4122-shaped UUID (version 5 layout) from a string, for idempotent automation. */
import { deterministicUuid } from './ids';

export { deterministicUuid };

export const SignalEntryBody = z.object({
  idempotencyKey: z.uuid(),
  /** Defaults to the action's planned quantity. Risk controls still apply. */
  quantity: DecimalString.nullable().default(null),
  /** The user's own note; the frozen signal content is attached regardless. */
  note: z.string().trim().max(2000).default(''),
});

interface ActionRow {
  action_id: string;
  signal_id: string;
  version: number;
  status: string;
  match_grade: string;
  listing_id: string;
  plan: SignalVenueActionPlan;
  plan_hash: string;
  state: SignalState;
  current_version: number;
  strategy: SignalStrategy;
  proposition_id: string;
  content: SignalVersionContent;
  content_hash: string;
  title: string;
}

/**
 * Paper entry from a published SignalVenueAction. Every gate is re-checked server-side at entry time;
 * the order then goes through the normal paper path (risk → Trade Decision Report + frozen snapshot +
 * AUTHORIZED order in Transaction A → paper simulator). Nothing here can reach a live venue.
 */
export class SignalPaperService {
  constructor(private readonly d: { db: Db; trading: PaperTradingService; now: () => Date }) {}

  async loadAction(signalId: string, actionId: string): Promise<ActionRow> {
    const { rows } = await this.d.db.query<ActionRow>(
      `SELECT a.action_id, a.signal_id, a.version, a.status, a.match_grade, a.listing_id, a.plan, a.plan_hash,
              s.state, s.current_version, s.strategy, s.proposition_id, v.content, v.content_hash, p.title
         FROM signal_venue_actions a JOIN signals s ON s.signal_id = a.signal_id
         JOIN signal_versions v ON v.signal_id = a.signal_id AND v.version = a.version
         JOIN propositions p ON p.proposition_id = s.proposition_id
        WHERE a.action_id = $1 AND a.signal_id = $2`,
      [actionId, signalId],
    );
    const r = rows[0];
    if (!r) throw new AppError('NOT_FOUND', 404, 'Signal action not found');
    return r;
  }

  /** The normal paper entry this action stands for. The same action and body always give the same request. */
  private entryRequest(a: ActionRow, body: z.infer<typeof SignalEntryBody>): PaperEntryRequest {
    const plan = a.plan;
    const limitPrice = plan.entry.limitPrice;
    if (!limitPrice)
      throw new AppError('CONFLICT', 409, 'Action has no entry limit', {
        reasonCodes: ['NO_ENTRY_LIMIT'],
      });
    const quantity = body.quantity ?? plan.liquidity.plannedQuantity;
    const c = a.content;
    // A scalp's levels belong to one venue, and the signal's own text describes its anchor venue: the
    // position gets the words for the plan it is opened on. Value texts name no venue and no price.
    const { entry, exit, invalidation } =
      a.strategy === 'PRICE_SCALP'
        ? scalpConditions({
            venueId: plan.listing.venueId,
            outcomeId: plan.listing.outcomeId,
            entryLimit: limitPrice,
            targetPrice: plan.exit.targetPrice,
            stopPrice: plan.stop.price,
            momentumTicks: plan.economics.momentumTicks ?? null,
            maxHoldSeconds: plan.maxHoldSeconds,
            reversalTicks: DEFAULT_SCALP_PARAMS.triggerTicks,
          })
        : c;
    const conditions = (xs: SignalVersionContent['entry']) =>
      xs.map((x) => x.text).join('; ') || 'n/a';
    const rationale = {
      summary:
        `Paper entry against signal ${a.signal_id} v${a.version} (${a.strategy}) on ${plan.listing.venueId}: ${a.title}. SYNTHETIC data; experimental strategy. ${body.note}`.trim(),
      reasonsFor:
        a.strategy === 'PROBABILITY_VALUE'
          ? [
              `Conservative edge per unit after ${plan.listing.venueId} fees: ${plan.economics.conservativeEdgePerUnit ?? 'n/a'}`,
            ]
          : [
              `Momentum ${plan.economics.momentumTicks ?? 'n/a'} ticks; net at target ${plan.economics.netAtTarget ?? 'n/a'} after fees`,
            ],
      reasonsAgainst: [
        'Model and strategy are EXPERIMENTAL and not calibrated against outcomes',
        'Data is SYNTHETIC; fills are simulated',
      ],
      assumptions: ['Paper simulation only', `Match grade ${a.match_grade}`],
      uncertainties: c.modelProbability
        ? [`Model band ${c.modelProbability.low}–${c.modelProbability.high}`]
        : ['Short-horizon price path noise'],
      confidence: 'LOW' as const,
      entryConditions: conditions(entry),
      exitConditions: conditions(exit),
      stopConditions: conditions(invalidation),
      evidence: [],
    };
    if (a.strategy === 'PROBABILITY_VALUE') {
      const mp = c.modelProbability;
      if (!mp)
        throw new AppError('CONFLICT', 409, 'Signal has no model probability', {
          reasonCodes: ['NO_MODEL_PROBABILITY'],
        });
      const yes = c.outcomeId === 'yes';
      const low = yes ? mp.low : dec('1').minus(mp.high).toFixed();
      const high = yes ? mp.high : dec('1').minus(mp.low).toFixed();
      return PaperEntryRequest.parse({
        engine: 'PROBABILITY',
        tradeType: 'PROBABILITY_VALUE',
        marketId: plan.listing.marketId,
        outcomeId: plan.listing.outcomeId,
        quantity,
        limitPrice,
        timeInForce: 'IOC',
        idempotencyKey: body.idempotencyKey,
        // The conservative bound is used as the decision probability (never the optimistic centre).
        probability: {
          value: low,
          source: 'SIGNAL_MODEL_EXPERIMENTAL',
          uncertaintyLow: low,
          uncertaintyHigh: high,
        },
        scalp: null,
        rationale,
      });
    }
    if (!plan.exit.targetPrice || !plan.stop.price)
      throw new AppError('CONFLICT', 409, 'Action has no exit plan', {
        reasonCodes: ['NO_EXIT_PLAN'],
      });
    return PaperEntryRequest.parse({
      engine: 'SCALP',
      tradeType: 'SCALP_MOMENTUM',
      marketId: plan.listing.marketId,
      outcomeId: plan.listing.outcomeId,
      quantity,
      limitPrice,
      timeInForce: 'IOC',
      idempotencyKey: body.idempotencyKey,
      probability: null,
      scalp: {
        targetExitPrice: plan.exit.targetPrice,
        stopExitPrice: plan.stop.price,
        maxHoldSeconds: plan.maxHoldSeconds,
        assumedTargetProbability: null,
        finalOutcomeProbability: null,
        signalDescription: conditions(entry),
      },
      rationale,
    });
  }

  async enter(
    userId: string,
    signalId: string,
    actionId: string,
    raw: unknown,
    correlationId: string,
  ): Promise<TradeResult> {
    const body = SignalEntryBody.parse(raw);
    const a = await this.loadAction(signalId, actionId);
    // A repetition gets its first answer, whatever has become of the signal since.
    const repeated = await this.d.trading.repeatedEntry(userId, body.idempotencyKey, () =>
      this.entryRequest(a, body),
    );
    if (repeated) return repeated;
    const now = this.d.now();
    const reasons: string[] = [];
    if (a.state !== 'ENTRY_TRIGGERED') reasons.push(`SIGNAL_${a.state}`);
    if (a.version !== a.current_version) reasons.push('SUPERSEDED_VERSION');
    if (a.status !== 'ACTIONABLE') reasons.push('ACTION_NOT_ACTIONABLE', ...a.plan.reasonCodes);
    if (Date.parse(a.content.expiresAt) <= now.getTime()) reasons.push('SIGNAL_WINDOW_ELAPSED');
    if (await killSwitchEngaged(this.d.db)) reasons.push('KILL_SWITCH_ENGAGED');
    if (signalVersionHash(a.content) !== a.content_hash) reasons.push('SIGNAL_CONTENT_INTEGRITY');
    // v1 raised a stop that had no room to one tick; such a plan must not outlive the pass that replaces it.
    if (a.strategy === 'PROBABILITY_VALUE' && a.content.strategyVersion !== VALUE_STRATEGY_VERSION)
      reasons.push('SUPERSEDED_STRATEGY');
    if (reasons.length)
      throw new AppError('CONFLICT', 409, 'This signal action is not open for a paper entry', {
        reasonCodes: [...new Set(reasons)],
      });

    const req = this.entryRequest(a, body);
    const { plan, content: c } = a;
    const ref: SignalSnapshotRef = {
      signalId: a.signal_id,
      signalVersion: a.version,
      contentHash: a.content_hash,
      strategy: a.strategy,
      strategyVersion: c.strategyVersion,
      modelVersion: c.modelVersion,
      featureSetVersion: c.featureSetVersion,
      propositionId: a.proposition_id,
      actionId: a.action_id,
      planHash: a.plan_hash,
      listingId: a.listing_id,
      matchGrade: a.match_grade as SignalSnapshotRef['matchGrade'],
      plan: plan as unknown as Record<string, unknown>,
      signalContent: c as unknown as Record<string, unknown>,
    };
    // R1: current rights for every source the signal content and this venue plan derive from, checked
    // inside Transaction A under shared locks (a concurrent policy change serialises with the entry).
    const sources: SourceRef[] = [
      ...contentSources(a.content),
      { kind: 'VENUE', id: plan.listing.venueId },
    ];
    // Fast pre-check (clear 403 before risk evaluation); the in-transaction check below is authoritative.
    const pre = await new RightsEvaluator(this.d.db, this.d.now()).evaluate(sources, 'PAPER_ENTRY');
    if (!pre.allowed)
      throw new AppError(
        'DATA_RIGHTS_DENIED',
        403,
        'Current data rights do not permit a paper entry on this signal',
        {
          reasonCodes: ['RIGHTS_NOT_CURRENT', ...pre.reasonCodes],
        },
      );
    const authorize = async (tx: Tx) => {
      await lockSources(tx, sources, 'shared');
      const current = await new RightsEvaluator(tx, this.d.now()).evaluate(sources, 'PAPER_ENTRY');
      if (!current.allowed)
        throw new AppError(
          'DATA_RIGHTS_DENIED',
          403,
          'Current data rights do not permit a paper entry on this signal',
          {
            reasonCodes: ['RIGHTS_NOT_CURRENT', ...current.reasonCodes],
          },
        );
    };
    return this.d.trading.enter(userId, req, correlationId, ref, authorize);
  }
}

export interface ExitMonitorResult {
  checked: number;
  exited: { reportId: string; reason: string; status: string }[];
  errors: { reportId: string; code: string }[];
}

/**
 * Automated paper exits for signal-linked positions (kill switch / target / stop / time / invalidation /
 * reversal), then the outcome record of positions a kill switch activation closed. Each pass decides from
 * the current state, so a pass that failed, crashed or filled only part is simply continued by the next.
 */
export async function monitorPaperExits(d: {
  db: Db;
  trading: PaperTradingService;
  provider: MarketDataProvider;
  providerTimeoutMs: number;
  now: () => Date;
}): Promise<ExitMonitorResult> {
  const now = d.now();
  const { rows } = await d.db.query<{
    report_id: string;
    user_id: string;
    market_id: string;
    outcome_id: string;
    quantity: string;
    cost_basis: string;
    opened_at: Date;
    plan: SignalVenueActionPlan;
    state: SignalState;
    strategy: SignalStrategy;
  }>(
    `SELECT l.report_id, l.user_id, p.market_id, p.outcome_id, p.quantity, p.cost_basis, p.opened_at, a.plan, s.state, s.strategy
       FROM signal_paper_links l
       JOIN positions p ON p.report_id = l.report_id AND p.status = 'OPEN'
       JOIN trade_reports r ON r.id = l.report_id AND r.status = 'OPEN'
       JOIN signal_venue_actions a ON a.action_id = l.action_id
       JOIN signals s ON s.signal_id = l.signal_id
      ORDER BY p.opened_at, p.report_id`,
  );
  // Read after the positions: if the switch is engaged now, every position listed above was opened before it.
  const closedByKillSwitch = await killSwitchExitScope(d.db);
  const res: ExitMonitorResult = { checked: rows.length, exited: [], errors: [] };
  for (const r of rows) {
    const killSwitch = closedByKillSwitch(r.report_id);
    let bid: string | null = null;
    try {
      const book = await withTimeout(d.provider.venue, d.providerTimeoutMs, () =>
        d.provider.getOrderBook(r.market_id, r.outcome_id),
      );
      bid = book.bids[0]?.price ?? null;
    } catch {
      res.errors.push({ reportId: r.report_id, code: 'PROVIDER_UNAVAILABLE' });
      continue;
    }
    const entryPrice = dec(r.quantity).isZero()
      ? null
      : dec(r.cost_basis).dividedBy(r.quantity).toFixed();
    const decision = decidePaperExit({
      strategy: r.strategy,
      signalState: r.state,
      killSwitch,
      plan: {
        exit: { targetPrice: r.plan.exit.targetPrice },
        stop: { price: r.plan.stop.price },
        maxHoldSeconds: r.plan.maxHoldSeconds,
      },
      entryPrice,
      bestBid: bid,
      openedAt: r.opened_at,
      now,
    });
    // Not silent: the operator ordered this position closed and it cannot be.
    if (killSwitch && bid === null) res.errors.push({ reportId: r.report_id, code: 'NO_BID' });
    if (!decision.exit || !decision.reason || bid === null) continue;
    const bucket = Math.floor(now.getTime() / 60_000);
    try {
      const out = await d.trading.exit(
        r.user_id,
        r.report_id,
        {
          reason: decision.reason,
          quantity: null,
          limitPrice: bid,
          timeInForce: 'IOC',
          idempotencyKey: deterministicUuid(
            `exit|${r.report_id}|${decision.reason}|${bucket}|${bid}`,
          ),
          note: `Automated paper exit on ${r.plan.listing.venueId} by the signal exit monitor: ${decision.detail}`,
        },
        `exit-monitor-${bucket}`,
        { system: 'exit-monitor' },
      );
      res.exited.push({ reportId: r.report_id, reason: decision.reason, status: out.reportStatus });
    } catch (err) {
      res.errors.push({ reportId: r.report_id, code: (err as { code?: string }).code ?? 'ERROR' });
    }
  }
  await recordKillSwitchOutcomes(d.db);
  return res;
}
