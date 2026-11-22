-- 0005: paper portfolios, decision log, Trade Decision Reports, orders, fills, positions, ledger.
-- Invariants enforced here, independent of application code:
--   * mode is PAPER everywhere (ADR-010);
--   * an order cannot exist without a Trade Decision Report (orders.report_id NOT NULL);
--   * report versions/events, decisions, order events, fills and ledger entries are append-only;
--   * a report's identity and frozen snapshot hash can never change.

CREATE TABLE portfolios (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  mode          text NOT NULL DEFAULT 'PAPER' CHECK (mode = 'PAPER'),
  base_currency text NOT NULL DEFAULT 'USD',
  starting_cash numeric(24, 10) NOT NULL CHECK (starting_cash >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, mode)
);

-- Decision log: every evaluated candidate, including rejections (Notion 13 §1).
CREATE TABLE trade_decisions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  portfolio_id        uuid NOT NULL REFERENCES portfolios (id),
  purpose             text NOT NULL CHECK (purpose IN ('ENTRY', 'EXIT')),
  engine              text NOT NULL CHECK (engine IN ('PROBABILITY', 'SCALP')),
  trade_type          text NOT NULL,
  market_id           text NOT NULL REFERENCES markets (market_id),
  outcome_id          text NOT NULL,
  decision            text NOT NULL CHECK (decision IN ('ALLOW', 'REJECT')),
  reason_codes        text[] NOT NULL DEFAULT '{}',
  risk_policy_id      text NOT NULL,
  risk_policy_version integer NOT NULL,
  evaluation          jsonb NOT NULL,
  request             jsonb NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trade_decisions_user_idx ON trade_decisions (user_id, created_at DESC);
CREATE TRIGGER trade_decisions_append_only BEFORE UPDATE OR DELETE ON trade_decisions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE trade_reports (
  id              uuid PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  portfolio_id    uuid NOT NULL REFERENCES portfolios (id),
  decision_id     uuid NOT NULL UNIQUE REFERENCES trade_decisions (id),
  mode            text NOT NULL CHECK (mode = 'PAPER'),
  engine          text NOT NULL CHECK (engine IN ('PROBABILITY', 'SCALP')),
  trade_type      text NOT NULL,
  market_id       text NOT NULL REFERENCES markets (market_id),
  outcome_id      text NOT NULL,
  status          text NOT NULL CHECK (status IN (
                    'PENDING_EXECUTION', 'OPEN', 'CLOSING', 'CLOSED', 'SETTLED',
                    'UNFILLED', 'CANCELLED', 'FAILED', 'RECONCILIATION_REQUIRED')),
  current_version integer NOT NULL DEFAULT 1,
  snapshot_hash   text NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  narrative_status text NOT NULL DEFAULT 'NOT_REQUESTED'
                    CHECK (narrative_status IN ('NOT_REQUESTED', 'PENDING', 'COMPLETED', 'FAILED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);
CREATE INDEX trade_reports_user_idx ON trade_reports (user_id, created_at DESC);
CREATE INDEX trade_reports_user_status_idx ON trade_reports (user_id, status);

CREATE FUNCTION trade_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'trade_reports rows cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.portfolio_id <> OLD.portfolio_id
     OR NEW.decision_id <> OLD.decision_id OR NEW.mode <> OLD.mode OR NEW.engine <> OLD.engine
     OR NEW.trade_type <> OLD.trade_type OR NEW.market_id <> OLD.market_id
     OR NEW.outcome_id <> OLD.outcome_id OR NEW.snapshot_hash <> OLD.snapshot_hash
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'trade report identity and frozen snapshot are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status IN ('CLOSED', 'SETTLED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'finalised trade report status cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER trade_reports_guard BEFORE UPDATE OR DELETE ON trade_reports
  FOR EACH ROW EXECUTE FUNCTION trade_reports_guard();

CREATE TABLE trade_report_versions (
  report_id      uuid NOT NULL REFERENCES trade_reports (id),
  version        integer NOT NULL CHECK (version > 0),
  schema_version text NOT NULL,
  snapshot       jsonb NOT NULL,
  snapshot_hash  text NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, version)
);
CREATE TRIGGER trade_report_versions_append_only BEFORE UPDATE OR DELETE ON trade_report_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE trade_report_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id   uuid NOT NULL REFERENCES trade_reports (id),
  sequence    integer NOT NULL CHECK (sequence > 0),
  event_type  text NOT NULL CHECK (event_type IN (
                'TradeReportCreated', 'TradeReportEntrySnapshotFrozen', 'TradeReportOrderUpdated',
                'TradeReportFirstFill', 'TradeReportPartialFill', 'TradeReportUnfilled',
                'TradeReportRiskEvent', 'TradeReportThesisUpdated', 'TradeReportExitRequested',
                'TradeReportPartialExit', 'TradeReportClosed', 'TradeReportSettled',
                'TradeReportReconciliationRequired', 'TradeReportReconciled', 'TradeReportExported')),
  phase       text NOT NULL CHECK (phase IN ('PRE_TRADE', 'EXECUTION', 'POST_TRADE')),
  payload     jsonb NOT NULL,
  actor       text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, sequence)
);
CREATE TRIGGER trade_report_events_append_only BEFORE UPDATE OR DELETE ON trade_report_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE orders (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                 uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  portfolio_id            uuid NOT NULL REFERENCES portfolios (id),
  -- The core invariant: no report, no order.
  report_id               uuid NOT NULL REFERENCES trade_reports (id),
  decision_id             uuid NOT NULL REFERENCES trade_decisions (id),
  idempotency_key         uuid NOT NULL,
  mode                    text NOT NULL CHECK (mode = 'PAPER'),
  purpose                 text NOT NULL CHECK (purpose IN ('ENTRY', 'EXIT')),
  market_id               text NOT NULL REFERENCES markets (market_id),
  outcome_id              text NOT NULL,
  side                    text NOT NULL CHECK (side IN ('BUY', 'SELL')),
  order_type              text NOT NULL CHECK (order_type IN ('LIMIT')),
  time_in_force           text NOT NULL CHECK (time_in_force IN ('IOC', 'FOK')),
  limit_price             numeric(24, 10) NOT NULL CHECK (limit_price > 0),
  quantity                numeric(24, 10) NOT NULL CHECK (quantity > 0),
  filled_quantity         numeric(24, 10) NOT NULL DEFAULT 0 CHECK (filled_quantity >= 0),
  average_fill_price      numeric(24, 10),
  status                  text NOT NULL,
  cancel_reason           text,
  -- Risk reservation: expected cost held against cash/exposure while the order is AUTHORIZED.
  reserved_amount         numeric(24, 10) NOT NULL DEFAULT 0 CHECK (reserved_amount >= 0),
  capability_profile_id   text NOT NULL,
  capability_version      text NOT NULL,
  fee_schedule_id         text NOT NULL,
  fee_schedule_version    text NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key),
  CHECK (filled_quantity <= quantity)
);
CREATE INDEX orders_report_idx ON orders (report_id);
CREATE INDEX orders_open_reservations_idx ON orders (portfolio_id) WHERE status IN ('AUTHORIZED', 'SUBMITTING', 'UNKNOWN');

