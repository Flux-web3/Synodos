'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ErrorNotice } from '@/components/ui';
import { useOnline } from '@/lib/online';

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
export function LoadFailure({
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

/** Debounced value for search boxes (one request per pause in typing, not per keystroke). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
