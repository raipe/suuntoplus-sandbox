// Range elements: how much of its arc a range fills.
import type { JsValue } from '../engine/engine.ts';

export interface RangeData {
  id?: string;
  /** Ends of the arc, in turns clockwise from 3 o'clock. */
  arcStart: number;
  arcStop: number;
  /** The filled share of the arc from arcStart, 0-1; absent without a value or a positive upper bound. */
  fraction?: number;
  /** Why the range is not simulated. */
  unsupported?: string;
}

/** The share of `value` in `bound`, limited to 0-1; undefined unless both are numbers and `bound` is positive. */
export function rangeFraction(value: JsValue, bound: JsValue): number | undefined {
  if (typeof value !== 'number' || typeof bound !== 'number') return undefined;
  if (!Number.isFinite(value) || !(bound > 0)) return undefined;
  return Math.min(1, Math.max(0, value / bound));
}
