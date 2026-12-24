'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  [k: string]: unknown;
}

/** An answer without a list is a failure; taken as a page it would be an empty list. */
function pageOf<T>(p: Page<T>): Page<T> {
  if (!Array.isArray(p?.items)) throw new ApiError(0, null);
  return p;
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
  // With the path it belongs to: the failure of one filter says nothing about the next one.
  const [failure, setFailure] = useState<{ path: string; error: ApiError } | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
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
        const { items: first, nextCursor, ...rest } = pageOf(p);
        setItems(first);
        setCursor(nextCursor);
        setMeta(rest);
        setLoadedPath(path);
        setFailure(null);
        setLoadedAt(Date.now());
      })
      .catch((e: unknown) => {
        if (g === gen.current)
          setFailure({ path, error: e instanceof ApiError ? e : new ApiError(0, null) });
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
      const p = pageOf(await api<Page<T>>(`${path}${sep}cursor=${encodeURIComponent(cursor)}`));
      if (g !== gen.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map((x) => keyRef.current(x)));
        return [...prev, ...p.items.filter((x) => !seen.has(keyRef.current(x)))];
      });
      setCursor(p.nextCursor);
      setFailure(null);
    } catch (e) {
      if (g === gen.current)
        setFailure({ path, error: e instanceof ApiError ? e : new ApiError(0, null) });
    } finally {
      if (g === gen.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, [path, cursor]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  /** false: `items` are those of an earlier path (its filters), or nothing was loaded yet. */
  const current = path !== null && loadedPath === path;
  const error = failure !== null && failure.path === path ? failure.error : null;
  return {
    items,
    meta,
    hasMore: cursor !== null,
    loading,
    error,
    loadMore,
    reload,
    loadedAt,
    current,
  };
}
