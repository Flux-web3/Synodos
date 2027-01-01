'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ErrorNotice } from '@/components/ui';
import { dateTime } from '@/lib/format';
import { useOnline } from '@/lib/online';
import type { Paged } from '@/lib/usePaged';

/** Placeholder rows while a page loads (keeps layout stable on slow networks). */
export function SkeletonList({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="skeleton-list" role="status" aria-label={label} data-testid="skeleton">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row" aria-hidden="true" />
      ))}
    </div>
  );
}

/**
 * Infinite scroll with an accessible fallback: an IntersectionObserver loads the next page when the
 * sentinel nears the viewport, and the button does the same for keyboard and assistive-technology users.
 */
export function LoadMore({
  hasMore,
  loading,
  onMore,
  count,
}: {
  hasMore: boolean;
  loading: boolean;
  onMore: () => void;
  count: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const online = useOnline();
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore || !online || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && onMore(), {
      rootMargin: '400px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, onMore, online]);
  return (
    <div ref={ref} className="load-more" data-testid="load-more">
      <span className="small muted" aria-live="polite">
        {count} shown{hasMore ? '' : ' · end of list'}
      </span>
      {hasMore && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onMore}
          disabled={loading || !online}
        >
          {loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </div>
  );
}

/** A list that could not be loaded, at all or further: what is missing, why, and a way to ask again. */
export function ListFailure({
  children,
  error,
  loading,
  onRetry,
}: {
  children: ReactNode;
  error: unknown;
  loading: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="card" data-testid="load-failure">
      <p>{children}</p>
      <ErrorNotice error={error} />
      {/* aria-disabled, not disabled: the focus must not get lost while it tries again. */}
      <button
        type="button"
        className="btn btn-secondary"
        aria-disabled={loading}
        onClick={() => !loading && onRetry()}
      >
        {loading ? 'Trying again…' : 'Try again'}
      </button>
    </div>
  );
}

/**
 * A paged list in exactly one of its states: loading, not available, empty, filled, filled up to a point, or
 * filled but not refreshed. "Empty" is only said after an answer to the present request that was empty.
 */
export function PagedList<T>({
  list,
  what,
  label = 'Results',
  rows,
  empty,
  children,
}: {
  list: Paged<T>;
  /** The entries in the plural, as in "The <what> could not be loaded". */
  what: string;
  label?: string;
  rows: number;
  empty: ReactNode;
  children: (items: T[], outdated: boolean) => ReactNode;
}) {
  const region = useRef<HTMLElement>(null);
  const retried = useRef(false);
  const retry = (load: () => void) => () => {
    retried.current = true;
    load();
  };
  // After a successful retry its button is gone: whoever used the keyboard continues at the results.
  useEffect(() => {
    if (list.error || !retried.current) return;
    retried.current = false;
    if (document.activeElement === document.body) region.current?.focus();
  }, [list.error]);

  const { items, current, loading, refreshError, moreError } = list;
  const outdated = current && refreshError !== null;
  return (
    <section ref={region} tabIndex={-1} aria-label={label} aria-busy={loading}>
      {refreshError !== null && (
        <ListFailure error={refreshError} loading={loading} onRetry={retry(list.reload)}>
          {!current
            ? `The ${what} could not be loaded. This does not mean that there are none.`
            : `The ${what} could not be refreshed. ${
                items.length > 0 ? 'Those shown were loaded' : 'There were none'
              } at ${dateTime(new Date(list.loadedAt!).toISOString())}; this may have changed.`}
        </ListFailure>
      )}
      {!current
        ? refreshError === null && <SkeletonList rows={rows} label={`Loading ${what}`} />
        : items.length > 0
          ? children(items, outdated)
          : !outdated && <div role="status">{empty}</div>}
      {current &&
        items.length > 0 &&
        (moreError ? (
          <ListFailure error={moreError} loading={loading} onRetry={retry(list.loadMore)}>
            Only the first {items.length} {what} are shown. The next ones could not be loaded.
          </ListFailure>
        ) : (
          <LoadMore
            hasMore={list.hasMore}
            loading={loading}
            onMore={list.loadMore}
            count={items.length}
          />
        ))}
    </section>
  );
}

/** Debounced value for search boxes (one request per pause in typing, not per keystroke). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
