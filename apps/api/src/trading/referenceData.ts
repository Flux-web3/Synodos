import {
  MANUAL_STRATEGIES,
  SCALP_STRATEGY_VERSION,
  VALUE_STRATEGY_VERSION,
  VenueDataRightsPolicy,
  type FeeSchedule,
  type OrderCapabilityProfile,
  type VenueId,
} from '@synodos/domain';
import {
  DEFAULT_DATA_RIGHTS_POLICIES,
  MOCK_ALT_BINARY_PROFILE,
  MOCK_ALT_FEE_SCHEDULE,
  MOCK_BINARY_PROFILE,
  MOCK_COMBO_PROFILE,
  MOCK_FEE_SCHEDULE,
  ROBINHOOD_CONFORMANCE_FIXTURE,
  VENUE_REGISTRY,
} from '@synodos/venues';
import type { Db, Queryable } from '../db/pool';
import { withTransaction } from '../db/pool';

/**
 * Idempotently sync code-defined reference data. Versioned records are insert-only (a changed record
 * must carry a new version); venue registry rows are upserted.
 */
export async function syncReferenceData(db: Db): Promise<void> {
  await withTransaction(db, async (tx) => {
    for (const v of VENUE_REGISTRY) {
      await tx.query(
        `INSERT INTO venues (venue_id, display_name, role, adapter_status, execution_eligible, registry)
         VALUES ($1, $2, $3, $4, false, $5)
         ON CONFLICT (venue_id) DO UPDATE SET display_name = EXCLUDED.display_name, role = EXCLUDED.role,
           adapter_status = EXCLUDED.adapter_status, registry = EXCLUDED.registry, updated_at = now()`,
        [v.venue, v.displayName, v.role, v.adapterStatus, JSON.stringify(v)],
      );
    }
    for (const p of DEFAULT_DATA_RIGHTS_POLICIES) {
      await tx.query(
        `INSERT INTO venue_data_rights_policies (policy_id, version, venue_id, status, policy)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [p.policyId, p.version, p.venue, p.status, JSON.stringify(p)],
      );
    }
    for (const p of [
      MOCK_BINARY_PROFILE,
      MOCK_COMBO_PROFILE,
      MOCK_ALT_BINARY_PROFILE,
      ROBINHOOD_CONFORMANCE_FIXTURE,
    ]) {
      await insertProfile(tx, p);
    }
    await insertFeeSchedule(tx, MOCK_FEE_SCHEDULE);
    await insertFeeSchedule(tx, MOCK_ALT_FEE_SCHEDULE);
    const strategies = [
      {
        id: MANUAL_STRATEGIES.PROBABILITY.strategyId,
        version: MANUAL_STRATEGIES.PROBABILITY.version,
        engine: 'PROBABILITY',
        name: 'Manual probability (user estimate)',
        description:
          'User-entered probability estimate evaluated by the deterministic EV calculator.',
      },
      {
        id: MANUAL_STRATEGIES.SCALP.strategyId,
        version: MANUAL_STRATEGIES.SCALP.version,
        engine: 'SCALP',
        name: 'Manual scalp (user exit plan)',
        description:
          'User-entered scalp thesis and exit plan evaluated by the round-trip calculator.',
      },
      {
        id: 'synodos-probability-value',
        version: VALUE_STRATEGY_VERSION,
        engine: 'PROBABILITY',
        name: 'SYNODOS probability/value (EXPERIMENTAL)',
        description:
          "Experimental zero-drift lognormal threshold model; conservative-bound edge after each venue's own fees. Not calibrated.",
      },
      {
        id: 'synodos-price-scalp',
        version: SCALP_STRATEGY_VERSION,
        engine: 'SCALP',
        name: 'SYNODOS price scalp (EXPERIMENTAL)',
        description:
          "Short-horizon momentum on a contract's own price path with a fee-checked round trip and fixed max hold.",
      },
    ];
    for (const s of strategies) {
      await tx.query(
        `INSERT INTO strategies (strategy_id, engine, name, description) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [s.id, s.engine, s.name, s.description],
      );
      await tx.query(
        `INSERT INTO strategy_versions (strategy_id, version) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [s.id, s.version],
      );
    }
  });
}

export async function insertProfile(q: Queryable, p: OrderCapabilityProfile): Promise<void> {
  await q.query(
    `INSERT INTO capability_profiles (profile_id, version, venue_id, instrument_family, usage, profile)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
    [p.profileId, p.version, p.venue, p.instrumentFamily, p.usage, JSON.stringify(p)],
  );
}

export async function insertFeeSchedule(q: Queryable, s: FeeSchedule): Promise<void> {
  await q.query(
    `INSERT INTO fee_schedules (schedule_id, version, venue_id, status, schedule) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [s.scheduleId, s.version, s.venue, s.status, JSON.stringify(s)],
  );
}

/** Latest recorded data-rights policy for a venue, or null (→ REVIEW_REQUIRED, fail closed). */
export async function loadDataRightsPolicy(
  q: Queryable,
  venue: VenueId,
): Promise<VenueDataRightsPolicy | null> {
  const { rows } = await q.query<{ policy: unknown }>(
    `SELECT policy FROM venue_data_rights_policies WHERE venue_id = $1 ORDER BY recorded_at DESC, version DESC LIMIT 1`,
    [venue],
  );
  if (!rows[0]) return null;
  const parsed = VenueDataRightsPolicy.safeParse(rows[0].policy);
  return parsed.success ? parsed.data : null; // malformed policy → treated as absent → fail closed
}
