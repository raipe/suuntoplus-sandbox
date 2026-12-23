// Engine: one Duktape heap in its own WebAssembly instance, with memory accounting.
//
// This layer is generic: it knows nothing about SuuntoPlus. The runtime (src/runtime/) builds the app
// model on top of it.
import { type JsRefLike, type JsValue, Reader, Writer } from './codec.ts';

export type { JsValue } from './codec.ts';

/** Engine build. `lowmem` matches what is known of the watch; `default` is Duktape's stock config (an upper bound). */
export type EngineVariant = 'lowmem' | 'default';

/** The watch's largest single allocation, in bytes: its allocator refuses any larger request. */
export const WATCH_BLOCK_LIMIT = 4096;

export interface EngineOptions {
  variant?: EngineVariant;
  /** Fail allocations that would take live bytes above this. Omit for no limit. */
  heapLimit?: number;
  /**
   * Fail any single allocation larger than this many bytes, made after the heap is created. Default:
   * `WATCH_BLOCK_LIMIT` for lowmem, none for default. 0 for none.
   */
  blockLimit?: number;
}

/** What `evaluate` compiles: a script, the body of a function (returns the function), or one expression. */
export type SourceKind = 'program' | 'functionBody' | 'expression';

export interface EvaluateOptions {
  /** File name for error messages. */
  name?: string;
  kind?: SourceKind;
  /** Return objects and functions as references instead of copies. */
  asRef?: boolean;
  /** Compile as strict code, as if it began with 'use strict'. */
  strict?: boolean;
}

export interface CallOptions {
  /** The function's `this`; undefined if not given. */
  thisArg?: JsValue;
  asRef?: boolean;
}

/** Byte counts are requested sizes (allocator overhead excluded). */
export interface MemoryStats {
  /** Bytes currently allocated by the engine. */
  live: number;
  /** Highest `live` since the last `resetPeak()`. */
  peak: number;
  /** Allocated blocks when `peak` was reached. */
  peakBlocks: number;
  /** Strings allocated, each one block. */
  strings: number;
  /** Strings allocated when `peak` was reached. */
  peakStrings: number;
  /** Allocated blocks. */
  blocks: number;
  /** Allocations and growing reallocations since the heap was created. */
  allocations: number;
  /** Bytes requested by those, cumulative. */
  allocatedTotal: number;
  /** Largest single request since the last `resetPeak()`, apart from the engine's own blocks. */
  largestRequest: number;
  /**
   * Largest single request for one of the engine's own blocks since the last `resetPeak()`: a value
   * stack, which grows with call depth and with builtins such as `Array.prototype.join`, or the string table.
   */
  largestEngineRequest: number;
  /** Allocation attempts refused because of the heap limit (Duktape makes up to 11 per request). */
  refused: number;
  /**
   * Allocation attempts refused because of the block limit. Duktape makes up to 11 attempts per request,
   * with a GC before each retry; the watch logs each failed attempt.
   */
  oversize: number;
  /** Largest of the requests refused because of the block limit; 0 if none. */
  largestOversize: number;
  /**
   * Requests that failed: refused even after all of Duktape's GC retries, for the heap limit, the block
   * limit or a full arena.
   * A request whose first attempts are refused but whose retry succeeds after a GC is not counted.
   */
  failed: number;
}

/** Struct sizes (bytes) of the engine build, and the options that change them. */
export interface EngineLayout {
  duktape: number;
  packedTval: boolean;
  ptr: number;
  tval: number;
  propvalue: number;
  hstring: number;
  hobject: number;
  harray: number;
  hcompfunc: number;
  hnatfunc: number;
  hdecenv: number;
  hbufobj: number;
  hbufferFixed: number;
  hthread: number;
  activation: number;
  heap: number;
}

/** What a heap item is. "code" is a compiled function's bytecode and constants, shared by its closures. */
export type HeapItemKind = (typeof HEAP_KINDS)[number];

/** In the order of engine.c's item kinds. */
const HEAP_KINDS = ['string', 'object', 'array', 'function', 'code', 'native', 'scope', 'buffer', 'thread'] as const;

/** One string, object or buffer in the heap. */
export interface HeapItem {
  kind: HeapItemKind;
  /** Bytes its allocations take (struct, property table, data). */
  bytes: number;
  /** The number of those allocations. */
  blocks: number;
  /** The serial number of its allocation: never reused, so it tells new items from old ones. */
  id: number;
  /** A hint: a string's text, a function's name, an object's first keys, ... */
  description: string;
  /** For functions and code: what the code was compiled from (main.js, t.xml onLoad, ext1.js, ...). */
  source?: string;
}

