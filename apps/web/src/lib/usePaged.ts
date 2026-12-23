'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  [k: string]: unknown;
}

/**
 * Cursor (keyset) pagination: the first page loads whenever `path` changes; `loadMore` appends the next
 * page. Items are de-duplicated by key, and a response for a stale path or cursor is discarded, so fast
 * filter changes and double scroll events cannot interleave pages.
 */
export function usePaged<T>(path: string | null, key: (t: T) => string) {
  const [items, setItems] = useState<T[]>([]);
  const [meta, setMeta] = useState<Record<string, unknown>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const gen = useRef(0);
  const busy = useRef(false);
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    if (path === null) return;
    const g = ++gen.current;
    busy.current = true;
    setLoading(true);
    api<Page<T>>(path)
      .then((p) => {
        if (g !== gen.current) return;
        const { items: first, nextCursor, ...rest } = p;
        setItems(first);
        setCursor(nextCursor);
        setMeta(rest);
        setError(null);
        setLoadedAt(Date.now());
      })
      .catch((e: unknown) => {
        if (g === gen.current) setError(e instanceof ApiError ? e : new ApiError(0, null));
      })
      .finally(() => {
        if (g === gen.current) {
          busy.current = false;
          setLoading(false);
        }
      });
  }, [path, tick]);

  const loadMore = useCallback(async () => {
    if (!path || !cursor || busy.current) return;
    const g = gen.current;
    busy.current = true;
    setLoading(true);
    try {
      const sep = path.includes('?') ? '&' : '?';
      const p = await api<Page<T>>(`${path}${sep}cursor=${encodeURIComponent(cursor)}`);
      if (g !== gen.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map((x) => keyRef.current(x)));
        return [...prev, ...p.items.filter((x) => !seen.has(keyRef.current(x)))];
      });
      setCursor(p.nextCursor);
      setError(null);
    } catch (e) {
      if (g === gen.current) setError(e instanceof ApiError ? e : new ApiError(0, null));
    } finally {
      if (g === gen.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, [path, cursor]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { items, meta, hasMore: cursor !== null, loading, error, loadMore, reload, loadedAt };
}
