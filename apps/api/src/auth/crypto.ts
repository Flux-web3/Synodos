import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors';

// OWASP Password Storage Cheat Sheet: argon2id, m=19 MiB, t=2, p=1.
// algorithm 2 = Argon2id (const enum in @node-rs/argon2 typings; inlined for verbatimModuleSyntax).
const ARGON2 = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

/** Thrown when a limiter's wait queue is full; callers map it to a controlled 503, never to a bypass. */
export class LimiterOverloadedError extends Error {
  constructor() {
    super('concurrency limiter queue is full');
    this.name = 'LimiterOverloadedError';
  }
}

export interface LimiterOptions {
  /** Maximum callers allowed to WAIT (beyond the running ones). Excess callers fail immediately. */
  maxQueued: number;
  /** Test hook: called synchronously at the end of every release (lets tests schedule adversarially). */
  onRelease?: () => void;
}

/**
 * Bounded-concurrency limiter with a bounded FIFO queue.
 *
 * Each argon2id operation allocates ~19 MiB, and the auth rate limit bounds request *rate*, not
 * concurrency: a burst of simultaneous logins could otherwise exhaust a small instance (the zero-cost
 * staging host has 512 MB for the web and API processes together).
 *
 * Semantics (proved by test/limiter.test.ts):
 * - At most `max` operations run at once, under any scheduling.
 * - A released permit is handed directly to the oldest waiter. `active` is not decremented in that case,
 *   so no unrelated caller can take the permit during the handoff.
 * - New callers queue while anyone is waiting (FIFO; no barging).
 * - At most `maxQueued` callers wait. Beyond that, `run` rejects at once with LimiterOverloadedError,
 *   so an attacker cannot grow an unbounded in-memory queue.
 * - A failing operation releases its permit like a successful one.
 */
export function createLimiter(max: number, options: LimiterOptions) {
  if (!Number.isInteger(max) || max < 1) throw new Error('limiter max must be a positive integer');
  let active = 0;
  let peak = 0;
  const waiting: (() => void)[] = [];

  /** Synchronous admission decision; resolves once the caller OWNS a permit. */
  function acquire(): Promise<void> | null {
    if (active < max && waiting.length === 0) {
      active += 1;
      peak = Math.max(peak, active);
      return null;
    }
    if (waiting.length >= options.maxQueued) throw new LimiterOverloadedError();
    // The permit is transferred by release(); `active` already counts it, so nothing is incremented here.
    return new Promise<void>((resolve) => waiting.push(resolve));
  }

  function release(): void {
    const next = waiting.shift();
    if (next)
      next(); // ownership passes directly to the waiter; `active` is unchanged
    else active -= 1;
    options.onRelease?.();
  }

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      const pending = acquire(); // runs synchronously when run() is called
      if (pending) await pending;
      try {
        return await fn();
      } finally {
        release();
      }
    },
    stats: () => ({ active, peak, waiting: waiting.length }),
  };
}

/** At most this many argon2id operations run at once per process (~38 MiB of hash memory). */
export const ARGON2_MAX_CONCURRENT = 2;
/**
 * At most this many argon2id operations wait. On the 0.1-CPU staging host one operation can take
 * seconds, so a longer queue would only turn into client timeouts while holding memory.
 */
export const ARGON2_MAX_QUEUED = 16;
export const argon2Limiter = createLimiter(ARGON2_MAX_CONCURRENT, {
  maxQueued: ARGON2_MAX_QUEUED,
});

function overloaded(): AppError {
  return new AppError(
    'SERVICE_BUSY',
    503,
    'Too many sign-in requests are being processed. Try again shortly.',
  );
}

export async function hashPassword(password: string): Promise<string> {
  try {
    return await argon2Limiter.run(() => hash(password, ARGON2));
  } catch (err) {
    if (err instanceof LimiterOverloadedError) throw overloaded();
    throw err;
  }
}

/**
 * False only for a genuine verification failure (wrong password, malformed hash). Overload is NOT
 * reported as "wrong password": it becomes a 503, so the caller can tell the user to retry.
 */
export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await argon2Limiter.run(async () => {
      try {
        return await verify(hashed, password);
      } catch {
        return false;
      }
    });
  } catch (err) {
    if (err instanceof LimiterOverloadedError) throw overloaded();
    throw err;
  }
}

/** Precomputed hash used to equalise timing when the account does not exist. */
let dummyHash: Promise<string> | null = null;
export function getDummyHash(): Promise<string> {
  // A failed attempt (e.g. overload) must not poison the cache for the life of the process.
  dummyHash ??= hashPassword(randomBytes(32).toString('hex')).catch((err: unknown) => {
    dummyHash = null;
    throw err;
  });
  return dummyHash;
}

/** 256-bit random token, base64url. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
