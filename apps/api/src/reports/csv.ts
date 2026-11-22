import { isDecimalString } from '@synodos/domain';

/**
 * CSV cell encoding with formula-injection protection: text beginning with = + - @ TAB CR is prefixed
 * with an apostrophe so spreadsheets do not execute it. Valid decimals (including negatives) are kept.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !isDecimalString(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s) || s.startsWith("'")) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return (
    [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n') +
    '\r\n'
  );
}
