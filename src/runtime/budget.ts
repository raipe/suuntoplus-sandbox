// Memory budgets measured on watches (calibration/heap-hold), in watch use: bytes above the baseline in
// the lowmem build, as --memory-limit counts them, plus a cost for each allocated block that the watch
// spends and the sandbox does not count. Each figure is the watch use of a probe that held a known
// amount on the watch, or that the watch unloaded.

export interface WatchBudget {
  /** The watch and the software version the budget was measured on. */
  watch: string;
  /** What the watch spends per allocated block beyond what the sandbox counts. */
  blockBytes: number;
  /** Held through a whole exercise with room to spare. */
  fits: number;
  /** The most held through a whole exercise. */
  held: number;
  /** The least at which the watch unloaded the probe or ran out of memory. */
  unloaded: number;
}

/**
 * On a Vertical, probes that held 60-65 KB in 4,096 B blocks and 20-28 KB in 64 B strings stay below
 * those that failed for a block cost of 61-81 B; this is the middle of that range.
 */
export const VERTICAL_BUDGET: WatchBudget = {
  watch: 'Suunto Vertical, software 2.50.28',
  blockBytes: 71,
  fits: 71_720,
  held: 77_204,
  unloaded: 79_764,
};

/** Watch use of `bytes` above the baseline in `blocks` allocated blocks above the baseline. */
export function watchUse(bytes: number, blocks: number, budget: WatchBudget = VERTICAL_BUDGET): number {
  return bytes + budget.blockBytes * blocks;
}

/**
 * fits: up to `fits`. close: above it but below `unloaded`, where the watch's own use decides; it
 * unloads an app that holds too much, without telling the user. too big: `unloaded` or more.
 */
export type BudgetVerdict = 'fits' | 'close' | 'too big';

/** The verdict for an app that needs `bytes` above the baseline in `blocks` blocks above the baseline. */
export function budgetVerdict(bytes: number, blocks: number, budget: WatchBudget = VERTICAL_BUDGET): BudgetVerdict {
  const use = watchUse(bytes, blocks, budget);
  if (use <= budget.fits) return 'fits';
  if (use < budget.unloaded) return 'close';
  return 'too big';
}