/** Everything in the heap. `live` and `blocks` minus the items' are the engine's own blocks. */
export interface HeapWalk {
  live: number;
  blocks: number;
  items: HeapItem[];
}

/** A host function callable from engine code. Throwing raises the error in the engine. */
export type HostFunction = (...args: JsValue[]) => JsValue | void;

/** An error thrown by engine code. `jsName` is the engine-side error name, such as `TypeError`. */
export class JsError extends Error {
  readonly jsName: string;

  constructor(jsName: string, message: string) {
    super(message ? `${jsName}: ${message}` : jsName);
    this.name = 'JsError';
    this.jsName = jsName;
  }
}

/**
 * A reference to an object or function in the engine heap. It keeps the value alive (and so counts in
 * memory figures) until `release()`.
 */
export class JsRef implements JsRefLike {
  readonly id: number;
  readonly engine: Engine;

  constructor(engine: Engine, id: number) {
    this.engine = engine;
    this.id = id;
  }

  release(): void {
    this.engine.release(this);
  }
}

interface EngineModule {
  HEAPU8: Uint8Array;
  hostCall?: (id: number, ptr: number, len: number) => number;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _engine_init(limit: number, blockLimit: number): number;
  _engine_destroy(): void;
  _engine_eval(src: number, len: number, name: number, kind: number, flags: number): number;
  _engine_call(fn: number, args: number, len: number, flags: number): number;
  _engine_get(target: number, key: number, keyLen: number, flags: number): number;
  _engine_set(target: number, key: number, keyLen: number, value: number, valueLen: number): number;
  _engine_define_function(target: number, name: number, id: number): number;
  _engine_release(id: number): void;
  _engine_free(ptr: number): void;
  _engine_gc(): void;
  _engine_reset_peak(): void;
  _engine_set_limit(limit: number): void;
  _engine_set_block_limit(blockLimit: number): void;
  _engine_stats(out: number): void;
  _engine_layout(): number;
  _engine_heap_walk(): number;
  UTF8ToString(ptr: number): string;
}

const AS_REF = 1;
const STRICT = 2;
const KIND: Record<SourceKind, number> = { program: 0, functionBody: 1, expression: 2 };
/** Number of doubles engine_stats writes. */
const STATS_SLOTS = 14;
const encoder = new TextEncoder();

export class Engine {
  readonly variant: EngineVariant;
  /** The global object. */
  readonly global: JsRef;

  private readonly m: EngineModule;
  private currentBlockLimit: number;
  private readonly hostFunctions: HostFunction[] = [];
  private readonly statsPtr: number;
  private disposed = false;
  /** Host functions currently running (nested calls count). */
  private hostDepth = 0;
  /** References to release once no host function is running (see releaseLater). */
  private readonly deferred: JsRef[] = [];

  private constructor(m: EngineModule, variant: EngineVariant, blockLimit: number) {
    this.m = m;
    this.variant = variant;
    this.currentBlockLimit = blockLimit;
    this.global = new JsRef(this, 0);
    this.statsPtr = m._malloc(STATS_SLOTS * 8);
    m.hostCall = (id, ptr, len) => this.hostCall(id, ptr, len);
  }

  /** Creates a heap in a new WebAssembly instance. */
  static async create(options: EngineOptions = {}): Promise<Engine> {
    const variant = options.variant ?? 'lowmem';
    const url = new URL(`../../wasm/engine-${variant}.mjs`, import.meta.url);
    const { default: factory } = (await import(url.href)) as {
      default: (moduleArg: object) => Promise<EngineModule>;
    };
    const m = await factory({
      print: (s: string) => console.log(s),
      printErr: (s: string) => console.error(s),
    });
    const blockLimit = options.blockLimit ?? (variant === 'lowmem' ? WATCH_BLOCK_LIMIT : 0);
    const rc = m._engine_init(options.heapLimit ?? 0, blockLimit);
    if (rc !== 0) throw new Error(`engine heap creation failed (${rc})`);
    return new Engine(m, variant, blockLimit);
  }

  /** Compiles and runs source code. See `SourceKind`. */
  evaluate(source: string | Uint8Array, options: EvaluateOptions = {}): JsValue {
    this.check();
    const src = typeof source === 'string' ? encoder.encode(source) : source;
    const srcPtr = this.copyIn(src);
    const namePtr = this.cString(options.name ?? 'input');
    try {
      const flags = (options.asRef ? AS_REF : 0) | (options.strict ? STRICT : 0);
      return this.result(this.m._engine_eval(srcPtr, src.length, namePtr, KIND[options.kind ?? 'program'], flags));
    } finally {
      this.m._free(srcPtr);
      this.m._free(namePtr);
    }
  }

