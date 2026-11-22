import { createHash } from 'node:crypto';

/** Deterministic JSON: object keys sorted recursively; arrays keep order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    // Money must never travel as a float; integers (counts, ms) are allowed.
    throw new TypeError('Non-integer number in canonical payload; use decimal strings');
  }
  return value;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function snapshotHash(snapshot: unknown): string {
  return sha256Hex(canonicalJson(snapshot));
}

export type IntegrityStatus = 'VERIFIED' | 'MISMATCH';

/**
 * Verify a stored snapshot against its recorded hashes. The hash is computed over the RAW stored
 * JSON — never over a schema-parsed copy, because parsing strips unknown keys and would hide an
 * injected field.
 */
export function verifySnapshotIntegrity(
  rawSnapshot: unknown,
  reportHash: string,
  versionHash: string,
): { status: IntegrityStatus; recomputedHash: string | null; reason: string | null } {
  let recomputed: string;
  try {
    recomputed = snapshotHash(rawSnapshot);
  } catch (err) {
    return {
      status: 'MISMATCH',
      recomputedHash: null,
      reason: `unhashable snapshot: ${(err as Error).message}`,
    };
  }
  if (reportHash !== versionHash)
    return {
      status: 'MISMATCH',
      recomputedHash: recomputed,
      reason: 'report and version hashes differ',
    };
  if (recomputed !== reportHash)
    return {
      status: 'MISMATCH',
      recomputedHash: recomputed,
      reason: 'snapshot content does not match its hash',
    };
  return { status: 'VERIFIED', recomputedHash: recomputed, reason: null };
}
