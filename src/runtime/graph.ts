// Graph elements: the Y range a graph shows and the labels of its grid lines.
//
// Where the reference leaves the behaviour open (how the scale strategies and slack combine), these
// rules are the sandbox's reading of it; see docs/accuracy.md.
import type { Formatter } from './format.ts';

/** Samples a full window of a subscribe graph holds. */
export const GRAPH_WINDOW = 30;

export interface GraphRange {
  min: number;
  max: number;
}

export interface GraphRangeOptions {
  /** Suggested minimum. */
  min?: number;
  /** Suggested maximum. */
  max?: number;
  /** autoscale, flexible or fixed; anything else is autoscale. */
  minType: string;
  maxType: string;
  /** Margin, as a fraction of the range, added to each end that is not fixed. */
  slack: number;
}

export interface GridLabel {
  value: number;
  text: string;
  /** Unit of `text`, when the value format has one. */
  unit?: string;
}

/** What a graph element shows. */
export interface GraphData {
  id?: string;
  /** "line", "bar", "separate bars" or "dot line". */
  type: string;
  /** Oldest first, at most `window`; null where the input had no number. */
  samples: (number | null)[];
  /** Samples a full window holds. */
  window: number;
  /** The Y range the graph shows, after scaling and slack; absent when there is nothing to scale. */
  range?: GraphRange;
  /** Top to bottom: none for grid "none", the middle for "center line", max/middle/min for "three lines". */
  gridLabels: GridLabel[];
  fillReference?: number;
  /** Why the graph has no data, when it is not simulated (such as "get value"). */
  unsupported?: string;
  /**
   * Why a watch draws no line or bars for the graph although it has data: separate bars need both a fill
   * and a stroke colour. Grid lines and labels are still drawn.
   */
  noMarks?: string;
}

/**
 * The Y range for the samples. Each end: autoscale follows the data (the suggestion only when there are
 * no samples); flexible is the suggestion, moved out to include the data; fixed is the suggestion. An
 * end without a suggestion is autoscale. Ends that are not fixed then widen by slack times the range.
 * An end beyond a fixed end (data that does not reach a fixed minimum) is moved onto it. A range of zero
 * height is widened by 10% of its value (1 at zero) each way, or twice that on the side that is not fixed
 * when only one is. Undefined when there are no samples and no suggestions.
 */
export function graphRange(samples: readonly (number | null)[], o: GraphRangeOptions): GraphRange | undefined {
  const data = samples.filter((s): s is number => s !== null);
  const lo = data.length ? Math.min(...data) : undefined;
  const hi = data.length ? Math.max(...data) : undefined;
  const end = (type: string, suggestion: number | undefined, value: number | undefined, pick: typeof Math.min) => {
    const strategy = suggestion === undefined ? 'autoscale' : type;
    if (strategy === 'fixed') return { value: suggestion, fixed: true };
    if (strategy === 'flexible' && value !== undefined) return { value: pick(suggestion!, value), fixed: false };
    if (strategy === 'flexible') return { value: suggestion, fixed: false };
    return { value: value ?? suggestion, fixed: false };
  };
  const bottom = end(o.minType, o.min, lo, Math.min);
  const top = end(o.maxType, o.max, hi, Math.max);
  if (bottom.value === undefined || top.value === undefined) return undefined;
  let min = bottom.value;
  let max = top.value;
  const margin = o.slack * (max - min);
  if (!bottom.fixed) min -= margin;
  if (!top.fixed) max += margin;
  if (min > max) {
    if (bottom.fixed) max = min;
    else min = max;
  }
  if (min === max) {
    const d = min === 0 ? 1 : Math.abs(min) * 0.1;
    if (bottom.fixed && !top.fixed) max += 2 * d;
    else if (top.fixed && !bottom.fixed) min -= 2 * d;
    else {
      min -= d;
      max += d;
    }
  }
  return { min, max };
}

/**
 * Why a subscribe graph's input is not simulated, or undefined for a single resource path: "multiple
 * inputs" for several space-separated sources (spaces inside parentheses do not separate), "script input"
 * for a parenthesized script, "input -" for the empty placeholder.
 */
export function unsupportedGraphInput(input: string | undefined): string | undefined {
  const sources: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of (input ?? '').trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) sources.push(current);
      current = '';
    } else current += ch;
  }
  if (current) sources.push(current);
  if (sources.length > 1) return 'multiple inputs';
  if (sources[0]?.startsWith('(')) return 'script input';
  if (sources[0] === '-') return 'input -';
  return undefined;
}

/**
 * The labels of the grid lines, top to bottom: none for "none" (or no range), the middle for
 * "center line", max, middle and min for "three lines". The text is the value in `valueFormat` when the
 * formatter formats it, otherwise the number with at most three significant digits.
 */
export function gridLabels(
  range: GraphRange | undefined,
  grid: string,
  formatter: Formatter,
  valueFormat?: string,
): GridLabel[] {
  if (!range) return [];
  const mid = (range.min + range.max) / 2;
  const values = grid === 'three lines' ? [range.max, mid, range.min] : grid === 'center line' ? [mid] : [];
  return values.map((value) => {
    const formatted = valueFormat ? formatter.format(value, valueFormat) : undefined;
    return formatted ? { value, ...formatted } : { value, text: String(Number(value.toPrecision(3))) };
  });
}
