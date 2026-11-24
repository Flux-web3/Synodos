import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors';

/**
 * Opaque keyset cursors for high-volume lists (Workstream E1).
 *  - Keyset (not offset): stable under inserts/updates; no skipped or duplicated rows within one ordering.
 *  - The cursor carries the sort key of the last row returned plus a hash of the query's filters and
 *    ordering; replaying it with different filters is rejected (400), never silently mis-paged.
 *  - Opaque to clients (base64url JSON). It reveals nothing beyond the sort key of a row the caller
 *    already received, and every page is still authorized and user-scoped server-side.
 */
const Payload = z.object({
  v: z.literal(1),
  k: z
    .array(z.union([z.string(), z.number(), z.null()]))
    .min(1)
    .max(4),
  f: z.string().length(16),
});

export const filterHash = (endpoint: string, filters: Record<string, unknown>) =>
  createHash('sha256')
    .update(
      `${endpoint}|${JSON.stringify(
        Object.keys(filters)
          .sort()
          .map((k) => [k, filters[k] ?? null]),
      )}`,
    )
    .digest('hex')
    .slice(0, 16);

export function encodeCursor(key: (string | number | null)[], fHash: string): string {
  return Buffer.from(JSON.stringify({ v: 1, k: key, f: fHash })).toString('base64url');
}

export function decodeCursor(
  cursor: string | undefined,
  fHash: string,
): (string | number | null)[] | null {
  if (!cursor) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new AppError('VALIDATION_FAILED', 400, 'Invalid cursor');
  }
  const p = Payload.safeParse(parsed);
  if (!p.success) throw new AppError('VALIDATION_FAILED', 400, 'Invalid cursor');
  if (p.data.f !== fHash)
    throw new AppError(
      'VALIDATION_FAILED',
      400,
      'Cursor does not match these filters; restart from the first page',
    );
  return p.data.k;
}

export const PageQuery = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