CREATE TABLE order_events (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id       uuid NOT NULL REFERENCES orders (id),
  from_status    text,
  to_status      text NOT NULL,
  reason         text,
  actor          text NOT NULL,
  correlation_id text,
  occurred_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events (order_id, id);
CREATE TRIGGER order_events_append_only BEFORE UPDATE OR DELETE ON order_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE fills (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           uuid NOT NULL REFERENCES orders (id),
  report_id          uuid NOT NULL REFERENCES trade_reports (id),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  sequence           integer NOT NULL CHECK (sequence > 0),
  side               text NOT NULL CHECK (side IN ('BUY', 'SELL')),
  price              numeric(24, 10) NOT NULL CHECK (price > 0),
  quantity           numeric(24, 10) NOT NULL CHECK (quantity > 0),
  liquidity          text NOT NULL CHECK (liquidity IN ('TAKER', 'MAKER')),
  fees               jsonb NOT NULL,
  fee_total          numeric(24, 10) NOT NULL CHECK (fee_total >= 0),
  simulated          boolean NOT NULL CHECK (simulated = true),
  fill_model_version text NOT NULL,
  book_snapshot_id   text NOT NULL REFERENCES market_snapshots (snapshot_id),
  occurred_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, sequence)
);
CREATE INDEX fills_report_idx ON fills (report_id, occurred_at);
CREATE TRIGGER fills_append_only BEFORE UPDATE OR DELETE ON fills
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- One position per trade lifecycle (report). Current state is a projection of fills.
CREATE TABLE positions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  portfolio_id uuid NOT NULL REFERENCES portfolios (id),
  report_id    uuid NOT NULL UNIQUE REFERENCES trade_reports (id),
  market_id    text NOT NULL REFERENCES markets (market_id),
  outcome_id   text NOT NULL,
  quantity     numeric(24, 10) NOT NULL CHECK (quantity >= 0),
  cost_basis   numeric(24, 10) NOT NULL CHECK (cost_basis >= 0),
  realized_pnl numeric(24, 10) NOT NULL DEFAULT 0,
  fees_paid    numeric(24, 10) NOT NULL DEFAULT 0 CHECK (fees_paid >= 0),
  status       text NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
  opened_at    timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'CLOSED') = (quantity = 0))
);
CREATE INDEX positions_user_market_idx ON positions (user_id, market_id) WHERE status = 'OPEN';

-- Append-only cash ledger. Balances are projections (SUM), never stored mutable values.
CREATE TABLE ledger_entries (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  portfolio_id uuid NOT NULL REFERENCES portfolios (id),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  entry_type   text NOT NULL CHECK (entry_type IN ('SIMULATED_DEPOSIT', 'TRADE_BUY', 'TRADE_SELL', 'FEE', 'SETTLEMENT', 'ADJUSTMENT')),
  fee_type     text,
  amount       numeric(24, 10) NOT NULL,
  realized_pnl numeric(24, 10) NOT NULL DEFAULT 0,
  currency     text NOT NULL,
  order_id     uuid REFERENCES orders (id),
  fill_id      uuid REFERENCES fills (id),
  report_id    uuid REFERENCES trade_reports (id),
  memo         text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((entry_type = 'FEE') = (fee_type IS NOT NULL))
);
CREATE INDEX ledger_entries_portfolio_idx ON ledger_entries (portfolio_id, created_at);
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE trade_report_exports (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  report_id  uuid REFERENCES trade_reports (id),
  format     text NOT NULL CHECK (format IN ('JSON', 'CSV', 'PDF')),
  scope      text NOT NULL CHECK (scope IN ('REPORT', 'HISTORY')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trade_report_exports_append_only BEFORE UPDATE OR DELETE ON trade_report_exports
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
