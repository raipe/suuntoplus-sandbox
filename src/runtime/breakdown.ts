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
  /**
   * Bytes, allocated blocks and item counts by kind: new items, plus the growth of items that existed at the
   * baseline.
   */
  kinds: Partial<Record<BreakdownKind, { count: number; bytes: number; blocks: number }>>;
  /**
   * Function code and function instances by the source they were compiled from (main.js, t.xml onLoad,
   * ext1.js, ...), largest first.
   */
  bySource: { source: string; bytes: number }[];
  /** The largest new or grown items, largest first. */
  largest: BreakdownItem[];
}

/** The bytes and blocks that are in no item: the engine's own. */
function engineBlocks({ live, blocks, items }: HeapWalk): { bytes: number; blocks: number } {
  const sum = (field: 'bytes' | 'blocks') => items.reduce((s, i) => s + i[field], 0);
  return { bytes: live - sum('bytes'), blocks: blocks - sum('blocks') };
}

export function computeBreakdown(baseline: HeapWalk, now: HeapWalk, top = 10): Breakdown {
  const before = new Map(baseline.items.map((i) => [i.id, i]));
  const kinds: Breakdown['kinds'] = {};
  const add = (kind: BreakdownKind, bytes: number, blocks: number, count: number) => {
    if (bytes === 0 && blocks === 0 && count === 0) return;
    const k = (kinds[kind] ??= { count: 0, bytes: 0, blocks: 0 });
    k.bytes += bytes;
    k.blocks += blocks;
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
      add(item.kind, item.bytes - old.bytes, item.blocks - old.blocks, 0);
      if (item.bytes > old.bytes) note(item, item.bytes - old.bytes, true);
      before.delete(item.id);
    } else {
      add(item.kind, item.bytes, item.blocks, 1);
      note(item, item.bytes, false);
    }
  }
  for (const gone of before.values()) add(gone.kind, -gone.bytes, -gone.blocks, -1); // freed since the baseline
  const engineBefore = engineBlocks(baseline);
  const engineNow = engineBlocks(now);
  add('engine', engineNow.bytes - engineBefore.bytes, engineNow.blocks - engineBefore.blocks, 0);
  const largest = changed.sort((a, b) => b.bytes - a.bytes).slice(0, top);
  const bySource = [...sources].map(([source, bytes]) => ({ source, bytes })).sort((a, b) => b.bytes - a.bytes);
  return { total: now.live - baseline.live, kinds, bySource, largest };
}
