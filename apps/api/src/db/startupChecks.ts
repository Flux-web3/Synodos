import type { Db } from './pool';

/**
 * Least-privilege self-check for the RUNTIME database role. Returns human-readable problems.
 * Deployed environments refuse to start if any are found; local/test only warn.
 */
export async function runtimePrivilegeProblems(db: Db): Promise<string[]> {
  const { rows } = await db.query<{
    role: string;
    superuser: boolean;
    bypassrls: boolean;
    owns_reports: boolean;
    can_delete_fills: boolean;
    can_truncate_ledger: boolean;
    can_update_versions: boolean;
    can_create: boolean;
  }>(`
    SELECT current_user AS role,
           r.rolsuper AS superuser,
           r.rolbypassrls AS bypassrls,
           pg_get_userbyid(c.relowner) = current_user AS owns_reports,
           has_table_privilege(current_user, 'fills', 'DELETE') AS can_delete_fills,
           has_table_privilege(current_user, 'ledger_entries', 'TRUNCATE') AS can_truncate_ledger,
           has_table_privilege(current_user, 'trade_report_versions', 'UPDATE') AS can_update_versions,
           has_schema_privilege(current_user, 'public', 'CREATE') AS can_create
      FROM pg_roles r, pg_class c
     WHERE r.rolname = current_user AND c.oid = 'public.trade_reports'::regclass`);
  const r = rows[0];
  if (!r) return ['could not inspect runtime role privileges'];
  const problems: string[] = [];
  if (r.superuser) problems.push(`runtime role ${r.role} is a superuser`);
  if (r.bypassrls) problems.push(`runtime role ${r.role} has BYPASSRLS`);
  if (r.owns_reports)
    problems.push(`runtime role ${r.role} owns the schema (can disable append-only triggers)`);
  if (r.can_delete_fills) problems.push(`runtime role ${r.role} can DELETE fills`);
  if (r.can_truncate_ledger) problems.push(`runtime role ${r.role} can TRUNCATE ledger_entries`);
  if (r.can_update_versions)
    problems.push(`runtime role ${r.role} can UPDATE trade_report_versions`);
  if (r.can_create) problems.push(`runtime role ${r.role} can CREATE objects in schema public`);
  return problems;
}
