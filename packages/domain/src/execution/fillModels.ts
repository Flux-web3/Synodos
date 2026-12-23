import { PAPER_FILL_MODEL_VERSION } from './paperSimulator';

/**
 * The versions of the paper execution model, and what they mean for comparing results (ADR-007).
 *
 * Recorded results are never recalculated, so a portfolio can hold results of several versions. Whatever
 * adds them up has to say so, because the older versions filled orders the order book could not fill.
 */
const KNOWN: Record<string, { sharedBuyers: boolean; sharedSellers: boolean }> = {
  'paper-book-walk-v1': { sharedBuyers: false, sharedSellers: false },
  'paper-book-walk-v2': { sharedBuyers: true, sharedSellers: false },
  'paper-book-walk-v3': { sharedBuyers: true, sharedSellers: true },
};

/** Joins the versions of a trade whose orders were executed by more than one. Not used in a version name. */
const JOIN = ' + ';
export const executionModelKey = (models: Iterable<string>): string | null =>
  [...new Set(models)].sort().join(JOIN) || null;
export const modelsOfKey = (key: string | null): string[] => (key ? key.split(JOIN) : []);

export interface ExecutionModels {
  /** The version new orders are executed with. */
  current: string;
  /** The versions behind the results at hand, oldest first. */
  models: string[];
  /** False as soon as an older, unknown or second version is among them. */
  comparable: boolean;
  /** Why not, in words for the user. */
  note: string | null;
}

function weakness(models: readonly string[]): string {
  if (models.some((m) => !KNOWN[m])) return 'The rules of at least one version are not known here.';
  const sellers = models.some((m) => !KNOWN[m]!.sharedSellers);
  const buyers = models.some((m) => !KNOWN[m]!.sharedBuyers);
  const twice = [
    sellers && 'offer for several purchases',
    buyers && 'bid for several sales',
  ].filter(Boolean);
  return `Older versions could use the same ${twice.join(' and the same ')}, so sizes, prices and profit can look better than the order book allowed.`;
}

/**
 * Whether results of these trades can be added up and compared with each other and with new ones. `keys`:
 * one per trade that was filled (`executionModelKey`); null = the version is not recorded.
 */
export function describeExecutionModels(
  keys: Iterable<string | null>,
  current: string = PAPER_FILL_MODEL_VERSION,
): ExecutionModels {
  const all = [...keys];
  const models = [...new Set(all.flatMap(modelsOfKey))].sort();
  const unknown = all.includes(null);
  if (!unknown && models.every((m) => m === current))
    return { current, models, comparable: true, note: null };
  const old = models.filter((m) => m !== current);
  const mixed = models.length + (unknown ? 1 : 0) > 1;
  return {
    current,
    models,
    comparable: false,
    note: [
      mixed
        ? `These results come from different versions of the paper simulator (${[...models, ...(unknown ? ['version not recorded'] : [])].join(', ')}) and are not directly comparable.`
        : `These results come from ${old[0] ?? 'an unrecorded version of the paper simulator'}, not from the current ${current}, and are not directly comparable with new ones.`,
      unknown ? 'The rules of at least one version are not known here.' : weakness(old),
      'Recorded trades are kept as they were.',
    ].join(' '),
  };
}
