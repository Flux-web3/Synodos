-- 0004: strategies, research/evidence records and per-user versioned risk policies.

CREATE TABLE strategies (
  strategy_id text PRIMARY KEY,
  engine      text NOT NULL CHECK (engine IN ('PROBABILITY', 'SCALP')),
  name        text NOT NULL,
  description text NOT NULL
);

CREATE TABLE strategy_versions (
  strategy_id text NOT NULL REFERENCES strategies (strategy_id),
  version     text NOT NULL,
  parameters  jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (strategy_id, version)
);
CREATE TRIGGER strategy_versions_append_only BEFORE UPDATE OR DELETE ON strategy_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Research runs: placeholder for the research orchestrator (SYN-18). No LLM provider is wired yet.
CREATE TABLE research_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  market_id    text NOT NULL REFERENCES markets (market_id),
  status       text NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED')),
  provider     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

-- Evidence items. In Sprint 0 every item is user-supplied and unverified; provenance says so.
CREATE TABLE evidence_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  research_run_id uuid REFERENCES research_runs (id),
  market_id       text NOT NULL REFERENCES markets (market_id),
  title           text NOT NULL,
  url             text,
  publisher       text,
  published_at    timestamptz,
  retrieved_at    timestamptz NOT NULL,
  stance          text NOT NULL CHECK (stance IN ('SUPPORTS', 'CONTRADICTS', 'CONTEXT')),
  note            text NOT NULL DEFAULT '',
  provenance      text NOT NULL CHECK (provenance IN ('USER_SUPPLIED_UNVERIFIED', 'RESEARCH_PROVIDER')),
  content_hash    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX evidence_items_user_market_idx ON evidence_items (user_id, market_id);
CREATE TRIGGER evidence_items_append_only BEFORE UPDATE OR DELETE ON evidence_items
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Risk policies are versioned per user; a settings change inserts a new version.
CREATE TABLE risk_policies (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  version    integer NOT NULL CHECK (version > 0),
  policy     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, version)
);
CREATE TRIGGER risk_policies_append_only BEFORE UPDATE OR DELETE ON risk_policies
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
