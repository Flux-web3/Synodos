import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// OWASP Password Storage Cheat Sheet: argon2id, m=19 MiB, t=2, p=1.
// algorithm 2 = Argon2id (const enum in @node-rs/argon2 typings; inlined for verbatimModuleSyntax).
const ARGON2 = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

/**
 * Bounded-concurrency queue. Each argon2id operation allocates ~19 MiB, and the auth rate limit bounds
 * request *rate*, not concurrency: a burst of simultaneous logins could otherwise exhaust a small
 * instance (the zero-cost staging host has 512 MB for the web and API processes together). Excess
 * operations wait their turn instead of running in parallel; correctness and timing equalisation are
 * unchanged.
 */
export function createLimiter(max: number) {
  let active = 0;
  let peak = 0;
  const waiting: (() => void)[] = [];
  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
      active += 1;
      peak = Math.max(peak, active);
      try {
        return await fn();
      } finally {
        active -= 1;
        waiting.shift()?.();
      }
    },
    stats: () => ({ active, peak, waiting: waiting.length }),
  };
}

/** At most this many argon2id operations run at once per process (~38 MiB of hash memory). */
export const ARGON2_MAX_CONCURRENT = 2;
export const argon2Limiter = createLimiter(ARGON2_MAX_CONCURRENT);

export function hashPassword(password: string): Promise<string> {
  return argon2Limiter.run(() => hash(password, ARGON2));
}

export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await argon2Limiter.run(() => verify(hashed, password));
  } catch {
    return false;
  }
}

/** Precomputed hash used to equalise timing when the account does not exist. */
let dummyHash: Promise<string> | null = null;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(32).toString('hex'));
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
