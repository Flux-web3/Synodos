import { describe, expect, it } from 'vitest';
import {
  ARGON2_MAX_CONCURRENT,
  ARGON2_MAX_QUEUED,
  argon2Limiter,
  createLimiter,
  hashPassword,
  LimiterOverloadedError,
  verifyPassword,
} from '../src/auth/crypto';
import { AppError } from '../src/errors';

/** A promise whose settlement the test controls. */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Independent observation of concurrency, measured inside the operations themselves. */
function probe() {
  let inFlight = 0;
  let peak = 0;
  return {
    get peak() {
      return peak;
    },
    wrap<T>(body: () => Promise<T>): () => Promise<T> {
      return async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        try {
          return await body();
        } finally {
          inFlight -= 1;
        }
      };
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('concurrency limiter (argon2id guard)', () => {
  it('hands a released permit to the queued waiter atomically: an entrant scheduled inside the handoff cannot run', async () => {
    let adversary: (() => void) | null = null;
    const limiter = createLimiter(1, {
      maxQueued: 10,
      // Runs synchronously at the end of release(), BEFORE the woken waiter resumes: exactly the window
      // in which a decrement-then-wake limiter would let an unrelated caller take the permit.
      onRelease: () => {
        const go = adversary;
        adversary = null;
        go?.();
      },
    });
    const p = probe();
    const order: string[] = [];
    const a = deferred();
    const b = deferred();

    const runA = limiter.run(p.wrap(async () => (order.push('A'), a.promise)));
    const runB = limiter.run(p.wrap(async () => (order.push('B'), b.promise)));
    let runC: Promise<unknown> | undefined;
    adversary = () => {
      runC = limiter.run(p.wrap(async () => order.push('C')));
    };

    expect(limiter.stats()).toMatchObject({ active: 1, waiting: 1 });
    a.resolve(); // A finishes → release() → adversary enters C in the handoff window
    await runA;
    await flush();
    expect(runC).toBeDefined();
    // C must be queued behind B, not running alongside it.
    expect(limiter.stats()).toMatchObject({ active: 1, waiting: 1 });
    expect(order).toEqual(['A', 'B']);
    b.resolve();
    await Promise.all([runB, runC]);
    expect(order).toEqual(['A', 'B', 'C']);
    expect(p.peak).toBe(1);
    expect(limiter.stats()).toEqual({ active: 0, peak: 1, waiting: 0 });
  });

  it('a burst larger than the limit never exceeds it, completes in FIFO order of admission, and drains to zero', async () => {
    const limiter = createLimiter(2, { maxQueued: 50 });
    const p = probe();
    const gates = Array.from({ length: 12 }, () => deferred());
    const started: number[] = [];
    const runs = gates.map((g, i) =>
      limiter.run(p.wrap(async () => (started.push(i), g.promise.then(() => i)))),
    );
    expect(limiter.stats()).toMatchObject({ active: 2, waiting: 10 });
    // Complete in a scrambled order; each completion admits exactly the next waiter.
    for (const i of [1, 0, 3, 2, 5, 4, 7, 6, 9, 8, 11, 10]) {
      await flush();
      gates[i]!.resolve();
    }
    expect(await Promise.all(runs)).toEqual(gates.map((_, i) => i));
    expect(started).toEqual([...started].sort((x, y) => x - y)); // admitted in arrival order
    expect(p.peak).toBe(2);
    expect(limiter.stats()).toEqual({ active: 0, peak: 2, waiting: 0 });
  });

  it('operations completing in reverse order still respect the limit', async () => {
    const limiter = createLimiter(3, { maxQueued: 50 });
    const p = probe();
    const gates = Array.from({ length: 9 }, () => deferred());
    const runs = gates.map((g) => limiter.run(p.wrap(() => g.promise)));
    for (let i = gates.length - 1; i >= 0; i -= 1) {
      await flush();
      gates[i]!.resolve();
    }
    await Promise.all(runs);
    expect(p.peak).toBeLessThanOrEqual(3);
    expect(limiter.stats()).toMatchObject({ active: 0, waiting: 0 });
  });

  it('failing operations release their permit; every caller settles; counters return to zero', async () => {
    const limiter = createLimiter(2, { maxQueued: 50 });
    const p = probe();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        limiter.run(
          p.wrap(async () => {
            await flush();
            if (i % 3 === 0) throw new Error(`op ${i} failed`);
            return i;
          }),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(4); // 0, 3, 6, 9
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(6);
    expect(p.peak).toBeLessThanOrEqual(2);
    expect(limiter.stats()).toMatchObject({ active: 0, waiting: 0 });
  });

  it('the wait queue is bounded: excess callers are refused immediately and the limiter recovers', async () => {
    const limiter = createLimiter(1, { maxQueued: 2 });
    const hold = deferred();
    const running = limiter.run(() => hold.promise);
    const queued = [limiter.run(async () => 'b'), limiter.run(async () => 'c')];
    await expect(limiter.run(async () => 'd')).rejects.toBeInstanceOf(LimiterOverloadedError);
    expect(limiter.stats()).toMatchObject({ active: 1, waiting: 2 });
    hold.resolve();
    await running;
    expect(await Promise.all(queued)).toEqual(['b', 'c']);
    expect(await limiter.run(async () => 'e')).toBe('e');
    expect(limiter.stats()).toMatchObject({ active: 0, waiting: 0 });
  });

  it('argon2id overload becomes a controlled 503, never a skipped hash or a false "wrong password"', async () => {
    expect(ARGON2_MAX_CONCURRENT).toBe(2);
    const n = ARGON2_MAX_CONCURRENT + ARGON2_MAX_QUEUED;
    const accepted = Array.from({ length: n }, (_, i) => hashPassword(`overload passphrase ${i}`));
    const refused = await Promise.allSettled([
      hashPassword('one too many'),
      verifyPassword('$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAA', 'x'),
    ]);
    for (const r of refused) {
      expect(r.status).toBe('rejected');
      const err = (r as PromiseRejectedResult).reason as AppError;
      expect(err).toBeInstanceOf(AppError);
      expect(err.code).toBe('SERVICE_BUSY');
      expect(err.statusCode).toBe(503);
    }
    const hashes = await Promise.all(accepted);
    expect(hashes.every((h) => h.startsWith('$argon2id$v=19$m=19456,t=2,p=1$'))).toBe(true);
    expect(await verifyPassword(hashes[0]!, 'overload passphrase 0')).toBe(true);
    expect(await verifyPassword(hashes[0]!, 'wrong')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false); // malformed hash is a plain failure
    expect(argon2Limiter.stats()).toMatchObject({ active: 0, waiting: 0 });
    expect(argon2Limiter.stats().peak).toBeLessThanOrEqual(ARGON2_MAX_CONCURRENT);
  });
});
