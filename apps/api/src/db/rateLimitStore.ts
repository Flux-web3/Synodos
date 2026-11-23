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

// clock_timestamp(), not now(): now() is the transaction START time, so a transaction that waited on
// the slot's row lock would judge expiry and compute TTLs against a stale clock under contention.
//
// Collisions: a hit from a DIFFERENT bucket on a live slot adds to the count and can only EXTEND the
// window (GREATEST). Buckets have different window lengths (auth 1 min, staging gate 15 min); without
// the extension, a long-window bucket that lands in a slot opened by a short-window bucket would lose
// its count when the short window ends, which is weaker. The owner bucket keeps a fixed window.
const UPSERT = `
  INSERT INTO rate_limit_slots AS s (slot, bucket_key, hits, window_ends_at)
  VALUES ($1, $2, 1, clock_timestamp() + make_interval(secs => $3::double precision / 1000))
  ON CONFLICT (slot) DO UPDATE SET
    bucket_key     = CASE WHEN s.window_ends_at <= clock_timestamp() THEN EXCLUDED.bucket_key ELSE s.bucket_key END,
    hits           = CASE WHEN s.window_ends_at <= clock_timestamp() THEN 1 ELSE s.hits + 1 END,
    window_ends_at = CASE
      WHEN s.window_ends_at <= clock_timestamp() THEN EXCLUDED.window_ends_at
      WHEN s.bucket_key <> EXCLUDED.bucket_key THEN GREATEST(s.window_ends_at, EXCLUDED.window_ends_at)
      ELSE s.window_ends_at END
  RETURNING hits, GREATEST(0, ceil(extract(epoch FROM (window_ends_at - clock_timestamp())) * 1000))::bigint AS ttl_ms`;

/** The bucket hash for (`scope`, `key`) and the slot its first 16 bits select. */
function bucketOf(scope: string, key: string): { bucket: Buffer; slot: number } {
  const bucket = createHash('sha256').update(`${scope}|${key}`).digest();
  return { bucket, slot: bucket.readUInt16BE(0) };
}

/**
 * Ends the live window of one bucket (operator reset). Only the slot still owned by that bucket is
 * touched, so a colliding bucket is never reset by accident. Returns whether a live window was ended.
 * Needs only the runtime role's existing UPDATE (window_ends_at) grant.
 */
export async function endBucketWindow(db: Queryable, scope: string, key: string): Promise<boolean> {
  const { bucket, slot } = bucketOf(scope, key);
  const { rowCount } = await db.query(
    `UPDATE rate_limit_slots SET window_ends_at = clock_timestamp()
      WHERE slot = $1 AND bucket_key = $2 AND window_ends_at > clock_timestamp()`,
    [slot, bucket.toString('hex')],
  );
  return (rowCount ?? 0) > 0;
}

/** Result of one counted hit: hits in the current window and milliseconds until the window ends. */
export interface BucketHit {
  current: number;
  ttlMs: number;
}

/**
 * Counts one hit against the shared bucket for (`scope`, `key`) and returns the window state. Used by the
 * @fastify/rate-limit store below and directly by limiters that are not tied to a route (the staging
 * access gate). The database clock decides expiry, so every instance sees the same window.
 */
export async function hitBucket(
  db: Queryable,
  scope: string,
  key: string,
  windowMs: number,
): Promise<BucketHit> {
  const { bucket, slot } = bucketOf(scope, key);
  const { rows } = await db.query<{ hits: number; ttl_ms: string }>(UPSERT, [
    slot,
    bucket.toString('hex'),
    windowMs,
  ]);
  return { current: rows[0]!.hits, ttlMs: Number(rows[0]!.ttl_ms) };
}

/**
 * Shared, cross-instance store for @fastify/rate-limit (v11 custom-store contract: `new Store(params)`,
 * `child(routeOptions)`, `incr(key, cb, timeWindow, max)`).
 *
 * Each (route, client key) pair hashes to a bucket. The bucket's first 16 bits pick one of 65,536 slots,
 * which is updated with a single atomic upsert using the database clock:
 *   - a new or expired slot starts a window with hits = 1;
 *   - a live slot is incremented, even if another bucket owns it (a collision shares the counter, which
 *     is stricter, never weaker); a colliding bucket can only extend the window, never shorten its own.
 * Raw client IPs never reach the database: only the SHA-256 bucket hash is stored.
 *
 * On a database error the request is rejected (the error propagates to the plugin, which answers 500). A
 * failing limiter must never become an unlimited one.
 */
export function createPgRateLimitStore(db: Queryable): FastifyRateLimitStoreCtor {
  class PgRateLimitStore implements FastifyRateLimitStore {
    private readonly prefix: string;

    constructor(options?: unknown) {
      this.prefix = routePrefix(options);
    }

    child(routeOptions: Parameters<FastifyRateLimitStore['child']>[0]): FastifyRateLimitStore {
      return new PgRateLimitStore(routeOptions);
    }

    incr(key: string, cb: IncrCallback, timeWindow: number): void {
      hitBucket(db, this.prefix, key, timeWindow)
        .then((r) => cb(null, { current: r.current, ttl: r.ttlMs }))
        .catch((err: Error) => cb(err));
    }
  }
  return PgRateLimitStore;
}
