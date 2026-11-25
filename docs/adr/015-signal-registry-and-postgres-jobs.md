# ADR-015 — Signal Registry, venue-isolated actions and a PostgreSQL job outbox

**Status:** Proposed · **Traceability:** Notion 17 (Signal intelligence), SYN-78; amends ADR-005 · **Depends on:** PR #4

## Context
The Observe + Paper MVP needs:
- durable, versioned signals that paper positions can refer to exactly;
- per-venue action plans that never borrow another venue's prices, fees or rules;
- scheduled background work (ingest, generate, alert, exit, settle) at $0, with no external queue,
  on a long-running server or serverless.

## Decision
1. **Signal Registry in PostgreSQL** (migration 0012):
   - `signals` holds the identity plus the current state/version. A trigger (`signals_guard`) mirrors
     the domain transition table and rejects identity changes.
   - `signal_versions` is append-only, and every version carries a content hash.
   - `signal_state_events` and `signal_venue_actions` are also append-only.
   - A new version is created only on a material change.
   - Paper positions link to `(signal, version, action)` in `signal_paper_links`. The link is written
     inside the existing Transaction A, so report-before-submission is unchanged.
2. **Venue isolation is enforced in code and in the schema:**
   - `buildSignalVenueAction` throws on cross-venue inputs.
   - CHECK constraints forbid ACTIONABLE plans or actionable matches for RELATED/UNVERIFIED grades.
3. **Rights-aware publication and use-time authorization:**
   - Publication gates cover source data, data quality, kill switch and strategy; user eligibility is
     UNKNOWN, order routing NOT_PERMITTED and regulatory status NOT_ASSESSED.
   - Generation records immutable source-policy provenance (id, version and hash). At each DISPLAY,
     ALERT and PAPER_ENTRY, `currentRights.ts` re-evaluates the current policy for the exact use.
   - Missing, malformed, conflicting, expired, revoked or missing-purpose policies fail closed; the
     affected data is not ingested/computed/displayed/alerted/entered. Policy updates and use checks
     synchronize so a concurrent revocation cannot be bypassed. Historical provenance is not rewritten.
4. **Jobs:**
   - A `jobs` table claimed with `FOR UPDATE SKIP LOCKED`.
   - 60 s leases, bounded exponential backoff and a DEAD state.
   - Per-bucket dedupe keys.
   - The outbox (alert jobs) is written in the same transaction as the state change.
   - Every handler's effects are guarded by database uniqueness, so redelivery is harmless.
   - Triggered by the server timer, throttled serverless `maybeRun()`, and `/internal/pipeline`
     (CRON_SECRET).
5. **Kill switch:**
   - A `system_controls` row, changed only together with an audit event in one transaction (CLI).
   - Fail-closed: a missing row reads as engaged.

## Consequences
- No Redis, Supabase Queues or paid scheduler is needed, which fits ADR-014's $0 constraint.
- Throughput is bounded by sequential processing per tick. This is adequate for the synthetic catalogue;
  a larger universe needs batching or a dedicated worker, which ADR-005's next step already anticipates.
- Every signal number is reproducible from stored inputs and versions. Models remain EXPERIMENTAL
  until calibrated on licensed data, which is blocked on DEC-011.

## Alternatives rejected
- **External queue (Redis/BullMQ, Supabase Queues):** costs money or is in alpha, and adds a second
  source of truth.
- **Per-user signal states:** they would conflate shared research with one user's paper engagement.
- **One price level reused across venues:** this violates venue isolation and misstates costs.
