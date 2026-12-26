// Memory budgets measured on watches (calibration/heap-hold), in watch use: bytes above the baseline in
// the lowmem build, as --memory-limit counts them, plus a cost for each allocated block that the watch
// spends and the sandbox does not count, one for strings and one for other blocks. Each figure is the
// watch use of a probe that held a known amount on the watch, or that the watch unloaded or had no memory for.

export interface WatchBudget {
  /** The watch the budget was measured on. */
  watch: string;
  /** What the watch spends per string beyond what the sandbox counts. */
  stringBytes: number;
  /** What the watch spends per other allocated block beyond what the sandbox counts. */
  blockBytes: number;
  /** Held through a whole exercise with room to spare. */
  fits: number;
  /** The most held through a whole exercise. */
  held: number;
  /**
   * The least at which the watch unloaded the probe or ran out of memory. It can be below `held`: the
   * firmware's own use varies by a few KB.
   */
  unloaded: number;
}

/**
 * On a Vertical with software 2.50.28, probes held 60-65 KB in 4,096 B blocks, 61 KB in 1,024 B strings, 20-28 KB
 * in 64 B strings and 300-340 objects. The costs were fitted to put the most held as little as possible above the
 * least that the watch unloaded (79,064). A later probe ran out of memory at `unloaded`, on a watch that held as much
 * after a restart.
 */
export const VERTICAL_BUDGET: WatchBudget = {
  watch: 'Suunto Vertical',
  stringBytes: 76,
  blockBytes: 61,
  fits: 71_060,
  held: 79_991,
  unloaded: 74_923,
};

/** Watch use of `bytes` in `blocks` allocated blocks, `strings` of them strings, all above the baseline. */
export function watchUse(
  bytes: number,
  blocks: number,
  strings: number,
  budget: WatchBudget = VERTICAL_BUDGET,
): number {
  return bytes + budget.stringBytes * strings + budget.blockBytes * (blocks - strings);
}

/**
 * fits: watch use up to `fits`. close: above it, up to `held` or below `unloaded`, where the watch's own
 * use decides; it unloads an app that holds too much, without telling the user. too big: above `held`
 * and `unloaded` or more.
 */
export type BudgetVerdict = 'fits' | 'close' | 'too big';

/** The verdict for an app that needs `bytes` in `blocks` blocks, `strings` of them strings, above the baseline. */
export function budgetVerdict(
  bytes: number,
  blocks: number,
  strings: number,
  budget: WatchBudget = VERTICAL_BUDGET,
): BudgetVerdict {
  const use = watchUse(bytes, blocks, strings, budget);
  if (use <= budget.fits) return 'fits';
  if (use <= budget.held || use < budget.unloaded) return 'close';
  return 'too big';
}
