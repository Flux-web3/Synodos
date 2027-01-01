'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, unreadable } from './api';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  [k: string]: unknown;
}

/** An answer without a list is a failure; taken as a page it would be an empty list. */
function pageOf<T>(p: Page<T>): Page<T> {
  if (!Array.isArray(p?.items)) throw unreadable();
  return p;
}

interface Failure {
  path: string;
  error: ApiError;
}

/** Every key once, the first one wins: an entry that moved between two requests can be in both answers. */
function unique<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((x) => !seen.has(key(x)) && seen.add(key(x)));
}

const errorOf = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, null));

/**
 * Cursor (keyset) pagination: the first page loads whenever `path` changes; `loadMore` appends the next
 * page. Items are de-duplicated by key, and a response for a stale path or cursor is discarded, so fast
 * filter changes and double scroll events cannot interleave pages.
 *
 * What happens to items that are shown already:
 * - another path (filter): they are no answer to it. `current` is false from the first moment on.
 * - `reload` of the same path: they stay until the answer is there and are then replaced; the list starts at
 *   its first page again. If it fails they stay, and `refreshError` says that they may be out of date.
 * - `loadMore` that fails: they stay, and `moreError` says that the rest is missing. The next page neither
 *   sets nor removes `refreshError`: it says nothing about the pages before it.
 * `meta` is that of the last answer, whatever its path.
 */
export function usePaged<T>(path: string | null, key: (t: T) => string) {
  const [items, setItems] = useState<T[]>([]);
  const [meta, setMeta] = useState<Record<string, unknown>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  // With the path it belongs to: the failure of one filter says nothing about the next one.
  const [firstFailure, setFirstFailure] = useState<Failure | null>(null);
  const [moreFailure, setMoreFailure] = useState<Failure | null>(null);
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
        setItems(unique(first, keyRef.current));
        setCursor(nextCursor);
        setMeta(rest);
        setLoadedPath(path);
        setFirstFailure(null);
        setMoreFailure(null);
        setLoadedAt(Date.now());
      })
      .catch((e: unknown) => {
        if (g !== gen.current) return;
        const error = errorOf(e);
        // The same failure again (a poll while the service is down) is no news: do not announce it anew.
        setFirstFailure((f) =>
          f?.path === path && f.error.status === error.status && f.error.message === error.message
            ? f
            : { path, error },
        );
      })
      .finally(() => {
        if (g === gen.current) {
          busy.current = false;
          setLoading(false);
        }
      });
  }, [path, tick]);

  const loadMore = useCallback(async () => {
    // After a filter that failed, the cursor is still that of the filter before.
    if (!path || loadedPath !== path || !cursor || busy.current) return;
    const g = gen.current;
    busy.current = true;
    setLoading(true);
    try {
      const sep = path.includes('?') ? '&' : '?';
      const p = pageOf(await api<Page<T>>(`${path}${sep}cursor=${encodeURIComponent(cursor)}`));
      if (g !== gen.current) return;
      setItems((prev) => unique([...prev, ...p.items], keyRef.current));
      setCursor(p.nextCursor);
      setMoreFailure(null);
    } catch (e) {
      if (g === gen.current) setMoreFailure({ path, error: errorOf(e) });
    } finally {
      if (g === gen.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, [path, loadedPath, cursor]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  /** false: `items` are those of an earlier path (its filters), or nothing was loaded yet. */
  const current = path !== null && loadedPath === path;
  const of = (f: Failure | null) => (f !== null && f.path === path ? f.error : null);
  const refreshError = of(firstFailure);
  const moreError = of(moreFailure);
  return {
    items,
    meta,
    hasMore: cursor !== null,
    loading,
    /** Any failure, for a page that does not tell them apart. */
    error: refreshError ?? moreError,
    /** The first page of this path failed: nothing is known (`current` is false), or it was not refreshed. */
    refreshError,
    /** A further page of this path failed. */
    moreError,
    loadMore,
    reload,
    loadedAt,
    current,
  };
}

export type Paged<T> = ReturnType<typeof usePaged<T>>;
