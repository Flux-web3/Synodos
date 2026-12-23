-- 0031: the database holds exits and entries to their order in the same way, and every order names the
-- execution model it was authorized under (ADR-007).
--
-- 0027 refused an exit bids that were already taken, but not bids below its limit price; 0028 checked that
-- for entries. Neither checked how much one order was given in total. Now, on both sides, an allocation
--   * is within the limit price of its order;
--   * is, together with the order's other allocations, at most what the order asked for;
--   * is on the same snapshot as the order's other allocations: an order is executed on one book.
-- The guards on fills of 0027 and 0028 pass this on to everything that is recorded as filled.
--
-- Existing rows are not read, checked or changed. Replace all API and worker processes together with this
-- migration: an earlier version of the application does not name the model and can authorize nothing.
--
-- Number: 0029 and 0030 are the runtime grants of two branches (docs/database.md, "Migration numbers").

CREATE OR REPLACE FUNCTION exit_bid_allocations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  asked numeric;
  given numeric;
  elsewhere bigint;
  displayed numeric;
  taken numeric;
BEGIN
  -- Allocations to one order are made one after the other, whichever snapshot they name.
  SELECT quantity INTO asked FROM orders WHERE id = NEW.order_id FOR UPDATE;
  SELECT COALESCE(SUM(quantity), 0), COUNT(*) FILTER (WHERE snapshot_id <> NEW.snapshot_id)
    INTO given, elsewhere FROM exit_bid_allocations WHERE order_id = NEW.order_id;
  IF elsewhere > 0 OR given + NEW.quantity > asked THEN
    RAISE EXCEPTION 'order % asked for % and has %: % more on snapshot % cannot be allocated',
      NEW.order_id, asked, given, NEW.quantity, NEW.snapshot_id USING ERRCODE = 'check_violation';
  END IF;

  -- The same lock as trading/sharedBook.ts: allocations on one snapshot are made one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('bids:' || NEW.snapshot_id, 0));
  SELECT SUM((l ->> 'quantity')::numeric) INTO displayed
    FROM market_snapshots s
    JOIN orders o ON o.id = NEW.order_id AND o.side = 'SELL' AND o.status = 'AUTHORIZED'
                 AND o.market_id = s.market_id AND o.outcome_id = s.outcome_id
                 AND o.limit_price <= NEW.price
   CROSS JOIN jsonb_array_elements(s.book -> 'bids') l
   WHERE s.snapshot_id = NEW.snapshot_id AND (l ->> 'price')::numeric = NEW.price;
  SELECT COALESCE(SUM(quantity), 0) INTO taken
    FROM taken_bids WHERE snapshot_id = NEW.snapshot_id AND price = NEW.price;
  IF displayed IS NULL OR taken + NEW.quantity > displayed THEN
    RAISE EXCEPTION 'bid % of snapshot % cannot be allocated: % displayed, % taken, % wanted',
      NEW.price, NEW.snapshot_id, displayed, taken, NEW.quantity USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION entry_ask_allocations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  asked numeric;
  given numeric;
  elsewhere bigint;
  displayed numeric;
  taken numeric;
BEGIN
  -- Allocations to one order are made one after the other, whichever snapshot they name.
  SELECT quantity INTO asked FROM orders WHERE id = NEW.order_id FOR UPDATE;
  SELECT COALESCE(SUM(quantity), 0), COUNT(*) FILTER (WHERE snapshot_id <> NEW.snapshot_id)
    INTO given, elsewhere FROM entry_ask_allocations WHERE order_id = NEW.order_id;
  IF elsewhere > 0 OR given + NEW.quantity > asked THEN
    RAISE EXCEPTION 'order % asked for % and has %: % more on snapshot % cannot be allocated',
      NEW.order_id, asked, given, NEW.quantity, NEW.snapshot_id USING ERRCODE = 'check_violation';
  END IF;

  -- The same lock as trading/sharedBook.ts: allocations on one snapshot are made one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('asks:' || NEW.snapshot_id, 0));
  SELECT SUM((l ->> 'quantity')::numeric) INTO displayed
    FROM market_snapshots s
    JOIN orders o ON o.id = NEW.order_id AND o.side = 'BUY' AND o.status = 'AUTHORIZED'
                 AND o.market_id = s.market_id AND o.outcome_id = s.outcome_id
                 AND o.limit_price >= NEW.price
   CROSS JOIN jsonb_array_elements(s.book -> 'asks') l
   WHERE s.snapshot_id = NEW.snapshot_id AND (l ->> 'price')::numeric = NEW.price;
  SELECT COALESCE(SUM(quantity), 0) INTO taken
    FROM taken_asks WHERE snapshot_id = NEW.snapshot_id AND price = NEW.price;
  IF displayed IS NULL OR taken + NEW.quantity > displayed THEN
    RAISE EXCEPTION 'ask % of snapshot % cannot be allocated: % displayed, % taken, % wanted',
      NEW.price, NEW.snapshot_id, displayed, taken, NEW.quantity USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- The execution model an order was authorized under. Its allocation follows the rules of that model, so
-- nothing else may execute it. NULL only on orders from before this migration: they are not rewritten, and
-- their fills name their model themselves.
ALTER TABLE orders ADD COLUMN fill_model_version text;

CREATE FUNCTION orders_fill_model_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.fill_model_version, '') = '' THEN
      RAISE EXCEPTION 'order % does not name its execution model', NEW.id USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.fill_model_version IS DISTINCT FROM OLD.fill_model_version THEN
    RAISE EXCEPTION 'the execution model of an order is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER orders_fill_model_guard BEFORE INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_fill_model_guard();

CREATE FUNCTION fills_model_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  authorized text;
BEGIN
  SELECT fill_model_version INTO authorized FROM orders WHERE id = NEW.order_id;
  IF authorized <> NEW.fill_model_version THEN
    RAISE EXCEPTION 'order % was authorized under %, not %', NEW.order_id, authorized, NEW.fill_model_version
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fills_model_guard BEFORE INSERT ON fills
  FOR EACH ROW EXECUTE FUNCTION fills_model_guard();