  /** Calls a function in the engine. */
  call(fn: JsRef, args: JsValue[] = [], options: CallOptions = {}): JsValue {
    this.check();
    this.own(fn);
    const w = this.writer();
    w.value(options.thisArg);
    w.u32(args.length);
    for (const a of args) w.value(a);
    const ptr = this.copyIn(w.bytes());
    try {
      return this.result(this.m._engine_call(fn.id, ptr, w.length, options.asRef ? AS_REF : 0));
    } finally {
      this.m._free(ptr);
    }
  }

  /** Reads `target[key]`. */
  get(target: JsRef, key: string | number, options: { asRef?: boolean } = {}): JsValue {
    this.check();
    this.own(target);
    const w = this.writer();
    w.value(key);
    const ptr = this.copyIn(w.bytes());
    try {
      return this.result(this.m._engine_get(target.id, ptr, w.length, options.asRef ? AS_REF : 0));
    } finally {
      this.m._free(ptr);
    }
  }

  /** Writes `target[key] = value`. */
  set(target: JsRef, key: string | number, value: JsValue): void {
    this.check();
    this.own(target);
    const k = this.writer();
    k.value(key);
    const v = this.writer();
    v.value(value);
    const kp = this.copyIn(k.bytes());
    const vp = this.copyIn(v.bytes());
    try {
      this.result(this.m._engine_set(target.id, kp, k.length, vp, v.length));
    } finally {
      this.m._free(kp);
      this.m._free(vp);
    }
  }

  /**
   * Installs `fn` as `target[name]` in the engine. Arguments arrive as copies, except functions,
   * which arrive as references the host must release when done with them.
   */
  defineFunction(target: JsRef, name: string, fn: HostFunction): void {
    this.check();
    this.own(target);
    const id = this.hostFunctions.length;
    if (id > 32767) throw new RangeError('too many host functions');
    this.hostFunctions.push(fn);
    const namePtr = this.cString(name);
    try {
      this.result(this.m._engine_define_function(target.id, namePtr, id));
    } finally {
      this.m._free(namePtr);
    }
  }

  /** Drops a reference, so the engine can free the value. The global object cannot be released. */
  release(ref: JsRef): void {
    this.check();
    this.own(ref);
    if (ref.id !== 0) this.m._engine_release(ref.id);
  }

  /**
   * Releases a reference once the current host function has returned and the engine has taken its
   * result. For a host function that returns a reference it does not keep, such as a freshly
   * evaluated object. Outside host functions this releases immediately.
   */
  releaseLater(ref: JsRef): void {
    this.check();
    this.own(ref);
    if (this.hostDepth === 0) this.release(ref);
    else this.deferred.push(ref);
  }

  /** Runs a full garbage collection (twice, so that finalized objects are freed too). */
  gc(): void {
    this.check();
    this.m._engine_gc();
  }

  /** Starts a new peak window: `peak` = current `live`, `largestRequest` and `largestEngineRequest` = 0. */
  resetPeak(): void {
    this.check();
    this.m._engine_reset_peak();
  }

  /** Sets or clears (undefined) the heap limit. */
  setHeapLimit(bytes: number | undefined): void {
    this.check();
    this.m._engine_set_limit(bytes ?? 0);
  }

  /** Largest single allocation allowed, in bytes; 0 for none. */
  get blockLimit(): number {
    return this.currentBlockLimit;
  }

  /** Sets the largest single allocation allowed, in bytes; 0 or undefined for none. */
  setBlockLimit(bytes: number | undefined): void {
    this.check();
    this.currentBlockLimit = bytes ?? 0;
    this.m._engine_set_block_limit(this.currentBlockLimit);
  }

  stats(): MemoryStats {
    this.check();
    this.m._engine_stats(this.statsPtr);
    const f = new Float64Array(this.m.HEAPU8.buffer, this.statsPtr, STATS_SLOTS);
    return {
      live: f[0]!,
      peak: f[1]!,
      peakBlocks: f[11]!,
      strings: f[12]!,
      peakStrings: f[13]!,
      blocks: f[2]!,
      allocations: f[3]!,
      allocatedTotal: f[4]!,
      largestRequest: f[5]!,
      refused: f[6]!,
      largestEngineRequest: f[7]!,
      oversize: f[8]!,
      largestOversize: f[9]!,
      failed: f[10]!,
    };
  }

