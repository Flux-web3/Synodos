import { createHash } from 'node:crypto';
import type { FastifyRateLimitStore, FastifyRateLimitStoreCtor } from '@fastify/rate-limit';
import type { Queryable } from './pool';

/** Number of counter slots (migration 0011). Fixed so the table is bounded. */
export const RATE_LIMIT_SLOTS = 65_536;

type IncrCallback = (err: Error | null, res?: { current: number; ttl: number }) => void;
type RouteInfo = { method?: string | string[]; url?: string };

/** Route identity for bucket separation (the plugin passes merged params whose routeInfo is the route). */
function routePrefix(options: unknown): string {
  const o = (options ?? {}) as { routeInfo?: RouteInfo } & RouteInfo;
  const r = o.routeInfo ?? o;
  const method = Array.isArray(r.method) ? r.method.join(',') : (r.method ?? '*');
  return `${method} ${r.url ?? '*'}`;
}

/**
 * Shared, cross-instance store for @fastify/rate-limit (v11 custom-store contract: `new Store(params)`,
 * `child(routeOptions)`, `incr(key, cb, timeWindow, max)`).
 *
 * Each (route, client key) pair hashes to a bucket. The bucket's first 16 bits pick one of 65,536 slots,
 * which is updated with a single atomic upsert using the database clock:
 *   - a new or expired slot starts a window with hits = 1;
 *   - a live slot is incremented, even if another bucket owns it (a collision shares the counter, which
 *     is stricter, never weaker).
 * Raw client IPs never reach the database: only the SHA-256 bucket hash is stored.
 *
 * On a database error the request is rejected (the error propagates to the plugin, which answers 500). A
 * failing limiter must never become an unlimited one.
 */
export function createPgRateLimitStore(db: Queryable): FastifyRateLimitStoreCtor {
  // clock_timestamp(), not now(): now() is the transaction START time, so a transaction that waited on
  // the slot's row lock would judge expiry and compute TTLs against a stale clock under contention.
  const UPSERT = `
    INSERT INTO rate_limit_slots AS s (slot, bucket_key, hits, window_ends_at)
    VALUES ($1, $2, 1, clock_timestamp() + make_interval(secs => $3::double precision / 1000))
    ON CONFLICT (slot) DO UPDATE SET
      bucket_key     = CASE WHEN s.window_ends_at <= clock_timestamp() THEN EXCLUDED.bucket_key ELSE s.bucket_key END,
      hits           = CASE WHEN s.window_ends_at <= clock_timestamp() THEN 1 ELSE s.hits + 1 END,
      window_ends_at = CASE WHEN s.window_ends_at <= clock_timestamp() THEN EXCLUDED.window_ends_at ELSE s.window_ends_at END
    RETURNING hits, GREATEST(0, ceil(extract(epoch FROM (window_ends_at - clock_timestamp())) * 1000))::bigint AS ttl_ms`;

  class PgRateLimitStore implements FastifyRateLimitStore {
    private readonly prefix: string;

    constructor(options?: unknown) {
      this.prefix = routePrefix(options);
    }

    child(routeOptions: Parameters<FastifyRateLimitStore['child']>[0]): FastifyRateLimitStore {
      return new PgRateLimitStore(routeOptions);
    }

    incr(key: string, cb: IncrCallback, timeWindow: number): void {
      const bucket = createHash('sha256').update(`${this.prefix}|${key}`).digest();
      const slot = bucket.readUInt16BE(0);
      db.query<{ hits: number; ttl_ms: string }>(UPSERT, [slot, bucket.toString('hex'), timeWindow])
        .then(({ rows }) => cb(null, { current: rows[0]!.hits, ttl: Number(rows[0]!.ttl_ms) }))
        .catch((err: Error) => cb(err));
    }
  }
  return PgRateLimitStore;
}
