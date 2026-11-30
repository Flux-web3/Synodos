import { createHash } from 'node:crypto';

/** Deterministic RFC 4122-shaped (version 5 style) UUID from a string: stable idempotency keys. */
export function deterministicUuid(input: string): string {
  const h = createHash('sha256').update(input).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
