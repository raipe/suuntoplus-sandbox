// App: a SuuntoPlus app (.fea) loaded into an engine, as the watch runs it.
//
// Loading, as far as it is known how the firmware does it:
// 1. A heap with the watch's native functions and the `_` array (manifest inputs, then outputs).
//    Memory up to here is the baseline; app figures are measured above it.
// 2. main.js (minified) is compiled as a function body and called once. Its top-level `var`s run and
//    it returns the dispatcher `function(_e, _, _d)`, which is kept; the outer function is dropped.
// 3. Each callback is one dispatcher call: _e = event code, _ = the array, _d = the onEvent id.
//
// Assumptions: inputs and outputs start as 0; the `_` array keeps its identity across calls.
import { Engine, JsRef, type EngineVariant, type JsValue } from '../engine/engine.ts';
import { CALLBACKS, readFea, type CallbackName, type FeaPackage, type Manifest } from './fea.ts';
import { installNatives, type LogEntry, type LogKind } from './natives.ts';
import { AppStorage } from './storage.ts';

export interface AppOptions {
  variant?: EngineVariant;
  /** Maximum bytes the app may hold above the baseline; allocations beyond it fail. */
  memoryLimit?: number;
  /** localStorage values, applied over data.jsn (objects as objects, other values as strings). */
  storage?: Record<string, unknown>;
  /** Initial input values by manifest name (default 0). */
  inputs?: Record<string, JsValue>;
}

/** Memory at a checkpoint. All byte figures are above the baseline. */
export interface Checkpoint {
  label: string;
  /** Bytes the app holds after a full GC. */
  live: number;
  /** Highest bytes held at any moment since the previous checkpoint (garbage included). */
  peak: number;
  /** Largest single allocation since the previous checkpoint. */
  largestRequest: number;
  /** Number of allocations since the previous checkpoint. */
  allocations: number;
}

export interface CallbackStats {
  calls: number;
  errors: number;
  /** Highest bytes above the baseline during any call (garbage included). */
  maxPeak: number;
  /** Largest single allocation in any call. */
  maxLargestRequest: number;
  /** Most allocations in one call. */
  maxAllocations: number;
}

export interface MemoryReport {
  variant: EngineVariant;
  /** Engine bytes before main.js: engine, native functions and the `_` array. */
  baseline: number;
  /** Size of the minified main.js. */
  mainJsBytes: number;
  checkpoints: Checkpoint[];
  callbacks: Partial<Record<CallbackName, CallbackStats>>;
  /** Allocations refused because of `memoryLimit`. */
  refused: number;
}

async function readSource(source: string | Uint8Array | FeaPackage): Promise<FeaPackage> {
  if (source instanceof Uint8Array) return readFea(source);
  if (typeof source === 'string') {
    const { readFile } = await import('node:fs/promises');
    return readFea(new Uint8Array(await readFile(source)));
  }
  return source;
}

export class App {
  readonly engine: Engine;
  readonly package: FeaPackage;
  readonly manifest: Manifest;
  readonly storage: AppStorage;
  /** Callbacks main.js implements. */
  readonly callbacks: readonly CallbackName[];
  /** trace and systemEvent output, calls to unimplemented natives, callback errors. */
  readonly log: LogEntry[];
  /** Engine bytes before main.js; see MemoryReport.baseline. */
  readonly baseline: number;

  private readonly io: JsRef;
  private readonly inputIndex: Map<string, number>;
  private readonly outputIndex: Map<string, number>;
  private dispatcher!: JsRef;
  private running: CallbackName | undefined;
  private readonly checkpoints: Checkpoint[] = [];
  private readonly callbackStats: Partial<Record<CallbackName, CallbackStats>> = {};
  private window = { peak: 0, largestRequest: 0, allocations: 0 };

  private constructor(engine: Engine, pkg: FeaPackage, storage: AppStorage, io: JsRef, log: LogEntry[]) {
    this.engine = engine;
    this.log = log;
    this.package = pkg;
    this.manifest = pkg.manifest;
    this.callbacks = pkg.callbacks;
    this.storage = storage;
    this.io = io;
    const inputs = pkg.manifest.in ?? [];
    this.inputIndex = new Map(inputs.map((d, i) => [d.name, i]));
    this.outputIndex = new Map((pkg.manifest.out ?? []).map((d, i) => [d.name, inputs.length + i]));
    engine.gc();
    const s = engine.stats();
    this.baseline = s.live;
    engine.resetPeak();
    this.window = { peak: s.live, largestRequest: 0, allocations: s.allocations };
  }

