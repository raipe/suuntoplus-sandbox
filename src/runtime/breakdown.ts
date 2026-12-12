// Memory breakdown: what the bytes above the baseline are, from two heap walks (at the baseline and now).
import type { HeapItem, HeapItemKind, HeapWalk } from '../engine/engine.ts';

export type BreakdownKind = HeapItemKind | 'engine';

/** Names for reports. */
export const KIND_LABELS: Record<BreakdownKind, string> = {
  string: 'strings',
  object: 'objects',
  array: 'arrays',
  function: 'function instances',
  code: 'function code',
  native: 'native functions',
  scope: 'scopes',
  buffer: 'buffers',
  thread: 'stacks',
  engine: 'engine blocks',
};

export interface BreakdownItem {
  kind: HeapItemKind;
  bytes: number;
  description: string;
  /** True for an item that existed at the baseline: `bytes` is how much it grew. */
  grown: boolean;
  /** For functions and code: what the code was compiled from. */
  source?: string;
}

export interface Breakdown {
  /** Bytes above the baseline; the sum of `kinds`. */
  total: number;
  /** Bytes and item counts by kind: new items, plus the growth of items that existed at the baseline. */
  kinds: Partial<Record<BreakdownKind, { count: number; bytes: number }>>;
  /**
   * Function code and function instances by the source they were compiled from (main.js, t.xml onLoad,
   * ext1.js, ...), largest first.
   */
  bySource: { source: string; bytes: number }[];
  /** The largest new or grown items, largest first. */
  largest: BreakdownItem[];
}

const sum = (items: HeapItem[]) => items.reduce((s, i) => s + i.bytes, 0);

export function computeBreakdown(baseline: HeapWalk, now: HeapWalk, top = 10): Breakdown {
  const before = new Map(baseline.items.map((i) => [i.id, i]));
  const kinds: Breakdown['kinds'] = {};
  const add = (kind: BreakdownKind, bytes: number, count: number) => {
    if (bytes === 0 && count === 0) return;
    const k = (kinds[kind] ??= { count: 0, bytes: 0 });
    k.bytes += bytes;
    k.count += count;
  };
  const changed: BreakdownItem[] = [];
  const sources = new Map<string, number>();
  const note = (item: HeapItem, bytes: number, grown: boolean) => {
    changed.push({
      kind: item.kind,
      bytes,
      description: item.description,
      grown,
      ...(item.source === undefined ? {} : { source: item.source }),
    });
    if (item.source !== undefined) sources.set(item.source, (sources.get(item.source) ?? 0) + bytes);
  };
  for (const item of now.items) {
    const old = before.get(item.id);
    if (old) {
      if (item.bytes !== old.bytes) {
        add(item.kind, item.bytes - old.bytes, 0);
        if (item.bytes > old.bytes) note(item, item.bytes - old.bytes, true);
      }
      before.delete(item.id);
    } else {
      add(item.kind, item.bytes, 1);
      note(item, item.bytes, false);
    }
  }
  for (const gone of before.values()) add(gone.kind, -gone.bytes, -1); // freed since the baseline
  add('engine', now.live - sum(now.items) - (baseline.live - sum(baseline.items)), 0);
  const largest = changed.sort((a, b) => b.bytes - a.bytes).slice(0, top);
  const bySource = [...sources].map(([source, bytes]) => ({ source, bytes })).sort((a, b) => b.bytes - a.bytes);
  return { total: now.live - baseline.live, kinds, bySource, largest };
}
