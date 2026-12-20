// Memory budgets measured on watches, in the sandbox's units: bytes above the baseline in the lowmem
// build, as --memory-limit counts them. Each is the limit at which the sandbox runs a probe that held
// a known amount on the watch (calibration/heap-hold).

export interface WatchBudget {
  /** The watch and the software version the budget was measured on. */
  watch: string;
  /** Held through a whole exercise with room to spare. */
  fits: number;
  /** The most held through a whole exercise. */
  held: number;
  /** The least at which the watch unloaded the probe. */
  unloaded: number;
}

export const VERTICAL_BUDGET: WatchBudget = {
  watch: 'Suunto Vertical, software 2.50.28',
  fits: 64_692,
  held: 69_892,
  unloaded: 72_452,
};

/**
 * fits: up to `fits`. close: above it but below `unloaded`, where the watch's own use decides; it
 * unloads an app that holds too much, without telling the user. too big: `unloaded` or more.
 */
export type BudgetVerdict = 'fits' | 'close' | 'too big';

/** The verdict for an app that needs `bytes` above the baseline. */
export function budgetVerdict(bytes: number, budget: WatchBudget = VERTICAL_BUDGET): BudgetVerdict {
  if (bytes <= budget.fits) return 'fits';
  if (bytes < budget.unloaded) return 'close';
  return 'too big';
}
