'use client';

import { useCallback, useRef } from 'react';
import { newIdempotencyKey } from './format';

/**
 * Returns the request body to send for a given set of form inputs.
 *
 * The first submission for those inputs builds the body (with a fresh idempotency key and any
 * time-dependent fields such as evidence `retrievedAt`). A retry with UNCHANGED inputs resends the
 * byte-identical body, so the server replays the original result instead of rejecting a "different
 * request" with 409. Changing any input produces a new key and a new body.
 */
export function useIdempotentBody<T>() {
  const cache = useRef<{ inputs: string; body: T } | null>(null);
  return useCallback((inputs: string, build: (idempotencyKey: string) => T): T => {
    if (!cache.current || cache.current.inputs !== inputs) {
      cache.current = { inputs, body: build(newIdempotencyKey()) };
    }
    return cache.current.body;
  }, []);
}
