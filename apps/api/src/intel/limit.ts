/**
 * Bounded concurrency without dependencies. `createLimiter(n)` runs at most n tasks at once;
 * `KeyedLimiter` adds a per-key cap (e.g. per venue or per data source) on top of a global cap, so one
 * slow or noisy source cannot consume every slot. `mapBounded` replaces unbounded Promise.all fan-out.
 */
export type Limiter = <T>(fn: () => Promise<T>) => Promise<T>;

export function createLimiter(max: number): Limiter {
  if (!Number.isInteger(max) || max < 1)
    throw new RangeError('limiter max must be a positive integer');
  let active = 0;
  const waiting: (() => void)[] = [];
  const next = () => {
    if (active >= max) return;
    const w = waiting.shift();
    if (w) {
      active += 1;
      w();
    }
  };
  return <T>(fn: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        fn()
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            next();
          });
      });
      next();
    });
}

export class KeyedLimiter {
  private readonly perKey = new Map<string, Limiter>();
  private readonly global: Limiter;
  constructor(
    private readonly maxPerKey: number,
    maxGlobal: number,
  ) {
    this.global = createLimiter(maxGlobal);
  }
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let l = this.perKey.get(key);
    if (!l) this.perKey.set(key, (l = createLimiter(this.maxPerKey)));
    return l(() => this.global(fn));
  }
}

/** Map with at most `max` concurrent calls; results keep input order. Rejections propagate. */
export async function mapBounded<T, R>(
  items: readonly T[],
  max: number,
  fn: (x: T, i: number) => Promise<R>,
): Promise<R[]> {
  const limit = createLimiter(max);
  return Promise.all(items.map((x, i) => limit(() => fn(x, i))));
}

/** Like mapBounded, but never rejects: each item yields its value or its error (failure isolation). */
export async function settleBounded<T, R>(
  items: readonly T[],
  max: number,
  fn: (x: T, i: number) => Promise<R>,
): Promise<({ ok: true; value: R } | { ok: false; error: unknown })[]> {
  return mapBounded(items, max, async (x, i) => {
    try {
      return { ok: true as const, value: await fn(x, i) };
    } catch (error) {
      return { ok: false as const, error };
    }
  });
}
