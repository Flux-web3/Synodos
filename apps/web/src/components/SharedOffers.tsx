import Decimal from 'decimal.js';
import { fmt } from '@/lib/format';
import type { Level } from '@/lib/types';

/** Offers belong to all paper portfolios together. `taken` is absent in reports made before that rule. */
export function SharedOffers({ taken, past = false }: { taken?: Level[]; past?: boolean }) {
  if (!taken) return null;
  const quantity = taken.reduce((a, l) => a.plus(l.quantity), new Decimal(0));
  return (
    <p className="small muted">
      All paper portfolios of all users share these offers, first come, first served.{' '}
      {quantity.isZero()
        ? `No earlier paper entry ${past ? 'had' : 'has'} taken any of them.`
        : `Earlier paper entries ${past ? 'had' : 'have'} already taken ${fmt(quantity.toFixed(), 0)}. The expected fill, price and cost use only what ${past ? 'was' : 'is'} left.`}
      {!past &&
        ' Another entry can still come before yours; everything is checked again when you submit.'}
    </p>
  );
}
