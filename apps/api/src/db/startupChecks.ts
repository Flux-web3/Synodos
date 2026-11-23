import type { Queryable } from './pool';

/**
 * Least-privilege self-check for the RUNTIME database role. Returns human-readable problems.
 * Deployed environments refuse to start if any are found; local/test only warn.
 */
export async function runtimePrivilegeProblems(db: Queryable): Promise<string[]> {
  // A role outside the runtime grant cannot even resolve schema public (migration 0009 revoked PUBLIC's
  // USAGE). Report that plainly instead of failing on the inspection query itself.
  const { rows: access } = await db.query<{ role: string; usage: boolean }>(
    `SELECT current_user AS role, has_schema_privilege(current_user, 'public', 'USAGE') AS usage`,
  );
  if (!access[0]?.usage)
    return [
      `runtime role ${access[0]?.role ?? '?'} has no access to schema public (not the synodos_app grant)`,
    ];
  const { rows } = await db.query<{
    role: string;
    superuser: boolean;
    bypassrls: boolean;
    owns_reports: boolean;
    can_delete_fills: boolean;
    can_truncate_ledger: boolean;
    can_update_versions: boolean;
    can_create: boolean;
    can_rewrite_orders: boolean;
    can_reassign_positions: boolean;
  }>(`
    SELECT current_user AS role,
           r.rolsuper AS superuser,
           r.rolbypassrls AS bypassrls,
           -- Membership counts: a role that inherits from (or can SET ROLE to) the owner can disable triggers.
           pg_has_role(current_user, c.relowner, 'MEMBER') AS owns_reports,
           has_table_privilege(current_user, 'fills', 'DELETE') AS can_delete_fills,
           has_table_privilege(current_user, 'ledger_entries', 'TRUNCATE') AS can_truncate_ledger,
           has_table_privilege(current_user, 'trade_report_versions', 'UPDATE') AS can_update_versions,
           has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
           has_column_privilege(current_user, 'orders', 'quantity', 'UPDATE') AS can_rewrite_orders,
           has_column_privilege(current_user, 'positions', 'user_id', 'UPDATE') AS can_reassign_positions
      FROM pg_roles r, pg_class c
     WHERE r.rolname = current_user AND c.oid = 'public.trade_reports'::regclass`);
  const r = rows[0];
  if (!r) return ['could not inspect runtime role privileges'];
  const problems: string[] = [];
  if (r.superuser) problems.push(`runtime role ${r.role} is a superuser`);
  if (r.bypassrls) problems.push(`runtime role ${r.role} has BYPASSRLS`);
  if (r.owns_reports)
    problems.push(
      `runtime role ${r.role} owns, or is a member of the owner of, the schema (can disable append-only triggers)`,
    );
  if (r.can_delete_fills) problems.push(`runtime role ${r.role} can DELETE fills`);
  if (r.can_truncate_ledger) problems.push(`runtime role ${r.role} can TRUNCATE ledger_entries`);
  if (r.can_update_versions)
    problems.push(`runtime role ${r.role} can UPDATE trade_report_versions`);
  if (r.can_create) problems.push(`runtime role ${r.role} can CREATE objects in schema public`);
  if (r.can_rewrite_orders) problems.push(`runtime role ${r.role} can UPDATE orders.quantity`);
  if (r.can_reassign_positions)
    problems.push(`runtime role ${r.role} can UPDATE positions.user_id`);
  return problems;
}
