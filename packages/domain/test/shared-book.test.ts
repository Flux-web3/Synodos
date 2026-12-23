import { describe, expect, it } from 'vitest';
import {
  allocateLevels,
  dec,
  evaluateProbabilityEntry,
  evaluateScalpRoundTrip,
  remainingLevels,
  simulateTakerOrder,
  totalFees,
  valueSharedPositions,
  ZERO,
  type BookLevel,
  type OrderBookSnapshot,
  type SimulationResult,
} from '../src';
import { feeBps100, noFees, paperProfile } from './fixtures';

const profile = { ...paperProfile, minNotional: '0.01' };

/** mulberry32: a fixed seed makes every generated book reproducible. */
function rng(seed: number) {
  let a = seed >>> 0;
  return (n: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}
const lv = (price: string, quantity: string): BookLevel => ({ price, quantity });
const AT = '2026-12-23T00:00:00.000Z';
/**
 * The tests are written for exits that sell into bids. Entries that buy the asks are the same thing in a
 * mirror (a price p becomes 1 − p), so they must give the same numbers.
 */
type Side = 'SELL' | 'BUY';
const at = (side: Side, price: string) =>
  side === 'SELL' ? price : dec('1').minus(price).toFixed();
const mirror = (side: Side, levels: BookLevel[]) =>
  levels.map((l) => lv(at(side, l.price), l.quantity));
const bookOf = (side: Side, bids: BookLevel[]): OrderBookSnapshot => ({
  snapshotId: 's',
  marketId: 'm',
  outcomeId: 'yes',
  bids: side === 'SELL' ? bids : [lv('0.01', '1')],
  asks: side === 'BUY' ? mirror(side, bids) : [lv('0.99', '1')],
  provenance: { dataClass: 'SYNTHETIC', source: 'test', sourceTimestamp: AT, receivedAt: AT },
});
interface Exit {
  quantity: string;
  limit: string;
  tif: 'IOC' | 'FOK';
}
const ioc = (quantity: string, limit = '0.01'): Exit => ({ quantity, limit, tif: 'IOC' });
const fok = (quantity: string, limit = '0.01'): Exit => ({ quantity, limit, tif: 'FOK' });
const using = (side: Side) => {
  const orderOf = (x: Exit) => ({
    side,
    orderType: 'LIMIT' as const,
    timeInForce: x.tif,
    limitPrice: dec(at(side, x.limit)),
    quantity: dec(x.quantity),
    instrumentFamily: 'BINARY_OUTCOME' as const,
  });
  const allocate = (bids: BookLevel[], taken: BookLevel[], x: Exit, haircut = '1') =>
    mirror(
      side,
      allocateLevels(
        remainingLevels(mirror(side, bids), mirror(side, taken), dec(haircut)),
        orderOf(x),
      ),
    );
  const execute = (bids: BookLevel[], allocated: BookLevel[], x: Exit, haircut = '1') =>
    simulateTakerOrder({
      order: orderOf(x),
      book: bookOf(side, bids),
      allocated: mirror(side, allocated),
      profile,
      feeSchedule: feeBps100,
      assumptions: { simulatedLatencyMs: 0, depthHaircut: dec(haircut) },
    });
  const fillsOf = (r: SimulationResult) =>
    r.fills.map((f) => lv(at(side, f.price.toFixed()), f.quantity.toFixed()));
  /** Orders one after the other, each on what the earlier ones left. */
  const inOrder = (bids: BookLevel[], exits: Exit[], haircut = '1') => {
    const taken: BookLevel[] = [];
    return exits.map((x) => {
      const mine = allocate(bids, taken, x, haircut);
      taken.push(...mine);
      return execute(bids, mine, x, haircut);
    });
  };
  return { orderOf, allocate, execute, fillsOf, inOrder };
};
const TAKEN = { SELL: 'BIDS_TAKEN_BY_OTHER_EXITS', BUY: 'ASKS_TAKEN_BY_OTHER_ENTRIES' };

describe.each(['SELL', 'BUY'] as const)('orders that share one side of a book (%s)', (side) => {
  const { allocate, execute, fillsOf, inOrder } = using(side);
  it('bids for 10, two exits of 10: 10 are sold, and the second exit says why it got nothing', () => {
    const [a, b] = inOrder([lv('0.23', '10')], [ioc('10'), ioc('10')]);
    expect([a!.finalStatus, fillsOf(a!), a!.cancelReason]).toEqual([
      'FILLED',
      [lv('0.23', '10')],
      null,
    ]);
    expect([b!.finalStatus, fillsOf(b!), b!.cancelReason, b!.averagePrice]).toEqual([
      'CANCELLED',
      [],
      TAKEN[side],
      null,
    ]);
    expect([b!.filledQuantity.toFixed(), b!.remainingQuantity.toFixed()]).toEqual(['0', '10']);
  });

  it('walks several levels from where the exit before it stopped', () => {
    const bids = [lv('0.40', '5'), lv('0.38', '10'), lv('0.30', '4')];
    const [a, b, c] = inOrder(bids, [ioc('8'), ioc('10', '0.35'), ioc('10')]);
    expect(fillsOf(a!)).toEqual([lv('0.4', '5'), lv('0.38', '3')]);
    expect(fillsOf(b!)).toEqual([lv('0.38', '7')]); // 0.30 is below its limit
    expect([b!.finalStatus, b!.cancelReason, b!.remainingQuantity.toFixed()]).toEqual([
      'CANCELLED',
      'IOC_REMAINDER_CANCELLED',
      '3',
    ]);
    expect(b!.statusPath).toEqual(['SUBMITTING', 'PARTIALLY_FILLED', 'CANCELLED']);
    // Slippage is still measured from the best bid of the book, not from the best bid that was left.
    expect(b!.slippagePerUnit!.toFixed()).toBe('0.02');
    expect(fillsOf(c!)).toEqual([lv('0.3', '4')]);
  });

  it('an all-or-nothing exit that cannot be filled takes nothing from the next one', () => {
    const bids = [lv('0.40', '10')];
    const [a, b, c, d] = inOrder(bids, [ioc('4'), fok('7'), fok('6'), fok('11')]);
    expect(fillsOf(a!)).toEqual([lv('0.4', '4')]);
    expect([fillsOf(b!), b!.cancelReason]).toEqual([[], TAKEN[side]]);
    expect(fillsOf(c!)).toEqual([lv('0.4', '6')]);
    expect([fillsOf(d!), d!.cancelReason]).toEqual([[], 'FOK_NOT_FULLY_FILLABLE']);
    const [none] = inOrder(bids, [ioc('1', '0.41')]);
    expect(none!.cancelReason).toBe('NO_LIQUIDITY_WITHIN_LIMIT');
  });

  it('applies the depth haircut once, before the bids are shared', () => {
    const [a, b] = inOrder([lv('0.40', '10')], [ioc('3'), ioc('10')], '0.5');
    expect([fillsOf(a!), fillsOf(b!)]).toEqual([[lv('0.4', '3')], [lv('0.4', '2')]]);
  });

  it('is filled with its allocation only, whatever else the book displays', () => {
    const bids = [lv('0.40', '10')];
    expect(fillsOf(execute(bids, [lv('0.4', '3')], ioc('10')))).toEqual([lv('0.4', '3')]);
    expect(execute(bids, [], ioc('10')).cancelReason).toBe(TAKEN[side]);
    expect(allocate(bids, bids, ioc('1'))).toEqual([]);
  });
});

describe('what is left of a side', () => {
  it('is rounded down to what can be recorded, never up', () => {
    expect(remainingLevels([lv('0.40', '1')], [], dec('0.33333333339'))).toEqual([
      lv('0.40', '0.3333333333'),
    ]);
  });

  it('matches prices by value, adds up what is listed twice, and never goes below zero', () => {
    const bids = [lv('0.40', '10'), lv('0.3', '5')];
    expect(remainingLevels(bids, [lv('0.4', '3'), lv('0.4000000000', '3')])).toEqual([
      lv('0.40', '4'),
      lv('0.3', '5'),
    ]);
    // Fill model v1 could sell 20 to a bid for 10.
    expect(remainingLevels(bids, [lv('0.4', '20'), lv('0.35', '9')])).toEqual([lv('0.3', '5')]);
  });
});

const generate = (r: (n: number) => number) => {
  const bids: BookLevel[] = [];
  for (let p = 90 - r(30), k = 0, n = 1 + r(5); k < n && p > 0; k += 1, p -= 1 + r(9))
    bids.push(lv(`0.${String(p).padStart(2, '0')}`, String(1 + r(40))));
  const exits = Array.from({ length: 2 + r(6) }, (): Exit => {
    const limit = r(3) ? '0.01' : bids[r(bids.length)]!.price;
    return { quantity: String(1 + r(60)), limit, tif: r(4) ? 'IOC' : 'FOK' };
  });
  return { bids, exits };
};
const shuffle = <T>(r: (n: number) => number, xs: readonly T[]): T[] =>
  xs
    .map((x) => ({ x, k: r(1e9) }))
    .sort((a, b) => a.k - b.k)
    .map((a) => a.x);
const units = (xs: BookLevel[]) => xs.reduce((a, b) => a + Number(b.quantity), 0);

/**
 * 2,000 generated books. Exits are requested, executed, executed again, and abandoned in a random order. The
 * bookkeeping of the test is its own (whole units, per price) and shares nothing with the code.
 */
describe.each(['SELL', 'BUY'] as const)('property: no level is used twice (%s)', (side) => {
  const { allocate, execute, fillsOf, inOrder } = using(side);
  type State = 'HELD' | 'DONE' | 'GONE';
  interface Order {
    x: Exit;
    mine: BookLevel[];
    state: State;
    fills: string;
  }

  it('whatever is requested, executed, repeated or abandoned, in any order', () => {
    const seen = { contested: 0, partial: 0, nothing: 0, abandoned: 0, repeated: 0, reused: 0 };
    for (let seed = 1; seed <= 2000; seed += 1) {
      const r = rng(seed);
      const { bids, exits } = generate(r);
      const where = (n: number) => `seed ${seed} step ${n}`;
      const orders: Order[] = [];
      const waiting = [...exits];
      if (exits.reduce((a, x) => a + Number(x.quantity), 0) > units(bids)) seen.contested += 1;
      for (let step = 0; waiting.length || orders.some((o) => o.state === 'HELD'); step += 1) {
        const held = orders.filter((o) => o.state === 'HELD');
        const what = r(4);
        if (waiting.length && (what < 2 || !held.length)) {
          const x = waiting.shift()!;
          const taken = orders.filter((o) => o.state !== 'GONE').flatMap((o) => o.mine);
          const mine = allocate(bids, taken, x);
          // Best price first: nothing better may be left when a worse bid is used.
          for (const m of mine)
            for (const better of bids.filter((b) => Number(b.price) > Number(m.price)))
              expect(
                units([...taken, ...mine].filter((l) => Number(l.price) === Number(better.price))),
                where(step),
              ).toBe(Number(better.quantity));
          const got = units(mine);
          const wanted = Number(x.quantity);
          for (const m of mine) expect(Number(m.price) >= Number(x.limit), where(step)).toBe(true);
          // Never less than what is there, either.
          const free = bids
            .filter((b) => Number(b.price) >= Number(x.limit))
            .reduce(
              (a, b) =>
                a +
                Number(b.quantity) -
                units(taken.filter((l) => Number(l.price) === Number(b.price))),
              0,
            );
          expect(got, where(step)).toBe(
            x.tif === 'FOK' && free < wanted ? 0 : Math.min(free, wanted),
          );
          if (got === 0) seen.nothing += 1;
          else if (got < wanted) seen.partial += 1;
          if (orders.some((o) => o.state === 'GONE' && o.mine.length) && got) seen.reused += 1;
          orders.push({ x, mine, state: 'HELD', fills: '' });
        } else if (held.length) {
          const o = held[r(held.length)]!;
          if (what === 3) {
            o.state = 'GONE';
            seen.abandoned += 1;
          } else {
            const result = execute(bids, o.mine, o.x);
            o.fills = JSON.stringify(result);
            expect(fillsOf(result).map((f) => [Number(f.price), f.quantity])).toEqual(
              o.mine.map((f) => [Number(f.price), f.quantity]),
            );
            expect(
              result.filledQuantity.plus(result.remainingQuantity).equals(dec(o.x.quantity)),
            ).toBe(true);
            expect(result.finalStatus === 'FILLED', where(step)).toBe(
              result.remainingQuantity.isZero(),
            );
            o.state = 'DONE';
          }
        }
        // A job that is delivered again recomputes the same result, whatever happened since.
        const done = orders.filter((o) => o.state === 'DONE');
        if (done.length && r(3) === 0) {
          const o = done[r(done.length)]!;
          expect(JSON.stringify(execute(bids, o.mine, o.x)), where(step)).toBe(o.fills);
          seen.repeated += 1;
        }
        for (const b of bids) {
          const used = orders
            .filter((o) => o.state !== 'GONE')
            .flatMap((o) => o.mine)
            .filter((l) => Number(l.price) === Number(b.price));
          expect(units(used) <= Number(b.quantity), where(step)).toBe(true);
        }
      }
    }
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(200);
  });

  it('the order of requests decides who is served, never how much is sold in total', () => {
    for (let seed = 1; seed <= 2000; seed += 1) {
      const r = rng(seed);
      const { bids, exits } = generate(r);
      const all = exits.map((x) => ioc(x.quantity));
      const sold = (xs: Exit[]) => {
        const per = new Map<string, number>();
        for (const f of inOrder(bids, xs).flatMap(fillsOf))
          per.set(f.price, (per.get(f.price) ?? 0) + Number(f.quantity));
        return [...per].sort();
      };
      const first = sold(all);
      expect(
        first.reduce((a, [, q]) => a + q, 0),
        `seed ${seed}`,
      ).toBe(
        Math.min(
          units(bids),
          all.reduce((a, x) => a + Number(x.quantity), 0),
        ),
      );
      expect(sold(shuffle(r, all)), `seed ${seed}`).toEqual(first);
      expect(sold([...all].reverse()), `seed ${seed}`).toEqual(first);
      // The same order of requests is the same result.
      expect(JSON.stringify(inOrder(bids, exits))).toBe(JSON.stringify(inOrder(bids, exits)));
    }
  });

  it('what an entry is evaluated on is what it is then filled with', () => {
    if (side === 'SELL') return;
    const seen = { full: 0, partial: 0, none: 0 };
    for (let seed = 1; seed <= 2000; seed += 1) {
      const r = rng(seed);
      const { bids, exits } = generate(r);
      const taken = inOrder(bids, exits.slice(1)).flatMap(fillsOf);
      const next = ioc(String(1 + r(60)), exits[0]!.limit);
      const book = bookOf(side, bids);
      const input = {
        quantity: dec(next.quantity),
        limitPrice: dec(at(side, next.limit)),
        asks: book.asks,
        bids: book.bids,
        takenAsks: mirror(side, taken),
        feeSchedule: feeBps100,
      };
      const p = evaluateProbabilityEntry({
        ...input,
        probability: dec('0.5'),
        payoutIfTrue: dec('1'),
      });
      const s = evaluateScalpRoundTrip({
        ...input,
        targetExitPrice: dec('0.99'),
        stopExitPrice: dec('0.01'),
        assumedTargetProbability: null,
        tickSize: dec('0.01'),
      });
      const real = execute(bids, allocate(bids, taken, next), next);
      const cost = real.fills.reduce(
        (a, f) => a.plus(f.price.times(f.quantity)).plus(totalFees(f.fees)),
        ZERO,
      );
      const same = [real.filledQuantity, cost].map((x) => x.toFixed());
      expect([p.expectedFillQuantity, p.maxLoss].map((x) => x.toFixed())).toEqual(same);
      expect([s.expectedFillQuantity, s.entryCost].map((x) => x.toFixed())).toEqual(same);
      expect(p.diagnostics.bestAsk!.equals(book.asks[0]!.price)).toBe(true);
      expect(p.diagnostics.impactPerUnit?.toFixed()).toBe(real.slippagePerUnit?.toFixed());
      seen[real.filledQuantity.isZero() ? 'none' : real.cancelReason ? 'partial' : 'full'] += 1;
    }
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(150);
  });
});

describe('property: the valuation', () => {
  const { allocate, fillsOf, inOrder } = using('SELL');
  it('the valuation is what the next exit really gets for everything that is held', () => {
    const seen = { full: 0, partial: 0, none: 0 };
    for (let seed = 1; seed <= 2000; seed += 1) {
      const r = rng(seed);
      const { bids, exits } = generate(r);
      const taken = inOrder(bids, exits.slice(1)).flatMap(fillsOf);
      const held = Array.from({ length: 1 + r(3) }, (_, k) => ({
        id: `p${k}`,
        quantity: dec(String(1 + r(40))),
      }));
      const total = held.reduce((a, h) => a.plus(h.quantity), ZERO).toFixed();
      const fees = r(2) ? feeBps100 : noFees;
      const values = [
        ...valueSharedPositions(
          held,
          { bids: remainingLevels(bids, taken), receivedAt: AT },
          fees,
          {
            now: new Date(AT),
            maxQuoteAgeMs: 30_000,
          },
        ).values(),
      ];
      const next = simulateTakerOrder({
        order: {
          side: 'SELL',
          orderType: 'LIMIT',
          timeInForce: 'IOC',
          limitPrice: dec('0.01'),
          quantity: dec(total),
          instrumentFamily: 'BINARY_OUTCOME',
        },
        book: bookOf('SELL', bids),
        allocated: allocate(bids, taken, ioc(total)),
        profile,
        feeSchedule: fees,
        assumptions: { simulatedLatencyMs: 0, depthHaircut: dec('1') },
      });
      if (next.filledQuantity.isZero()) {
        seen.none += 1;
        for (const v of values) expect(v).toEqual({ kind: 'UNAVAILABLE', reason: 'NO_BIDS' });
        continue;
      }
      seen[next.finalStatus === 'FILLED' ? 'full' : 'partial'] += 1;
      const proceeds = next.fills.reduce(
        (a, f) => a.plus(f.price.times(f.quantity)).minus(totalFees(f.fees)),
        ZERO,
      );
      let value = ZERO;
      for (const v of values) {
        if (v.kind !== 'PRICED') throw new Error(`seed ${seed}: not priced`);
        expect(v.partial, `seed ${seed}`).toBe(next.finalStatus !== 'FILLED');
        value = value.plus(v.saleValue);
      }
      expect(value.equals(proceeds), `seed ${seed}`).toBe(true);
    }
    for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(150);
  });
});