  /** Loads a .fea (file path, bytes, or a package from readFea) and runs main.js's top level. */
  static async load(source: string | Uint8Array | FeaPackage, options: AppOptions = {}): Promise<App> {
    const pkg = await readSource(source);
    const engine = await Engine.create({ variant: options.variant ?? 'lowmem' });
    try {
      const storage = new AppStorage();
      if (pkg.data) storage.load(pkg.data);
      if (options.storage) storage.load(options.storage);

      const log: LogEntry[] = [];
      let app: App | undefined;
      installNatives({
        engine,
        storage,
        files: pkg.files,
        log: (kind: LogKind, text: string) => log.push({ kind, text, callback: app?.running }),
      });

      const size = (pkg.manifest.in?.length ?? 0) + (pkg.manifest.out?.length ?? 0);
      const makeArray = engine.evaluate('(function (n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; })', {
        kind: 'expression',
        asRef: true,
      }) as JsRef;
      const io = engine.call(makeArray, [size], { asRef: true }) as JsRef;
      makeArray.release();

      app = new App(engine, pkg, storage, io, log);
      for (const [name, value] of Object.entries(options.inputs ?? {})) app.setInput(name, value);
      if (options.memoryLimit !== undefined) engine.setHeapLimit(app.baseline + options.memoryLimit);

      const main = engine.evaluate(pkg.mainJs, { kind: 'functionBody', name: 'main.js', asRef: true }) as JsRef;
      app.checkpoint('compiled');
      app.dispatcher = engine.call(main, [], { asRef: true }) as JsRef;
      main.release();
      app.checkpoint('loaded');
      return app;
    } catch (e) {
      engine.dispose();
      throw e;
    }
  }

  /** Whether main.js implements the callback. */
  has(callback: CallbackName): boolean {
    return this.callbacks.includes(callback);
  }

  /**
   * Runs a callback, as the watch would. Does nothing (returns undefined) if main.js does not implement
   * it. `eventId` is passed to onEvent. Errors are logged and rethrown as JsError.
   */
  call(callback: CallbackName, eventId?: number): JsValue {
    if (!this.has(callback)) return undefined;
    this.absorbPeak();
    const before = this.engine.stats();
    const stats = (this.callbackStats[callback] ??= { calls: 0, errors: 0, maxPeak: 0, maxLargestRequest: 0, maxAllocations: 0 });
    stats.calls++;
    this.running = callback;
    try {
      return this.engine.call(this.dispatcher, [CALLBACKS[callback], this.io, eventId]);
    } catch (e) {
      stats.errors++;
      this.log.push({ kind: 'error', text: e instanceof Error ? e.message : String(e), callback });
      throw e;
    } finally {
      this.running = undefined;
      const after = this.engine.stats();
      stats.maxPeak = Math.max(stats.maxPeak, after.peak - this.baseline);
      stats.maxLargestRequest = Math.max(stats.maxLargestRequest, after.largestRequest);
      stats.maxAllocations = Math.max(stats.maxAllocations, after.allocations - before.allocations);
      this.absorbPeak();
    }
  }

  /** One second of exercise time: runs evaluate. */
  tick(): void {
    this.call('evaluate');
  }

  setInput(name: string, value: JsValue): void {
    this.engine.set(this.io, this.index(this.inputIndex, name, 'input'), value);
  }

  getInput(name: string): JsValue {
    return this.engine.get(this.io, this.index(this.inputIndex, name, 'input'));
  }

  getOutput(name: string): JsValue {
    return this.engine.get(this.io, this.index(this.outputIndex, name, 'output'));
  }

  /** All outputs by manifest name. */
  outputs(): Record<string, JsValue> {
    const out: Record<string, JsValue> = {};
    for (const name of this.outputIndex.keys()) out[name] = this.getOutput(name);
    return out;
  }

  /**
   * Records memory now: runs a full GC and measures what the app holds, plus the peak, largest
   * allocation and allocation count since the previous checkpoint.
   */
  checkpoint(label: string): Checkpoint {
    this.absorbPeak();
    this.engine.gc();
    const s = this.engine.stats();
    const cp: Checkpoint = {
      label,
      live: s.live - this.baseline,
      peak: Math.max(this.window.peak, s.live) - this.baseline,
      largestRequest: this.window.largestRequest,
      allocations: s.allocations - this.window.allocations,
    };
    this.checkpoints.push(cp);
    this.window = { peak: s.live, largestRequest: 0, allocations: s.allocations };
    this.engine.resetPeak();
    return cp;
  }

  memory(): MemoryReport {
    return {
      variant: this.engine.variant,
      baseline: this.baseline,
      mainJsBytes: this.package.mainJs.length,
      checkpoints: [...this.checkpoints],
      callbacks: structuredClone(this.callbackStats),
      refused: this.engine.stats().refused,
    };
  }

  dispose(): void {
    this.engine.dispose();
  }

  // ---- internals ----

  private index(map: Map<string, number>, name: string, kind: string): number {
    const i = map.get(name);
    if (i === undefined) throw new Error(`no ${kind} named "${name}" in the manifest`);
    return i;
  }

  /** Folds the engine's peak window into the checkpoint window, then starts a new engine window. */
  private absorbPeak(): void {
    const s = this.engine.stats();
    this.window.peak = Math.max(this.window.peak, s.peak);
    this.window.largestRequest = Math.max(this.window.largestRequest, s.largestRequest);
    this.engine.resetPeak();
  }
}

