-- 0006: TRUNCATE does not fire row-level DELETE triggers, so append-only tables also need
-- statement-level TRUNCATE guards (0001 already guards audit_events).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'venue_data_rights_policies', 'capability_profiles', 'fee_schedules', 'market_snapshots',
    'strategy_versions', 'evidence_items', 'risk_policies', 'trade_decisions', 'trade_reports',
    'trade_report_versions', 'trade_report_events', 'order_events', 'fills', 'ledger_entries',
    'trade_report_exports'
  ] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation()',
                   t || '_no_truncate', t);
  END LOOP;
END;
$$;
