-- 0003: venues (platforms), versioned capability / fee / data-rights records, markets and snapshots.

CREATE TABLE venues (
  venue_id           text PRIMARY KEY,
  display_name       text NOT NULL,
  role               text NOT NULL CHECK (role IN ('TRADING_VENUE_CANDIDATE', 'RESEARCH_MONITORING_ONLY', 'DEVELOPMENT_MOCK')),
  adapter_status     text NOT NULL CHECK (adapter_status IN ('NOT_IMPLEMENTED', 'MOCK')),
  -- ADR-010: no venue is execution-eligible in this release.
  execution_eligible boolean NOT NULL DEFAULT false CHECK (execution_eligible = false),
  registry           jsonb NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE venue_data_rights_policies (
  policy_id   text NOT NULL,
  version     text NOT NULL,
  venue_id    text NOT NULL REFERENCES venues (venue_id),
  status      text NOT NULL CHECK (status IN ('GRANTED', 'WRITTEN_AGREEMENT_REQUIRED', 'BLOCKED_BY_TERMS', 'UNKNOWN')),
  policy      jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_id, version)
);
CREATE TRIGGER venue_data_rights_policies_append_only BEFORE UPDATE OR DELETE ON venue_data_rights_policies
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE capability_profiles (
  profile_id        text NOT NULL,
  version           text NOT NULL,
  venue_id          text NOT NULL REFERENCES venues (venue_id),
  instrument_family text NOT NULL,
  usage             text NOT NULL CHECK (usage IN ('PAPER_SIMULATION', 'CONFORMANCE_FIXTURE_ONLY')),
  profile           jsonb NOT NULL,
  recorded_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, version)
);
CREATE TRIGGER capability_profiles_append_only BEFORE UPDATE OR DELETE ON capability_profiles
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE fee_schedules (
  schedule_id text NOT NULL,
  version     text NOT NULL,
  venue_id    text NOT NULL REFERENCES venues (venue_id),
  status      text NOT NULL CHECK (status IN ('KNOWN', 'UNKNOWN')),
  schedule    jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id, version)
);
CREATE TRIGGER fee_schedules_append_only BEFORE UPDATE OR DELETE ON fee_schedules
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Curated market metadata only; high-frequency books are not stored here (Supabase workload fit §6).
CREATE TABLE markets (
  market_id         text PRIMARY KEY,
  venue_id          text NOT NULL REFERENCES venues (venue_id),
  venue_market_id   text NOT NULL,
  event_id          text NOT NULL,
  question          text NOT NULL,
  category          text NOT NULL,
  instrument_family text NOT NULL,
  status            text NOT NULL CHECK (status IN ('OPEN', 'HALTED', 'CLOSED', 'RESOLVED', 'VOIDED')),
  close_time        timestamptz NOT NULL,
  data_class        text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API')),
  rules_hash        text NOT NULL,
  canonical         jsonb NOT NULL,
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  last_updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, venue_market_id)
);

-- Decision-time book snapshots referenced by reports. Immutable.
CREATE TABLE market_snapshots (
  snapshot_id      text PRIMARY KEY,
  market_id        text NOT NULL REFERENCES markets (market_id),
  outcome_id       text NOT NULL,
  data_class       text NOT NULL CHECK (data_class IN ('SYNTHETIC', 'VENUE_API')),
  source_timestamp timestamptz NOT NULL,
  received_at      timestamptz NOT NULL,
  book             jsonb NOT NULL,
  recorded_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX market_snapshots_market_idx ON market_snapshots (market_id, received_at DESC);
CREATE TRIGGER market_snapshots_append_only BEFORE UPDATE OR DELETE ON market_snapshots
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
