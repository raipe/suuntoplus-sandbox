// localStorage of an app: kept on the host side, like the watch keeps it outside the JS heap.
//
// Semantics from the SuuntoPlus reference: setItem stores a string; getItem returns a string, or null
// if the key is missing or holds an object; setObject/getObject store and return objects, and getObject
// returns null for a string. data.jsn gives the initial values: objects as objects, everything else as
// strings.
import type { JsValue } from '../engine/engine.ts';

type Entry = { kind: 'string'; value: string } | { kind: 'object'; json: string };

export class AppStorage {
  private readonly entries = new Map<string, Entry>();

  /** Loads data.jsn-style content: objects stay objects, other values become strings. */
  load(data: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(data)) {
      if (value !== null && typeof value === 'object') this.setObject(key, value);
      else this.setItem(key, String(value));
    }
  }

  getItem(key: string): string | null {
    const e = this.entries.get(key);
    return e?.kind === 'string' ? e.value : null;
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, { kind: 'string', value });
  }

  /** Returns a fresh copy of the stored object, or null. */
  getObject(key: string): JsValue {
    const e = this.entries.get(key);
    return e?.kind === 'object' ? (JSON.parse(e.json) as JsValue) : null;
  }

  setObject(key: string, value: unknown): void {
    this.entries.set(key, { kind: 'object', json: JSON.stringify(value) });
  }

  removeItem(key: string): void {
    this.entries.delete(key);
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** Everything, as data.jsn-style content. */
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, e] of this.entries) out[key] = e.kind === 'string' ? e.value : JSON.parse(e.json);
    return out;
  }
}