  layout(): EngineLayout {
    this.check();
    return JSON.parse(this.m.UTF8ToString(this.m._engine_layout())) as EngineLayout;
  }

  /** Lists every string, object and buffer in the heap. Allocates nothing in the heap; no GC runs. */
  heapWalk(): HeapWalk {
    this.check();
    const ptr = this.m._engine_heap_walk();
    try {
      const raw = JSON.parse(this.m.UTF8ToString(ptr)) as {
        live: number;
        blocks: number;
        items: [number, number, number, number, string, string?][];
      };
      return {
        live: raw.live,
        blocks: raw.blocks,
        items: raw.items.map(([k, bytes, blocks, id, description, source]) =>
          ({ kind: HEAP_KINDS[k]!, bytes, blocks, id, description, ...(source === undefined ? {} : { source }) }),
        ),
      };
    } finally {
      this.m._engine_free(ptr);
    }
  }

  /** Destroys the heap. The engine cannot be used afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.m._engine_destroy();
    this.m._free(this.statsPtr);
    this.disposed = true;
  }

  // ---- internals ----

  private check(): void {
    if (this.disposed) throw new Error('engine has been disposed');
  }

  private own(ref: JsRef): void {
    if (!(ref instanceof JsRef) || ref.engine !== this) throw new TypeError('reference belongs to another engine');
  }

  private writer(): Writer {
    return new Writer((v): v is JsRefLike => {
      if (!(v instanceof JsRef)) return false;
      this.own(v);
      return true;
    });
  }

  /** Copies bytes into wasm memory (C malloc, outside the engine heap). Caller frees. */
  private copyIn(bytes: Uint8Array): number {
    const ptr = this.m._malloc(Math.max(1, bytes.length));
    this.m.HEAPU8.set(bytes, ptr); // read HEAPU8 after malloc: memory may have grown
    return ptr;
  }

  private cString(s: string): number {
    const b = encoder.encode(s);
    const ptr = this.m._malloc(b.length + 1);
    const heap = this.m.HEAPU8;
    heap.set(b, ptr);
    heap[ptr + b.length] = 0;
    return ptr;
  }

  /** Reads and frees a result block; returns its value or throws its error. */
  private result(ptr: number): JsValue {
    try {
      const heap = this.m.HEAPU8;
      const total = new DataView(heap.buffer, ptr, 4).getUint32(0, true);
      const status = heap[ptr + 4];
      const r = new Reader(heap, ptr + 5, ptr + total, (id) => new JsRef(this, id));
      if (status === 0) return r.value();
      const name = r.string();
      throw new JsError(name, r.string());
    } finally {
      this.m._engine_free(ptr);
      if (this.hostDepth === 0) this.drainDeferred();
    }
  }

  private drainDeferred(): void {
    for (let ref = this.deferred.pop(); ref; ref = this.deferred.pop()) {
      if (ref.id !== 0) this.m._engine_release(ref.id);
    }
  }

  /** Called by the engine when engine code calls a host function. Returns a result block or 0. */
  private hostCall(id: number, ptr: number, len: number): number {
    this.hostDepth++;
    try {
      return this.hostCallInner(id, ptr, len);
    } finally {
      this.hostDepth--;
    }
  }

  private hostCallInner(id: number, ptr: number, len: number): number {
    let w = this.writer();
    w.u32(0);
    try {
      const fn = this.hostFunctions[id];
      if (!fn) throw new Error(`unknown host function ${id}`);
      const r = new Reader(this.m.HEAPU8, ptr, ptr + len, (rid) => new JsRef(this, rid));
      const n = r.u32();
      const args: JsValue[] = [];
      for (let i = 0; i < n; i++) args.push(r.value());
      const value = fn(...args);
      if (value === undefined) return 0;
      w.u8(0);
      w.value(value);
    } catch (e) {
      w = this.writer();
      w.u32(0);
      w.u8(1);
      if (e instanceof JsError) {
        w.string(e.jsName);
        w.string(e.message.slice(e.jsName.length + 2));
      } else if (e instanceof Error) {
        w.string(['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError'].includes(e.name) ? e.name : 'Error');
        w.string(e.message);
      } else {
        w.string('Error');
        w.string(String(e));
      }
    }
    const bytes = w.bytes();
    new DataView(bytes.buffer, bytes.byteOffset, 4).setUint32(0, bytes.length, true);
    return this.copyIn(bytes);
  }
}
